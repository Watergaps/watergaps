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
    (tmp_path / "manifest.json").write_text(json.dumps({"format": 2, "version": "v", "count": local}))
    monkeypatch.setattr(cli.shutil, "which", lambda name: "/usr/bin/rclone")
    monkeypatch.setattr(cli.subprocess, "call", lambda cmd: calls.append(cmd) or rc)
    # the published manifest: the river count (or an older manifest's list of profiles)
    pub = json.dumps({"format": 2, "count": published} if published is not None and published % 2 == 0
                     else {"profiles": {f"R {i}": {} for i in range(published or 0)}}) if published is not None else ""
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
        for pat in ("/.index.json", "*.tmp", "*.part"):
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
