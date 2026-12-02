"""Drivers' and constructors' standings, kept by the app and projected live during a race.

The game does not send season points over UDP, only each race's final classification
(with the points it awarded). So the app stores every race result it sees per season
(the session packet's season link id), plus optional starting points you type in once
when you start using the app in the middle of a season. During a race the current
running order is turned into projected points on top of that.
"""
from __future__ import annotations

import time

from .engineer.engine import plural
from .state import RaceState
from .udp import constants as C

RACE_POINTS = [25, 18, 15, 12, 10, 8, 6, 4, 2, 1]
SPRINT_POINTS = [8, 7, 6, 5, 4, 3, 2, 1]
_CLASSIFIED = {2, 3}  # on track / finished; DNF, DSQ, retired score nothing


def season_key(state: RaceState) -> str:
    return f"seasons/{state.session.get('season_link', 0)}"


def is_sprint(state: RaceState) -> bool:
    """Sprint = the first race session of a weekend that also has a sprint shootout."""
    weekend = [t for t in state.session.get("weekend_structure", [])[:state.session.get("num_sessions_in_weekend", 0)]]
    if not any(10 <= t <= 14 for t in weekend):
        return False
    races = [t for t in weekend if t in C.RACE_SESSIONS]
    return bool(races) and state.session_type == races[0] and len(races) > 1


def _driver_key(car) -> str:
    return car.name


def record_result(state: RaceState, final: dict) -> None:
    """Final classification of a race -> stored once per session."""
    if not state.is_race or not state.session:
        return
    doc = state.store.doc(season_key(state))
    races = doc.setdefault("races", {})
    uid = str(state.session_uid)
    if uid in races:
        return
    results = []
    for car, row in zip(state.cars, final["cars"][:final.get("num_cars", 0) or len(final["cars"])]):
        if not car.part or row["position"] == 0:
            continue
        results.append({"name": car.name, "team": car.team[0], "color": car.team[1], "pos": row["position"],
                        "points": row["points"], "status": row["result_status"]})
    if not results:
        return
    races[uid] = {"track": C.TRACKS.get(state.session.get("track_id", -1), "?"), "sprint": is_sprint(state),
                  "date": time.strftime("%Y-%m-%d"), "results": results}
    state.store.save_doc(season_key(state))


def set_base(state: RaceState, base: dict) -> None:
    """Starting points typed in by the user (for a season already in progress)."""
    doc = state.store.doc(season_key(state))
    doc["base"] = {str(k)[:40]: max(0, min(1000, int(v))) for k, v in base.items() if isinstance(v, (int, float))}
    state.store.save_doc(season_key(state))


def _live_points(state: RaceState) -> dict[str, int]:
    """Points the current running order would give if the race ended now."""
    if not state.is_race or state.final is not None or str(state.session_uid) in state.store.doc(
            season_key(state)).get("races", {}):
        return {}
    table = SPRINT_POINTS if is_sprint(state) else RACE_POINTS
    out = {}
    for car in state.active_cars():
        if car.lap.get("result_status") in _CLASSIFIED and 0 < car.position <= len(table):
            out[_driver_key(car)] = table[car.position - 1]
    return out


def standings(state: RaceState) -> dict:
    doc = state.store.doc(season_key(state)) if state.session else {}
    base = doc.get("base", {})
    points: dict[str, int] = dict(base)
    teams_of: dict[str, tuple[str, str]] = {}
    wins: dict[str, int] = {}
    for race in doc.get("races", {}).values():
        for r in race["results"]:
            points[r["name"]] = points.get(r["name"], 0) + r["points"]
            teams_of[r["name"]] = (r["team"], r["color"])
            if r["pos"] == 1 and not race.get("sprint"):
                wins[r["name"]] = wins.get(r["name"], 0) + 1
    for car in state.cars:
        if car.part:
            teams_of[car.name] = car.team
            points.setdefault(car.name, 0)
    live = _live_points(state)
    me = state.player.name if state.player.part else None

    drivers = []
    for name, pts in points.items():
        team, color = teams_of.get(name, ("—", "#9aa4ad"))
        drivers.append({"name": name, "team": team, "color": color, "points": pts, "live": live.get(name, 0),
                        "wins": wins.get(name, 0), "me": name == me})
    _rank(drivers)

    team_rows: dict[str, dict] = {}
    for d in drivers:
        row = team_rows.setdefault(d["team"], {"name": d["team"], "color": d["color"], "points": 0, "live": 0,
                                               "me": False})
        row["points"] += d["points"]
        row["live"] += d["live"]
        row["me"] = row["me"] or d["me"]
    teams = [t for t in team_rows.values() if t["name"] != "—"]
    _rank(teams)
    return {"drivers": drivers, "teams": teams, "liveRace": bool(live), "sprint": is_sprint(state) if live else False,
            "races": len(doc.get("races", {})), "hasBase": bool(base),
            "track": C.TRACKS.get(state.session.get("track_id", -1), "") if state.session else ""}


def _rank(rows: list[dict]) -> None:
    """Current position (before this race) and projected position (with live points)."""
    rows.sort(key=lambda r: (-r["points"], r["name"]))
    for i, r in enumerate(rows, start=1):
        r["pos"] = i
    for i, r in enumerate(sorted(rows, key=lambda r: (-(r["points"] + r["live"]), r["pos"])), start=1):
        r["livePos"] = i
    rows.sort(key=lambda r: r["livePos"])


def player_summary(state: RaceState) -> str | None:
    """'V šampionátu jsi P3, 12 bodů za Norrisem' – for the engineer after the flag."""
    table = standings(state)
    if not table["races"] and not table["hasBase"]:
        return None
    me = next((d for d in table["drivers"] if d["me"]), None)
    if not me:
        return None
    pos, total = me["livePos"], me["points"] + me["live"]
    if pos == 1:
        second = next((d for d in table["drivers"] if d["livePos"] == 2), None)
        lead = total - (second["points"] + second["live"]) if second else 0
        return f"V šampionátu vedeš o {plural(lead, 'bod', 'body', 'bodů')}." if lead else "V šampionátu vedeš."
    ahead = next(d for d in table["drivers"] if d["livePos"] == pos - 1)
    gap = ahead["points"] + ahead["live"] - total
    if gap == 0:
        return f"V šampionátu jsi P{pos}, se stejným počtem bodů jako {ahead['name']}."
    return f"V šampionátu jsi P{pos}. Před tebou je {ahead['name']}, o {plural(gap, 'bod', 'body', 'bodů')}."
