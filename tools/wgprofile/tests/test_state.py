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
