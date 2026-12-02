"""Strategy simulator, championship standings and per-track setups."""
import json

import pytest

from race_engineer import championship, setup_presets, simulation
from race_engineer.engineer.setup_advisor import PARAMS
from race_engineer.simulator import Simulator
from race_engineer.state import RaceState
from race_engineer.storage import Store
from race_engineer.udp.packets import parse_packet


def drive(state, sim, until_lap=None):
    while not sim.done and (until_lap is None or sim.cars[7].lap < until_lap):
        for datagram in sim.step(0.05):
            state.apply(*parse_packet(datagram))


@pytest.fixture(scope="module")
def mid_race():
    state = RaceState()
    drive(state, Simulator(laps=20, player_pit_lap=15), until_lap=6)
    return state


def test_simulator_returns_ranked_legal_plans(mid_race):
    result = simulation.simulate(mid_race, 22.0)
    json.dumps(result)
    opts = result["options"]
    assert opts and opts[0] is result["best"] and opts[0]["delta"] == 0
    assert all(a["total"] <= b["total"] for a, b in zip(opts, opts[1:]))
    # one compound used so far and the race has a pit window: staying out on it is not a legal plan
    assert all(o["stops"] for o in opts)
    assert all(1 <= o["finishPos"] <= 20 for o in opts)
    lap = mid_race.player.lap["lap_num"]
    assert all(lap <= st["lap"] < 20 for o in opts for st in o["stops"])
    rejoin = result["rejoin"]
    assert rejoin and 1 <= rejoin["pos"] <= 20 and 0 <= rejoin["ghost_m"] < mid_race.track_length


def test_cheap_stop_under_safety_car_never_makes_the_race_slower(mid_race):
    green = simulation.simulate(mid_race, 22.0)["best"]["total"]
    sc = simulation.simulate(mid_race, 12.0)["best"]["total"]
    assert sc < green


def test_championship_records_race_and_projects_live(tmp_path):
    state = RaceState(Store(tmp_path))
    sim = Simulator(laps=2)
    mid = None
    while not sim.done:
        for datagram in sim.step(0.05):
            state.apply(*parse_packet(datagram))
        if sim.frame == 1500:
            mid = championship.standings(state)
    assert mid["liveRace"] and sum(d["live"] for d in mid["drivers"]) == 101  # 25+18+...+1
    final = championship.standings(state)
    assert final["races"] == 1 and not final["liveRace"]
    assert sum(d["points"] for d in final["drivers"]) == 101
    assert sum(t["points"] for t in final["teams"]) == 101
    # the same classification packet arriving again (results screen repeats it) is not counted twice
    championship.record_result(state, state.final)
    assert championship.standings(state)["races"] == 1
    # starting points typed in for a season already running
    leader = final["drivers"][0]["name"]
    championship.set_base(state, {"Player": 200})
    table = championship.standings(state)
    assert table["drivers"][0]["name"] == "Player" and table["drivers"][0]["points"] >= 200
    assert leader in [d["name"] for d in table["drivers"]]
    saved = json.loads((tmp_path / "seasons" / "0.json").read_text("utf-8"))
    assert saved["base"]["Player"] == 200 and len(saved["races"]) == 1
    assert "šampionátu" in championship.player_summary(state)


def test_sprint_detection_uses_weekend_structure():
    state = RaceState()
    state.session = {"session_type": 15, "weekend_structure": [1, 10, 11, 12, 15, 5, 6, 7, 16, 0, 0, 0],
                     "num_sessions_in_weekend": 9}
    assert championship.is_sprint(state)
    state.session["session_type"] = 16
    assert not championship.is_sprint(state)
    state.session = {"session_type": 15, "weekend_structure": [1, 2, 3, 5, 6, 7, 15, 0, 0, 0, 0, 0],
                     "num_sessions_in_weekend": 7}
    assert not championship.is_sprint(state)


def test_every_track_baseline_is_inside_garage_limits():
    for track_id in setup_presets.PROFILES:
        setup = setup_presets.baseline(track_id)
        for key, value in setup.items():
            _, _, lo, hi, _ = PARAMS[key]
            assert lo <= value <= hi, (track_id, key, value)
    monza, monaco = setup_presets.baseline(11), setup_presets.baseline(5)
    assert monza["rear_wing"] < 10 < 40 < monaco["rear_wing"]


def test_track_setup_prefers_your_fastest_stored_setup():
    state = RaceState()
    drive(state, Simulator(laps=2))
    info = setup_presets.for_track(state, 11)
    json.dumps(info)
    assert info["best"]["best_ms"] == state.player.best_ms and info["baseline"]
    assert any(t["id"] == 11 and t["best_ms"] for t in info["tracks"])
    assert setup_presets.for_track(state, 5)["best"] is None
