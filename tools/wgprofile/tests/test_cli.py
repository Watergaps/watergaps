"""cli: push order, and what a compute pass records for each outcome."""
import json
import sys

import pytest

from wgprofile import cli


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


def test_push_of_the_lakes_publishes_their_terrain_first_uncompressed(monkeypatch, tmp_path):
    calls = _push_env(monkeypatch, tmp_path)
    (tmp_path / "terrain").mkdir()
    cli.main(["--out", str(tmp_path), "push", "r2:b/lakes/v1"])
    assert [c[1] for c in calls] == ["sync", "copy", "copy", "sync"]
    terrain, data, index, prune = calls
    assert terrain[2:4] == [str(tmp_path / "terrain"), "r2:b/lakes/v1/terrain"]
    assert "Content-Encoding: gzip" not in terrain and "Content-Type: image/png" in terrain
    assert terrain[terrain.index("--max-delete") + 1] == "100"
    assert "/terrain/**" in prune and "/lakes.json" in index        # the JSON prune leaves the terrain alone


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
        for pat in ("*.tmp", "*.part"):
            assert pat in c                                             # never published
    assert prune[prune.index("--max-delete") + 1] == "100"
    # all published from the compressed copy, marked as such
    assert all(c[2] == str(tmp_path / ".gz") and "Content-Encoding: gzip" in c for c in calls)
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


def test_the_published_copy_is_compressed_and_only_changed_files_are_redone(tmp_path):
    import gzip
    import os
    out = tmp_path
    (out / "rivers").mkdir()
    (out / "rivers" / "r_1_1.json").write_text('{"a": 1}' * 500)
    (out / "manifest.json").write_text('{"count": 1}')
    (out / ".index.json").write_text("{}")                             # local only
    g = cli.gz_mirror(out)
    assert sorted(p.relative_to(g).as_posix() for p in g.rglob("*.json")) == ["manifest.json", "rivers/r_1_1.json"]
    first = (g / "rivers" / "r_1_1.json").read_bytes()
    assert gzip.decompress(first) == (out / "rivers" / "r_1_1.json").read_bytes() and len(first) < 100
    t0 = (g / "rivers" / "r_1_1.json").stat().st_mtime_ns
    cli.gz_mirror(out)                                                 # unchanged: not rewritten
    assert (g / "rivers" / "r_1_1.json").stat().st_mtime_ns == t0
    (out / "rivers" / "r_1_1.json").unlink()                           # gone: its copy goes too
    cli.gz_mirror(out)
    assert not (g / "rivers" / "r_1_1.json").exists()
    # same contents, same bytes (no timestamp): rclone's checksums skip it
    (out / "rivers" / "r_1_1.json").write_text('{"a": 1}' * 500)
    os.utime(out / "rivers" / "r_1_1.json", None)
    cli.gz_mirror(out)
    assert (g / "rivers" / "r_1_1.json").read_bytes() == first


def test_a_compressed_published_manifest_is_counted(monkeypatch):
    import gzip
    monkeypatch.setattr(cli.subprocess, "run", lambda cmd, **k: _Done(0, gzip.compress(b'{"count": 7858}', mtime=0)))
    assert cli._published_count("r2:b/rivers/v1") == 7858


def test_the_data_folder_comes_from_the_environment_and_must_exist(monkeypatch, tmp_path):
    monkeypatch.delenv(cli.DATA_ENV, raising=False)
    assert cli.default_data() == cli.HERE / "data"
    monkeypatch.setenv(cli.DATA_ENV, str(tmp_path))
    assert cli.default_data() == tmp_path
    # an external drive not mounted: stop before anything runs
    monkeypatch.setenv(cli.DATA_ENV, str(tmp_path / "SSD" / "wgdata"))
    with pytest.raises(SystemExit, match="is its drive mounted"):
        cli.main(["rivers"])
    with pytest.raises(SystemExit, match="is its drive mounted"):
        cli.main(["--data", str(tmp_path / "nowhere"), "rivers"])


def test_the_tile_report_counts_tiles_on_disk_and_warns_when_most_are_not(tmp_path, capsys):
    from wgprofile.dem import TileStore
    st = TileStore(tmp_path)
    names = [st.tile_name(la, lo) for la in range(0, 5) for lo in range(0, 5)]
    (tmp_path / "dem").mkdir(exist_ok=True)
    (tmp_path / "dem" / "tileList.txt").write_text("\n".join(names) + "\n")
    for n in names[:3]:
        st.path(n).write_bytes(b"")
    r = cli.tile_report(st, [(0.5, 0.5, 4.5, 4.5)], "a test")
    assert r == {"need": 25, "local": 3, "remote": 22}
    out = capsys.readouterr().out
    assert "3 of 25 Copernicus tiles on disk" in out and "WARNING: most tiles aren't on disk" in out
