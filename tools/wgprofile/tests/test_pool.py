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
    assert cli.default_workers() == 6            # capped: remote reads are network-bound
    monkeypatch.setattr(cli, "total_ram_gb", lambda: 8.0)
    assert cli.default_workers() == 3            # (8 - 2) // 2
    monkeypatch.setattr(cli, "total_ram_gb", lambda: 3.0)
    assert cli.default_workers() == 1
    monkeypatch.setattr(cli, "total_ram_gb", lambda: None)
    assert cli.default_workers() == 4            # unknown memory: cautious


def slow(slug, _):
    import time
    if slug != "fast":
        time.sleep(60)
    return {"slug": slug, "status": "ok"}


def test_a_stopped_run_leaves_no_workers_behind():
    import multiprocessing
    import time
    jobs = [((s, None), {"slug": s}) for s in ("fast", "a", "b", "c")]
    gen = _pool_results(slow, jobs, workers=2)
    assert next(gen)["slug"] == "fast"                  # running, two workers busy for a minute
    t0 = time.time()
    gen.close()                                         # what Ctrl-C or kill does to the run's loop
    for _ in range(50):
        if not multiprocessing.active_children():
            break
        time.sleep(0.1)
    assert multiprocessing.active_children() == [] and time.time() - t0 < 5


def test_a_stopped_run_stops_forked_workers_that_inherited_its_sigterm_handler(monkeypatch):
    # Linux forks the workers: they inherit the run's SIGTERM handler (cli._on_sigterm, which
    # raises SystemExit), so without the pool's initializer they'd survive being stopped.
    import multiprocessing
    import signal
    import time
    from wgprofile import cli
    if "fork" not in multiprocessing.get_all_start_methods():
        return
    monkeypatch.setattr(cli, "MP_CONTEXT", multiprocessing.get_context("fork"))
    old = signal.signal(signal.SIGTERM, cli._on_sigterm)
    try:
        before = {p.pid for p in multiprocessing.active_children()}
        gen = _pool_results(slow, [((s, None), {"slug": s}) for s in ("fast", "a", "b", "c")], workers=2)
        assert next(gen)["slug"] == "fast"
        t0 = time.time()
        gen.close()
        mine = lambda: [p for p in multiprocessing.active_children() if p.pid not in before]
        for _ in range(50):
            if not mine():
                break
            time.sleep(0.1)
        assert mine() == [] and time.time() - t0 < 5
    finally:
        signal.signal(signal.SIGTERM, old)
