"""Rerun safety: input hashes and atomic writes."""
import copy

from wgprofile.net import write_atomic
from wgprofile.profile import inputs_hash

REC = {"dem": "cop30", "coords": [[45.0, -17.0], [45.1, -17.1]],
       "pp": {"lon": 45.05, "lat": -17.05}, "checkpoints": [], "meta": {"name": "x"}}


def test_hash_is_stable_and_sees_input_changes():
    assert inputs_hash(REC) == inputs_hash(copy.deepcopy(REC))
    moved = copy.deepcopy(REC)
    moved["coords"][1][0] += 0.001
    assert inputs_hash(moved) != inputs_hash(REC)
    other_dem = dict(REC, dem="3dep")
    assert inputs_hash(other_dem) != inputs_hash(REC)


def test_write_atomic_leaves_no_temp_file(tmp_path):
    p = tmp_path / "a" / "b.json"
    write_atomic(p, "one")
    write_atomic(p, b"two")
    assert p.read_bytes() == b"two"
    assert [f.name for f in p.parent.iterdir()] == ["b.json"]


def test_manifest_and_river_list(tmp_path):
    import json
    from wgprofile.cli import summary, write_manifest
    out, data = tmp_path / "out", tmp_path / "data"
    prof = {"id": "TD 1", "meta": {"RIVER_NAME": None, "MAIN_RIV_NAME": "Ranobe", "MAIN_BAS_NAME": "Mangoky",
                                   "CONTINENT": "AF"},
            "pp": {"lon": 44.5, "lat": -17.5}, "s_km": [0, 0.2, 52.4], "dem_key": "cop30"}
    write_atomic(out / "profiles" / "td_1.json", json.dumps(prof))
    # one profile with its summary saved, one from before summaries existed, one failed
    write_atomic(out / ".state" / "td_1.json", json.dumps({"id": "TD 1", "status": "ok", "hash": "abcdef0123",
                                                           "summary": summary(prof)}))
    write_atomic(out / "profiles" / "td_2.json", json.dumps({**prof, "id": "TD 2"}))
    write_atomic(out / ".state" / "td_2.json", json.dumps({"id": "TD 2", "status": "ok", "hash": "1234567890"}))
    write_atomic(out / ".state" / "td_3.json", json.dumps({"id": "TD 3", "status": "error"}))
    write_atomic(data / "names" / "td_2.json", json.dumps({"name": "Ranobe Creek"}))
    assert write_manifest(data, out) == 2
    man = json.loads((out / "manifest.json").read_text())["profiles"]
    assert {k: {kk: vv for kk, vv in v.items() if kk != "h"} for k, v in man.items()} == \
        {"TD 1": {"f": "td_1"}, "TD 2": {"f": "td_2", "osm_name": "Ranobe Creek"}}
    # the version changes when a later pass rewrites the file (same inputs hash)
    h1 = man["TD 1"]["h"]
    assert len(h1) == 8
    write_atomic(out / "profiles" / "td_1.json", json.dumps({**prof, "spill": {"big": {}}}))
    write_manifest(data, out)
    assert json.loads((out / "manifest.json").read_text())["profiles"]["TD 1"]["h"] != h1
    rivers = {r["id"]: r for r in json.loads((out / "rivers.json").read_text())["rivers"]}
    assert set(rivers) == {"TD 1", "TD 2"}
    assert rivers["TD 1"] == {"id": "TD 1", "main": "Ranobe", "basin": "Mangoky", "cont": "AF",
                              "lon": 44.5, "lat": -17.5, "km": 52.4, "dem": "cop30"}   # no null name
    assert rivers["TD 2"]["osm_name"] == "Ranobe Creek"


def test_a_skip_never_unpublishes_a_profile(tmp_path):
    import json
    from wgprofile.cli import _get_status, _record_skip, write_manifest
    out, data = tmp_path / "out", tmp_path / "data"
    prof = {"id": "TD 1", "meta": {}, "pp": {"lon": 0, "lat": 0}, "s_km": [0, 1], "dem_key": "cop30"}
    write_atomic(out / "profiles" / "td_1.json", json.dumps(prof))
    write_atomic(out / ".state" / "td_1.json", json.dumps({"id": "TD 1", "status": "ok", "hash": "abc"}))
    # e.g. `run --dem 3dep` over a TD outside 3DEP: skipped this run
    _record_skip(out, {"slug": "td_1", "id": "TD 1", "status": "skip", "reason": "outside USGS 3DEP coverage"})
    st = _get_status(out, "td_1")
    assert st["status"] == "ok" and st["hash"] == "abc" and st["skipped"] == "outside USGS 3DEP coverage"
    assert write_manifest(data, out) == 1                               # still published
    # a TD never computed is recorded as skipped
    _record_skip(out, {"slug": "td_2", "id": "TD 2", "status": "skip", "reason": "no TD reach line"})
    assert _get_status(out, "td_2") == {"id": "TD 2", "status": "skip", "reason": "no TD reach line", "t": _get_status(out, "td_2")["t"]}
