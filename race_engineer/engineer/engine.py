"""Core of the race engineer: message queue, priorities, cooldowns and radio timing.

Like a real engineer, non-urgent messages wait until the driver is on a
straight; critical ones (priority 1) go out immediately.
"""
from __future__ import annotations

import itertools
import logging
import random
import re
import time
from collections import deque
from typing import Callable

from ..state import RaceState

log = logging.getLogger("race_engineer")
Text = str | list[str] | tuple[str, ...]

CRITICAL, NORMAL, CHATTY = 1, 2, 3

MIN_SPACING_S = 3.5      # pause between two non-critical messages
MAX_WAIT_S = 7.0         # after this we talk even in a corner
STALE_AFTER_S = 25.0     # chatty messages older than this are dropped

_LAP_TIME = re.compile(r"(\d+):(\d\d)\.(\d)\d\d")


def fmt_lap(ms: int) -> str:
    if ms <= 0:
        return "bez času"
    return f"{ms // 60000}:{ms % 60000 // 1000:02d}.{ms % 1000:03d}"


def fmt_gap(ms: float, unit: bool = True) -> str:
    """1234 -> '1,2 vteřiny' (or just '1,2'), the way an engineer reads a gap."""
    seconds = abs(ms) / 1000
    if seconds >= 60:
        return "přes minutu"
    if seconds < 0.1:
        return "pár setin"
    value = f"{seconds:.1f}".replace(".", ",")
    return f"{value} vteřiny" if unit else value


def fmt_num(value: float, digits: int = 1) -> str:
    return f"{value:.{digits}f}".replace(".", ",")


def plural(n: int, one: str, few: str, many: str) -> str:
    """Czech plural: 1 kolo, 2-4 kola, 5+ kol."""
    return f"{n} {one if n == 1 else few if 2 <= n <= 4 else many}"


# A plain Czech voice reads English jargon letter by letter ("radio hek"), so the spoken version is
# rewritten phonetically. The text on screen keeps the normal spelling.
_PHONETIC = [
    (r"\bRádio check\b", "Rádio ček"), (r"\bradio check\b", "rádio ček"),
    (r"\bSafety car\b", "Sejfty kár"), (r"\bsafety car\b", "sejfty kár"),
    (r"\bVSC\b", "vé es cé"), (r"\bSC\b", "sejfty kár"), (r"\bDRS\b", "dé er es"), (r"\bERS\b", "é er es"),
    (r"\b[Oo]vertake\b", "ouvrtejk"), (r"\bundercut\b", "andrkat"), (r"\b[Ll]ift and coast\b", "lift end kóst"),
    (r"\bLimiter\b", "Limitr"), (r"\bpit limiter\b", "pit limitr"), (r"\bstop and go\b", "stop end gou"),
    (r"\bpole position\b", "pól pozišn"), (r"\bin-lap\b", "in lep"), (r"\bout-lap\b", "aut lep"),
    # Driver and team names the way Czech commentators say them
    (r"\bVerstappen\b", "Ferstapen"), (r"\bLeclerc\b", "Leklér"), (r"\bNorris\b", "Noris"),
    (r"\bRussell\b", "Rasl"), (r"\bSainz\b", "Sajnc"), (r"\bHulkenberg\b", "Hylkenberk"),
    (r"\bHülkenberg\b", "Hylkenberk"), (r"\bTsunoda\b", "Cunoda"), (r"\bLawson\b", "Lóson"),
    (r"\bHadjar\b", "Adžár"), (r"\bBearman\b", "Bírmen"), (r"\bOcon\b", "Okon"), (r"\bStroll\b", "Strol"),
    (r"\bDoohan\b", "Dúhan"), (r"\bRicciardo\b", "Rikardo"), (r"\bZhou\b", "Džou"), (r"\bPérez\b", "Peres"),
    (r"\bRed Bull\b", "Red Bul"), (r"\bMcLaren\b", "Mekleren"), (r"\bWilliams\b", "Viljems"),
    (r"\bAston Martin\b", "Eston Martin"), (r"\bHaas\b", "Hás"), (r"\bCadillac\b", "Kadilak"),
    (r"\bRacing Bulls\b", "Rejsing Buls"), (r"\bSauber\b", "Saubr"),
    # P3 -> "pé tři", Z4 -> "zatáčka čtyři"
    (r"\bv Z(\d+)\b", r"v zatáčce \1"), (r"\bZ(\d+)\b", r"zatáčka \1"), (r"\bP(\d{1,2})\b", r"pé \1"),
]
_PHONETIC_RE = [(re.compile(pattern), spoken) for pattern, spoken in _PHONETIC]


def _spoken_lap(match: re.Match) -> str:
    minutes, seconds, tenth = match.groups()
    seconds = seconds.lstrip("0") or "0"
    return f"{seconds},{tenth}" if minutes == "0" else f"{minutes} {seconds},{tenth}"


def to_speech(text: str) -> str:
    """Rewrite display text so a plain Czech TTS voice reads it naturally."""
    text = _LAP_TIME.sub(_spoken_lap, text)
    for pattern, spoken in _PHONETIC_RE:
        text = pattern.sub(spoken, text)
    for written, spoken in ((" %", " procent"), ("%", " procent"), ("km/h", "kilometrů v hodině"), ("°C", "stupňů")):
        text = text.replace(written, spoken)
    return text


class Radio:
    def __init__(self, state: RaceState, emit: Callable[[dict], None],
                 clock: Callable[[], float] = time.monotonic):
        self.state = state
        self.emit = emit
        self.clock = clock
        self.rng = random.Random()
        self.verbosity = NORMAL
        self._later: list[tuple[float, Callable[[], None]]] = []
        self._last_variant: dict[str, str] = {}
        self.history: deque[dict] = deque(maxlen=150)
        self._ids = itertools.count(1)
        self._queue: list[tuple[dict, float]] = []
        self._cooldowns: dict[str, float] = {}
        self._last_emit = -1e9

    def clear(self) -> None:
        self._queue.clear()
        self._cooldowns.clear()
        self._later.clear()

    def pick(self, key: str, variants: Text) -> str:
        """One of several phrasings, never the same one twice in a row for a topic."""
        if isinstance(variants, str):
            return variants
        options = [v for v in variants if v != self._last_variant.get(key)] or list(variants)
        choice = self.rng.choice(options)
        self._last_variant[key] = choice
        return choice

    def later(self, delay_s: float, job: Callable[[], None]) -> None:
        """Run `job` after a delay, e.g. once the game has updated positions after a lap."""
        self._later.append((self.clock() + delay_s, job))

    def run_due(self) -> None:
        now = self.clock()
        due = [job for at, job in self._later if at <= now]
        self._later = [(at, job) for at, job in self._later if at > now]
        for job in due:
            try:
                job()
            except Exception:  # one broken report must not silence the engineer
                log.exception("Chyba v naplánované hlášce")

    def say(self, key: str, text: Text, prio: int = NORMAL, cat: str = "info",
            cooldown: float = 30.0, now: bool = False) -> bool:
        """Queue a radio message. `key` identifies the topic for cooldown purposes."""
        t = self.clock()
        if prio > self.verbosity and prio != CRITICAL:
            return False
        if t < self._cooldowns.get(key, -1e9):
            return False
        self._cooldowns[key] = t + cooldown
        text = self.pick(key, text)
        lap = self.state.player.lap.get("lap_num", 0)
        msg = {
            "id": next(self._ids), "key": key, "time": "", "lap": lap, "prio": prio,
            "cat": cat, "text": text, "say": to_speech(text),
        }
        if now or prio == CRITICAL:
            self._deliver(msg)
        else:
            self._queue.append((msg, t))
        return True

    def _deliver(self, msg: dict) -> None:
        self._last_emit = self.clock()
        msg["time"] = time.strftime("%H:%M:%S")  # stamp when it actually goes on air, not when queued
        self.history.append(msg)
        self.emit(msg)

    def _driver_can_listen(self) -> bool:
        me = self.state.player
        tel = me.tel
        if not tel or not me.on_track or tel["speed"] < 60:
            return True
        return tel["throttle"] > 0.85 and abs(tel["steer"]) < 0.12

    def flush(self) -> None:
        """Release at most one queued message if the timing is right."""
        if not self._queue:
            return
        t = self.clock()
        self._queue = [(m, at) for m, at in self._queue if m["prio"] < CHATTY or t - at < STALE_AFTER_S]
        if not self._queue or t - self._last_emit < MIN_SPACING_S:
            return
        self._queue.sort(key=lambda item: (item[0]["prio"], item[1]))
        msg, queued_at = self._queue[0]
        if self._driver_can_listen() or t - queued_at > MAX_WAIT_S:
            self._queue.pop(0)
            self._deliver(msg)
