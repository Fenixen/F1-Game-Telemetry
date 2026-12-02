"""A setup for every circuit: your fastest stored setup there, plus a baseline from the track's character.

The baseline is computed from a short profile of each circuit (downforce need,
kerbs, traction, braking). It is a sensible starting point derived from how the
track drives, not a published or tested setup: the values use the approximate
garage ranges in setup_advisor.PARAMS. Your own fastest setup (stored with lap
time after every valid lap) is always preferred when it exists.
"""
from __future__ import annotations

from .engineer.setup_advisor import PARAMS, _fmt, describe
from .state import RaceState
from .udp import constants as C

# track id -> (downforce 1-5, kerbs 1-3, traction 1-3, braking 1-3, character)
PROFILES: dict[int, tuple[float, int, int, int, str]] = {
    0: (3.0, 2, 2, 2, "Městský park, rychlé změny směru, hodně obrubníků v šikanách."),
    2: (3.5, 2, 2, 3, "Dlouhá zadní rovinka a pomalé vracečky – kompromis přítlaku."),
    3: (3.0, 2, 3, 3, "Tvrdé brzdění do pomalých zatáček a trakce na výjezdech, drsný asfalt žere zadní gumy."),
    4: (4.0, 2, 2, 2, "Rychlé dlouhé zatáčky, přítlak a vyvážené auto rozhodují."),
    5: (5.0, 2, 3, 2, "Maximální přítlak, mechanický grip a trakce. Rovinky nehrají roli."),
    6: (2.5, 3, 3, 3, "Šikany, obrubníky a těžké brzdění. Méně křídla kvůli rovinkám."),
    7: (3.5, 1, 2, 1, "Velmi rychlé zatáčky (Maggotts–Becketts) – stabilita v rychlosti."),
    9: (5.0, 2, 3, 2, "Pomalá a točitá, skoro bez rovinek – maximum přítlaku."),
    10: (2.0, 2, 2, 2, "Dlouhé rovinky v 1. a 3. sektoru, rychlé zatáčky ve 2. – nízký až střední přítlak."),
    11: (1.0, 3, 2, 3, "Chrám rychlosti: minimum křídla, tvrdé brzdění do šikan přes obrubníky."),
    12: (5.0, 3, 3, 3, "Pomalý městský okruh, hrbolatý, spousta obrubníků – vysoké a měkčí auto."),
    13: (4.0, 1, 2, 2, "Esíčka v 1. sektoru a 130R – přítlak a stabilita."),
    14: (3.0, 2, 3, 2, "Pomalé zatáčky v posledním sektoru, dlouhé rovinky – trakce."),
    15: (3.5, 3, 2, 2, "Hrbolatý, esíčka i dlouhá rovinka – měkčí zavěšení."),
    16: (3.0, 2, 2, 2, "Krátké kolo s kopci, prostřední sektor točitý."),
    17: (3.0, 3, 3, 3, "Krátké kolo: tvrdá brzdění, výjezdy z pomalých zatáček, agresivní obrubníky."),
    19: (4.5, 2, 2, 2, "Vysoká nadmořská výška = řidší vzduch, křídla musí být vysoko i přes dlouhou rovinku."),
    20: (1.5, 2, 3, 3, "Extrémně dlouhá rovinka a pomalé zatáčky ve starém městě – málo křídla, trakce."),
    26: (4.5, 2, 2, 1, "Klopené zatáčky a rychlé sekce – hodně přítlaku."),
    27: (3.5, 3, 2, 2, "Staromódní okruh, šikany přes obrubníky."),
    29: (2.0, 1, 2, 2, "Velmi rychlý městský okruh s dlouhými oblouky – nízký přítlak."),
    30: (3.0, 2, 3, 3, "Pomalý úsek kolem šikany, dlouhé rovinky."),
    31: (1.0, 2, 3, 3, "Nejdelší rovinky v kalendáři a studený asfalt – minimum křídla."),
    32: (3.5, 3, 2, 1, "Rychlé plynulé zatáčky a vysoké obrubníky."),
    39: (3.5, 1, 2, 1, "Silverstone v opačném směru – rychlé zatáčky."),
    40: (3.0, 3, 3, 3, "Red Bull Ring v opačném směru."),
    41: (4.5, 2, 2, 1, "Zandvoort v opačném směru."),
    42: (3.5, 2, 2, 2, "Nový městský okruh, mix pomalých a středně rychlých zatáček."),
}
DEFAULT_PROFILE = (3.0, 2, 2, 2, "Profil trati neznám – vyvážený výchozí bod.")


def baseline(track_id: int) -> dict:
    df, kerbs, traction, braking, _ = PROFILES.get(track_id, DEFAULT_PROFILE)
    w = (df - 1) / 4  # 0 = minimum downforce, 1 = maximum
    setup = {
        "front_wing": round(4 + 46 * w), "rear_wing": round(2 + 44 * w),
        "on_throttle": 75 - 10 * (traction - 1), "off_throttle": 55,
        "front_camber": -3.30, "rear_camber": -1.80, "front_toe": 0.05, "rear_toe": 0.20,
        "front_suspension": 34 - 6 * (kerbs - 1), "rear_suspension": 12 - 2 * (kerbs - 1),
        "front_arb": 16 - 2 * (kerbs - 1), "rear_arb": 8,
        "front_ride_height": 22 + 3 * (kerbs - 1), "rear_ride_height": 52 + 4 * (kerbs - 1),
        "brake_pressure": 95 if braking < 3 else 92, "brake_bias": 55 + braking,
        "engine_braking": 60, "fl_pressure": 24.0, "fr_pressure": 24.0, "rl_pressure": 22.0, "rr_pressure": 22.0,
    }
    for key, value in setup.items():  # keep inside the garage limits
        _, _, lo, hi, decimals = PARAMS[key]
        setup[key] = round(min(hi, max(lo, value)), decimals)
    return setup


def _level(value: float, words: tuple[str, str, str]) -> str:
    return words[0] if value < 2 else words[1] if value < 3 else words[2]


def for_track(state: RaceState, track_id: int) -> dict:
    df, kerbs, traction, braking, character = PROFILES.get(track_id, DEFAULT_PROFILE)
    base = baseline(track_id)
    stored = state.store.track(track_id)
    best = stored["setups"][0] if stored["setups"] else None
    diff = []
    if best:
        for key, (label, *_rest) in PARAMS.items():
            mine, theirs = best["setup"].get(key), base.get(key)
            if key != "fuel_load" and mine is not None and theirs is not None and abs(mine - theirs) > 1e-6:
                diff.append({"label": label, "base": _fmt(key, theirs), "best": _fmt(key, mine)})
    tracks = []
    for tid, name in sorted(C.TRACKS.items(), key=lambda kv: kv[1]):
        if tid not in PROFILES:
            continue
        setups = state.store.track(tid)["setups"]
        tracks.append({"id": tid, "name": name, "best_ms": setups[0]["best_ms"] if setups else 0})
    return {
        "id": track_id, "name": C.TRACKS.get(track_id, "Neznámá trať"), "character": character,
        "tags": [f"přítlak {['minimální', 'nízký', 'střední', 'vysoký', 'maximální'][min(4, int(df) - 1)]}",
                 f"obrubníky {_level(kerbs + 0.5, ('mírné', 'běžné', 'agresivní'))}",
                 f"trakce {_level(traction + 0.5, ('snadná', 'důležitá', 'klíčová'))}",
                 f"brzdění {_level(braking + 0.5, ('lehké', 'střední', 'tvrdé'))}"],
        "baseline": describe(base),
        "best": {"best_ms": best["best_ms"], "laps": best["laps"], "date": best.get("date", ""),
                 "view": describe(best["setup"]), "diff": diff} if best else None,
        "tracks": tracks,
        "current": state.session.get("track_id") if state.session else None,
    }
