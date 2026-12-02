"""cli: push order, and what a compute pass records for each outcome."""
import json
import sys

import pytest

from wgprofile import cli
from wgprofile.net import write_atomic


# ---- push: data, then the index files, then prune; never wipes the bucket
class _Done:
    def __init__(self, rc=0, out=""):
        self.returncode, self.stdout = rc, out


def _push_env(monkeypatch, tmp_path, local=10, published=None, rc=0):
    calls = []
    (tmp_path / "manifest.json").write_text(json.dumps({"profiles": {f"TD {i}": {} for i in range(local)}}))
    monkeypatch.setattr(cli.shutil, "which", lambda name: "/usr/bin/rclone")
    monkeypatch.setattr(cli.subprocess, "call", lambda cmd: calls.append(cmd) or rc)
    pub = json.dumps({"profiles": {f"TD {i}": {} for i in range(published)}}) if published is not None else ""
    monkeypatch.setattr(cli.subprocess, "run", lambda cmd, **k: _Done(0 if published is not None else 1, pub))
    return calls


def test_push_uploads_index_files_after_the_data(monkeypatch, tmp_path):
    calls = _push_env(monkeypatch, tmp_path)
    cli.main(["--out", str(tmp_path), "push", "r2:b/profiles/v1"])
    assert [c[1] for c in calls] == ["copy", "copy", "sync"]
    data, index, prune = calls
    for f in cli.INDEX_FILES:
        assert ["--exclude", "/" + f] == data[data.index("/" + f) - 1:data.index("/" + f) + 1]
        assert "/" + f in index
    assert "--include" not in data and "--exclude" not in index        # index step: only the index files
    for c in (data, prune):
        for pat in (".state/**", "debug/**", "*.tmp", "*.part"):
            assert pat in c                                             # never published
    assert prune[prune.index("--max-delete") + 1] == "100"
    assert all("--s3-no-check-bucket" in c for c in calls)


def test_push_stops_at_the_first_failed_step(monkeypatch, tmp_path):
    calls = _push_env(monkeypatch, tmp_path, rc=3)
    with pytest.raises(SystemExit) as e:
        cli.main(["--out", str(tmp_path), "push", "r2:b/profiles/v1", "--dry-run"])
    assert e.value.code == 3 and len(calls) == 1 and "--dry-run" in calls[0]   # never prunes after a failure


def test_push_refuses_to_shrink_the_published_set(monkeypatch, tmp_path):
    calls = _push_env(monkeypatch, tmp_path, local=40, published=5000)     # e.g. a fresh out/ on a new machine
    with pytest.raises(SystemExit) as e:
        cli.main(["--out", str(tmp_path), "push", "r2:b/profiles/v1"])
    assert "would delete" in str(e.value.code) and calls == []
    cli.main(["--out", str(tmp_path), "push", "r2:b/profiles/v1", "--allow-shrink", "--max-delete", "6000"])
    assert len(calls) == 3 and calls[2][calls[2].index("--max-delete") + 1] == "6000"


def test_push_needs_a_manifest(monkeypatch, tmp_path):
    calls = _push_env(monkeypatch, tmp_path)
    (tmp_path / "manifest.json").unlink()
    with pytest.raises(SystemExit) as e:
        cli.main(["--out", str(tmp_path), "push", "r2:b/profiles/v1"])
    assert "not found" in str(e.value.code) and calls == []


def test_a_first_push_needs_no_published_manifest(monkeypatch, tmp_path):
    calls = _push_env(monkeypatch, tmp_path, local=10, published=None)
    cli.main(["--out", str(tmp_path), "push", "r2:b/profiles/v1"])
    assert len(calls) == 3


# ---- a compute pass: what each outcome leaves in the state file
def _pass(tmp_path, monkeypatch, prev, result):
    out, data = tmp_path / "out", tmp_path / "data"
    data.mkdir(parents=True, exist_ok=True)
    if prev:
        write_atomic(out / ".state" / "td_1.json", json.dumps(prev))
    monkeypatch.setattr(cli, "_pool_results", lambda fn, jobs, workers: iter([result]))
    ok, err, pending, _ = cli._run_pass(data, out, [{"slug": "td_1", "id": "TD 1", "dem": "cop30"}], 1, wide=False)
    return (ok, err, pending), cli._get_status(out, "td_1"), data


def test_a_failed_recompute_keeps_serving_the_last_good_profile(tmp_path, monkeypatch):
    prev = {"id": "TD 1", "status": "ok", "hash": "old", "summary": {"name": "X"}}
    (ok, err, _), st, data = _pass(tmp_path, monkeypatch, prev,
                                   {"id": "TD 1", "slug": "td_1", "status": "error", "reason": "boom"})
    assert (ok, err) == (0, 1)
    assert st["status"] == "error" and st["last_ok_hash"] == "old" and st["last_ok_summary"] == {"name": "X"}
    assert json.loads((data / "failures.jsonl").read_text().splitlines()[-1])["reason"] == "boom"


def test_a_success_needing_the_wider_window_is_pending(tmp_path, monkeypatch):
    res = {"id": "TD 1", "slug": "td_1", "status": "ok", "hash": "h", "dem": "cop30", "secs": 1,
           "wide": "pending"}
    (ok, err, pending), st, _ = _pass(tmp_path, monkeypatch, None, res)
    assert (ok, err, pending) == (1, 0, {"td_1"}) and st["wide"] == "pending" and st["hash"] == "h"


def test_a_failed_wider_window_keeps_the_normal_profile(tmp_path, monkeypatch):
    out, data = tmp_path / "out", tmp_path / "data"
    data.mkdir(parents=True)
    prev = {"id": "TD 1", "status": "ok", "hash": "h", "wide": "pending"}
    write_atomic(out / ".state" / "td_1.json", json.dumps(prev))
    monkeypatch.setattr(cli, "_pool_results", lambda fn, jobs, workers: iter(
        [{"id": "TD 1", "slug": "td_1", "status": "error", "reason": "no tile"}]))
    ok, err, _, _ = cli._run_pass(data, out, [{"slug": "td_1", "id": "TD 1", "dem": "cop30"}], 1, wide=True)
    st = cli._get_status(out, "td_1")
    assert err == 1 and st["status"] == "ok" and st["wide"] == "pending"      # retried next run


# ---- permanent errors
def test_a_permanent_error_is_not_retried_until_the_inputs_change(tmp_path, monkeypatch):
    from wgprofile.profile import inputs_hash
    out, data = tmp_path / "out", tmp_path / "data"
    data.mkdir(parents=True)
    rec = {"slug": "td_1", "id": "TD 1", "status": "ok", "dem": "cop30", "coords": [[45.0, -17.0], [45.1, -17.1]],
           "pp": {"lon": 45.05, "lat": -17.05}, "checkpoints": [], "meta": {}}
    write_atomic(out / ".state" / "td_1.json", json.dumps({"id": "TD 1", "status": "error", "permanent": True,
                                                         "hash": inputs_hash(rec), "reason": "NoDemData: 100%"}))
    ran = []
    monkeypatch.setattr(cli, "_run_pass", lambda d, o, todo, w, wide, filled=(): ran.append([r["slug"] for r in todo]) or (0, 0, set(), set()))
    monkeypatch.setattr(cli, "_big_pass", lambda *a: 0)
    assert cli.stage_calc(data, out, [rec], 1) == (0, 0) and ran == [[]]      # skipped, not a failure
    moved = {**rec, "coords": [[45.0, -17.0], [45.2, -17.1]]}                # new inputs: try again
    cli.stage_calc(data, out, [moved], 1)
    assert ran[-1] == ["td_1"]


def test_a_permanent_error_does_not_fail_the_run(tmp_path, monkeypatch):
    (ok, err, _), st, _ = _pass(tmp_path, monkeypatch, None, {"id": "TD 1", "slug": "td_1", "status": "error",
                                                              "reason": "NoDemData: 100% of the river has no DEM data",
                                                              "permanent": True, "hash": "h"})
    assert err == 0 and st["permanent"] and st["hash"] == "h"


# ---- one run at a time
def test_a_second_run_on_the_same_data_is_refused(tmp_path):
    with cli.RunLock(tmp_path):
        with pytest.raises(SystemExit) as e:
            with cli.RunLock(tmp_path):
                pass
        assert "another wgprofile run" in str(e.value.code)
    assert not (tmp_path / "wgprofile.lock").exists()            # released


def test_a_lock_left_by_a_dead_run_is_taken_over(tmp_path):
    (tmp_path / "wgprofile.lock").write_text(json.dumps({"pid": 2 ** 22 + 12345, "host": cli._host()}))
    with cli.RunLock(tmp_path):
        assert json.loads((tmp_path / "wgprofile.lock").read_text())["pid"] == cli.os.getpid()


def test_a_lock_from_another_machine_is_left_alone(tmp_path):
    (tmp_path / "wgprofile.lock").write_text(json.dumps({"pid": 1, "host": "other-pc"}))
    with pytest.raises(SystemExit) as e:
        with cli.RunLock(tmp_path):
            pass
    assert "other-pc" in str(e.value.code)


def test_the_lock_is_released_when_a_run_fails(tmp_path):
    with pytest.raises(SystemExit):
        with cli.RunLock(tmp_path):
            sys.exit(2)
    assert not (tmp_path / "wgprofile.lock").exists()
