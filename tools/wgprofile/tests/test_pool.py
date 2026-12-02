"""A worker that dies (out of memory, a native crash) must not end the run: only the TD
that killed it is reported, and every other TD still gets computed."""
import os

from wgprofile.cli import _pool_results


def job(slug, poison):
    if slug == poison:
        os._exit(1)                 # what the OOM killer or a segfault looks like to the pool
    return {"slug": slug, "status": "ok"}


def test_a_dying_worker_costs_only_its_own_td():
    slugs = [f"td{i}" for i in range(12)]
    jobs = [((s, "td3"), {"slug": s, "id": s}) for s in slugs]
    res = {r["slug"]: r for r in _pool_results(job, jobs, workers=3)}
    assert set(res) == set(slugs)                       # every TD gets a result
    assert res["td3"]["status"] == "error" and "died" in res["td3"]["reason"]
    assert all(res[s]["status"] == "ok" for s in slugs if s != "td3")


def test_no_crash_no_change():
    jobs = [((f"td{i}", None), {"slug": f"td{i}"}) for i in range(5)]
    assert sorted(r["slug"] for r in _pool_results(job, jobs, workers=2)) == [f"td{i}" for i in range(5)]


def test_default_workers_fits_in_memory(monkeypatch):
    from wgprofile import cli
    monkeypatch.setattr(cli.os, "cpu_count", lambda: 12)
    monkeypatch.setattr(cli, "total_ram_gb", lambda: 18.0)
    assert cli.default_workers() == 5            # (18 - 2) // 3, not 11 cores
    monkeypatch.setattr(cli, "total_ram_gb", lambda: 64.0)
    assert cli.default_workers() == 11           # plenty of memory: one per spare core
    monkeypatch.setattr(cli, "total_ram_gb", lambda: 4.0)
    assert cli.default_workers() == 1
    monkeypatch.setattr(cli, "total_ram_gb", lambda: None)
    assert cli.default_workers() == 4            # unknown memory: cautious
