"""cli: push order, and what a compute pass records for each outcome."""
import json

import pytest

from wgprofile import cli
from wgprofile.net import write_atomic


# ---- push: data, then the index files, then prune
def test_push_uploads_index_files_after_the_data(monkeypatch, tmp_path):
    calls = []
    monkeypatch.setattr(cli.shutil, "which", lambda name: "/usr/bin/rclone")
    monkeypatch.setattr(cli.subprocess, "call", lambda cmd: calls.append(cmd) or 0)
    cli.main(["--out", str(tmp_path), "push", "r2:b/profiles/v1"])
    assert [c[1] for c in calls] == ["copy", "copy", "sync"]
    data, index, prune = calls
    for f in cli.INDEX_FILES:
        assert ["--exclude", "/" + f] == data[data.index("/" + f) - 1:data.index("/" + f) + 1]
        assert "/" + f in index
    assert "--include" not in data and "--exclude" not in index        # index step: only the index files
    for c in (data, prune):
        assert ".state/**" in c and "debug/**" in c                    # never published
    assert all("--s3-no-check-bucket" in c for c in calls)


def test_push_stops_at_the_first_failed_step(monkeypatch, tmp_path):
    calls = []
    monkeypatch.setattr(cli.shutil, "which", lambda name: "/usr/bin/rclone")
    monkeypatch.setattr(cli.subprocess, "call", lambda cmd: calls.append(cmd) or 3)
    with pytest.raises(SystemExit) as e:
        cli.main(["--out", str(tmp_path), "push", "r2:b/profiles/v1", "--dry-run"])
    assert e.value.code == 3 and len(calls) == 1 and "--dry-run" in calls[0]   # never prunes after a failure


# ---- a compute pass: what each outcome leaves in the state file
def _pass(tmp_path, monkeypatch, prev, result):
    out, data = tmp_path / "out", tmp_path / "data"
    data.mkdir(parents=True, exist_ok=True)
    if prev:
        write_atomic(out / ".state" / "td_1.json", json.dumps(prev))
    monkeypatch.setattr(cli, "_pool_results", lambda fn, jobs, workers: iter([result]))
    ok, err, pending = cli._run_pass(data, out, [{"slug": "td_1", "id": "TD 1", "dem": "cop30"}], 1, wide=False)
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
    ok, err, _ = cli._run_pass(data, out, [{"slug": "td_1", "id": "TD 1", "dem": "cop30"}], 1, wide=True)
    st = cli._get_status(out, "td_1")
    assert err == 1 and st["status"] == "ok" and st["wide"] == "pending"      # retried next run
