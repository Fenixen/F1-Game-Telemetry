"""Live race strategy simulator: which pit strategy gets us to the flag fastest from here.

Model (per lap, from what we measured this race):
  lap time = base pace on fresh tyres of that compound + degradation x tyre age + wear-cliff penalty
  total    = sum of lap times + pit loss per stop
- base pace: median of recent clean laps on the current tyres, minus the degradation they already carry
- degradation: fitted from clean laps of this stint when there are enough, else typical values per compound
- other compounds: the game's own "lap delta vs fitted set" from the tyre-set packet, else typical offsets
- wear: measured % per lap, scaled per compound; beyond 70 % the tyre falls off, beyond 85 % it risks a puncture
Every 1- and 2-stop plan is scored in O(1) with prefix sums, so the whole search runs several times a second.
Rivals are projected with their own recent pace and a stop if they still owe one, which gives a finishing position.
"""
from __future__ import annotations

import math
from statistics import median

from .state import RaceState
from .udp import constants as C

CLIFF_START = 70.0
PUNCTURE_RISK = 85.0
# Relative tyre behaviour by visual compound: (pace offset s vs medium, degradation s/lap, wear factor)
TYPICAL = {16: (-0.6, 0.08, 1.45), 17: (0.0, 0.05, 1.0), 18: (0.5, 0.035, 0.7), 7: (0.0, 0.05, 1.0), 8: (0.6, 0.04, 0.9)}
DEFAULT_WEAR_PER_LAP = 2.0


def _cliff(wear: float) -> float:
    penalty = max(0.0, wear - CLIFF_START) * 0.08
    return penalty + (4.0 if wear > PUNCTURE_RISK else 0.0)


def _short(visual: int) -> tuple[str, str, str]:
    return C.VISUAL_COMPOUNDS.get(visual, ("?", "neznámé", "#888"))


def _clean_stint_laps(state: RaceState) -> list[dict]:
    """Laps of the current stint without pit, safety car or traffic outliers."""
    stint = state.current_stint()
    if not stint:
        return []
    times = [r["ms"] for r in stint if r["valid"]]
    if not times:
        return []
    ref = median(times)
    return [r for r in stint if r["valid"] and r["ms"] < ref * 1.03 and r["tyre_age"] > 0]


def _rival_pace(car, fallback_s: float) -> float:
    laps = [t for t in car.lap_times[-4:] if t > 0]
    if not laps:
        return fallback_s
    m = median(laps) / 1000
    return m if m < fallback_s * 1.08 else fallback_s  # ignore pit/SC laps


def simulate(state: RaceState, pit_loss: float) -> dict | None:
    me, session = state.player, state.session
    if not state.is_race or not me.lap or not me.status or not session.get("total_laps"):
        return None
    laps_left = math.ceil(state.laps_remaining() - 0.05)
    if laps_left < 1:
        return None
    cur = me.status.get("visual_compound", 17)
    age0 = me.status.get("tyre_age", 0)
    wear0 = max(me.damage.get("tyre_wear", [0.0]))
    clean = _clean_stint_laps(state)
    if clean:
        base_now = median([r["ms"] for r in clean[-3:]]) / 1000
    elif me.best_ms:
        base_now = me.best_ms / 1000 * 1.01
    else:
        return None

    typ_off, typ_deg, typ_wear = TYPICAL.get(cur, TYPICAL[17])
    deg_cur = typ_deg
    if len(clean) >= 5:
        # least-squares slope of lap time vs tyre age; fuel burn makes laps faster, so add it back (~0.06 s/lap)
        xs, ys = [r["tyre_age"] for r in clean], [r["ms"] / 1000 for r in clean]
        mx, my = sum(xs) / len(xs), sum(ys) / len(ys)
        var = sum((x - mx) ** 2 for x in xs)
        if var > 0:
            slope = sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / var + 0.06
            deg_cur = min(0.2, max(0.0, slope))
    rate = state.wear_rate() or DEFAULT_WEAR_PER_LAP * typ_wear
    base_fresh_cur = base_now - deg_cur * age0

    raining = session.get("weather", 0) >= 3
    sets: dict[int, dict] = {}   # best available set per compound
    for i, ts in enumerate(state.tyre_sets):
        if not ts["available"] or ts["fitted"] or i == state.fitted_set or ts["actual"] == 0:
            continue
        if (ts["visual"] in C.WET_COMPOUNDS) != raining:
            continue
        if ts["visual"] not in sets or ts["wear"] < sets[ts["visual"]]["wear"]:
            sets[ts["visual"]] = ts | {"count": sum(1 for s in state.tyre_sets if s["visual"] == ts["visual"]
                                                     and s["available"] and not s["fitted"])}
    if not sets:
        for visual in ((7, 8) if raining else (16, 17, 18)):
            sets[visual] = {"visual": visual, "wear": 0, "lap_delta_ms": None, "count": 1}

    def compound_model(visual: int, from_set: dict | None) -> tuple[float, float, float]:
        off, deg, wear_f = TYPICAL.get(visual, TYPICAL[17])
        if from_set and from_set.get("lap_delta_ms") is not None:
            # The game estimates this set's lap time vs the set fitted right now (worn as it is)
            pace = base_now + from_set["lap_delta_ms"] / 1000
        else:
            pace = base_fresh_cur + (off - typ_off)
        return pace, deg_cur * deg / typ_deg, rate * wear_f / typ_wear

    def prefix(pace: float, deg: float, wear_rate: float, age: int, wear: float) -> list[float]:
        out, total = [0.0], 0.0
        for i in range(laps_left):
            total += pace + deg * (age + i) + _cliff(wear + wear_rate * i)
            out.append(total)
        return out

    cur_prefix = prefix(base_fresh_cur, deg_cur, rate, age0, wear0)
    fresh = {}
    for visual, ts in sets.items():
        pace, deg, wr = compound_model(visual, ts)
        fresh[visual] = {"prefix": prefix(pace, deg, wr, 0, float(ts["wear"])), "wear_rate": wr,
                         "wear0": float(ts["wear"]), "count": ts.get("count", 1)}

    dry_used = {s["visual"] for s in me.stints if s["visual"] not in C.WET_COMPOUNDS}
    if cur not in C.WET_COMPOUNDS:
        dry_used.add(cur)
    wet_used = any(s["visual"] in C.WET_COMPOUNDS for s in me.stints) or cur in C.WET_COMPOUNDS
    mandatory = session.get("pit_ideal_lap", 0) > 0 and not raining

    def legal(compounds: list[int]) -> bool:
        if not mandatory or wet_used:
            return True
        return len(dry_used | {c for c in compounds if c not in C.WET_COMPOUNDS}) >= 2

    lap_now = me.lap["lap_num"]
    options: list[dict] = []

    def add(stops: list[tuple[int, int]], total: float, end_wear: float) -> None:
        compounds = [c for _, c in stops]
        options.append({"stops": [{"lap": lap_now + k, "c": c} for k, c in stops], "total": total,
                        "legal": legal(compounds), "endWear": round(end_wear, 1)})

    add([], cur_prefix[laps_left], wear0 + rate * laps_left)
    for c, f in fresh.items():
        best = None
        for k in range(0, laps_left - 1):           # pit at the end of lap now+k
            n2 = laps_left - k - 1
            t = cur_prefix[k + 1] + pit_loss + f["prefix"][n2]
            if best is None or t < best[0]:
                best = (t, k, f["wear0"] + f["wear_rate"] * n2)
        if best:
            add([(best[1], c)], best[0], best[2])
    if laps_left >= 12:
        step = 2 if laps_left < 40 else 3
        for c1, f1 in fresh.items():
            for c2, f2 in fresh.items():
                if c1 == c2 and f1["count"] < 2:
                    continue
                best = None
                for k1 in range(0, laps_left - 4, step):
                    for k2 in range(k1 + 3, laps_left - 1, step):
                        n1, n2 = k2 - k1, laps_left - k2 - 1
                        t = cur_prefix[k1 + 1] + f1["prefix"][n1] + f2["prefix"][n2] + 2 * pit_loss
                        if best is None or t < best[0]:
                            best = (t, k1, k2, f2["wear0"] + f2["wear_rate"] * n2)
                if best:
                    add([(best[1], c1), (best[2], c2)], best[0], best[3])

    legal_opts = [o for o in options if o["legal"]]
    if not legal_opts:
        return None
    legal_opts.sort(key=lambda o: o["total"])
    fastest = legal_opts[0]["total"]

    # Rivals: current time gap + their pace + a stop if they still owe one
    rivals = []
    for car in state.active_cars():
        if car is me or car.lap.get("result_status") != 2:
            continue
        gap = (car.gap_leader_ms - me.gap_leader_ms) / 1000
        owes = mandatory and car.lap.get("num_pit_stops", 0) == 0
        rivals.append(gap + _rival_pace(car, base_now) * laps_left + (pit_loss if owes else 0.0))

    shown, seen_kinds = [], set()
    for o in legal_opts:
        kind = (len(o["stops"]), tuple(s["c"] for s in o["stops"]))
        if kind in seen_kinds:
            continue
        seen_kinds.add(kind)
        o["delta"] = round(o["total"] - fastest, 1)
        o["finishPos"] = 1 + sum(1 for r in rivals if r < o["total"])
        o["label"] = "Bez zastávky" if not o["stops"] else " → ".join(
            f"kolo {s['lap']} {_short(s['c'])[0]}" for s in o["stops"])
        o["stops"] = [s | {"short": _short(s["c"])[0], "color": _short(s["c"])[2], "name": _short(s["c"])[1]}
                      for s in o["stops"]]
        o["total"] = round(o["total"], 1)
        shown.append(o)
        if len(shown) >= 5:
            break
    return {"options": shown, "best": shown[0], "lapsLeft": laps_left, "basePace": round(base_now, 3),
            "deg": round(deg_cur, 3), "wearRate": round(rate, 2), "pitLoss": pit_loss,
            "measured": len(clean) >= 5, "rejoin": rejoin(state, pit_loss, base_now)}


def rejoin(state: RaceState, pit_loss: float, base_lap_s: float) -> dict | None:
    """If we boxed now: position, the cars we would come out between, and where on track (ghost)."""
    me = state.player
    cars = [c for c in state.active_cars() if c is not me and c.lap.get("result_status") == 2
            and c.lap.get("pit_status", 0) == 0]
    if not me.lap or not state.track_length:
        return None
    t = me.gap_leader_ms / 1000 + pit_loss
    ahead = max((c for c in cars if c.gap_leader_ms / 1000 <= t), key=lambda c: c.gap_leader_ms, default=None)
    behind = min((c for c in cars if c.gap_leader_ms / 1000 > t), key=lambda c: c.gap_leader_ms, default=None)
    speed = state.track_length / base_lap_s if base_lap_s else 0
    ghost = (me.lap["lap_distance"] - pit_loss * speed) % state.track_length if speed else None
    return {
        "pos": 1 + sum(1 for c in cars if c.gap_leader_ms / 1000 <= t),
        "ahead": {"name": ahead.name, "gap": round(t - ahead.gap_leader_ms / 1000, 1)} if ahead else None,
        "behind": {"name": behind.name, "gap": round(behind.gap_leader_ms / 1000 - t, 1)} if behind else None,
        "ghost_m": round(ghost) if ghost is not None else None,
    }
