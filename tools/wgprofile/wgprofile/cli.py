"""wgprofile: precompute elevation profiles for watergaps.com.

    wgprofile plan   [--bbox W,S,E,N]   what would be done (TDs, DEM tiles, GB)
    wgprofile run    [--bbox W,S,E,N]   do everything; safe to interrupt and rerun
    wgprofile status                    counts per stage, recent failures
    wgprofile push   REMOTE             rclone sync out/ to e.g. r2:bucket/profiles/v1

A run ends by rebuilding lakes.json (lake summary for the river list) and the link
previews: og/<slug>.jpg and r/<slug>.html for every river whose profile is newer than
its image (see ogimage.py). Previews need two addresses, given once and remembered in
out/og.json: --site (the map) and --public-url (where out/ is published).

Each run picks up where the last one stopped: finished DEM tiles and
up-to-date profiles are never redone.
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import time
import traceback
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path

from .net import write_atomic

HERE = Path(__file__).resolve().parent.parent


GB_PER_WORKER = 3        # a worker's peak: wide-window terrain, flood test, 10 m routing


def total_ram_gb() -> float | None:
    """Installed memory, or None if it can't be read."""
    try:
        if sys.platform == "win32":
            import ctypes

            class MS(ctypes.Structure):
                _fields_ = [("dwLength", ctypes.c_ulong), ("dwMemoryLoad", ctypes.c_ulong),
                            ("ullTotalPhys", ctypes.c_ulonglong), ("ullAvailPhys", ctypes.c_ulonglong),
                            ("ullTotalPageFile", ctypes.c_ulonglong), ("ullAvailPageFile", ctypes.c_ulonglong),
                            ("ullTotalVirtual", ctypes.c_ulonglong), ("ullAvailVirtual", ctypes.c_ulonglong),
                            ("ullAvailExtendedVirtual", ctypes.c_ulonglong)]
            m = MS(); m.dwLength = ctypes.sizeof(MS)
            ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(m))
            return m.ullTotalPhys / 1e9
        return os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES") / 1e9
    except Exception:
        return None


def default_workers() -> int:
    """One worker per spare core, but no more than memory allows (GB_PER_WORKER each,
    leaving some for the system): too many workers swap, or one is killed for memory."""
    cores = max(1, (os.cpu_count() or 2) - 1)
    ram = total_ram_gb()
    return max(1, min(cores, int((ram - 2) // GB_PER_WORKER))) if ram else min(cores, 4)


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def keep_awake():
    """Stop the computer sleeping while we run (sleep kills downloads)."""
    if sys.platform == "darwin" and shutil.which("caffeinate"):
        subprocess.Popen(["caffeinate", "-i", "-w", str(os.getpid())])
    elif sys.platform == "win32":
        import ctypes
        ES_CONTINUOUS, ES_SYSTEM_REQUIRED = 0x80000000, 0x00000001
        ctypes.windll.kernel32.SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)


def parse_bbox(s):
    if not s:
        return None
    v = tuple(float(x) for x in s.split(","))
    if len(v) != 4:
        raise argparse.ArgumentTypeError("bbox is W,S,E,N")
    return v


# ---------------------------------------------------------------- stages
def stage_lines(data: Path, out: Path, bbox, dem_mode: str, continents=None):
    """Build river lines and pick a DEM per TD (``auto``: 3DEP where it covers, else Copernicus).
    ``continents``: keep only TDs whose CONTINENT is in this set."""
    from .dem import stores
    from .lines import build_lines, write_line
    from .profile import tile_bounds
    st = stores(data, log=log)
    recs = build_lines(data, bbox, log=log)
    if continents:
        recs = [r for r in recs if (r.get("meta") or {}).get("CONTINENT") in continents]
    for r in recs:
        if r["status"] == "ok":
            b = tile_bounds(r)
            if dem_mode == "cop30":
                r["dem"] = "cop30"
            elif st["3dep"].covers(b):
                r["dem"] = "3dep"
            elif dem_mode == "3dep":
                r.update(status="skip", reason="outside USGS 3DEP coverage")
            else:
                r["dem"] = "cop30"
        if r["status"] == "ok":
            write_line(data, r)
        else:
            _record_skip(out, r)
    return recs


def _record_skip(out: Path, r: dict):
    """A skip this run (e.g. --dem 3dep outside its coverage, or a line that can't be
    built after a layer refresh) must not unpublish a profile already made: a good state
    is kept as it is, only noting why this run skipped the TD."""
    prev = _get_status(out, r["slug"]) or {}
    if prev.get("status") == "ok" or prev.get("last_ok_hash"):
        if prev.get("skipped") != r["reason"]:
            _set_status(out, r["slug"], {**prev, "skipped": r["reason"]})
    else:
        _set_status(out, r["slug"], {"id": r["id"], "status": r["status"], "reason": r["reason"]})


def needed_tiles(stores_, recs):
    """{dem key: [tile names]} for the selected TDs."""
    from .profile import tile_bounds
    need = {}
    for r in recs:
        if r["status"] != "ok":
            continue
        store = stores_[r["dem"]]
        b = tile_bounds(r)
        need.setdefault(r["dem"], set()).update(
            n for n in store.tiles_for_bounds(*b) if n in store.existing())
    return {k: sorted(v) for k, v in need.items()}


# Per-output state lives next to the outputs (excluded from push).
def _set_status(out: Path, slug: str, st: dict):
    write_atomic(out / ".state" / f"{slug}.json", json.dumps({**st, "t": time.time()}))


def _get_status(out: Path, slug: str) -> dict | None:
    p = out / ".state" / f"{slug}.json"
    return json.loads(p.read_text()) if p.exists() else None


def _calc_one(line_path: str, data: str, out: str, dem: str, wide: bool = False, fill: bool = False) -> dict:
    """Worker process: compute one profile. Never raises. The result's "wide" is
    "pending" when the flood test needs the wider window (second pass), "done"
    after that pass, else absent. "fill": "pending" when a 3DEP river has land with no
    3DEP data (beyond the US border), to recompute with Copernicus filling the gaps
    (``fill``; its tiles fetched by the caller); "done" once that is done."""
    from .dem import stores
    from .profile import compute, inputs_hash
    rec = {"slug": Path(line_path).stem, "id": Path(line_path).stem}   # until the line file is read
    t0 = time.time()
    try:
        rec = json.loads(Path(line_path).read_text())
        rec["dem"] = dem  # this run's choice; line files are shared between runs
        st = stores(Path(data), log=lambda *a: None)
        fill = fill and rec["dem"] == "3dep"
        prof = compute(rec, st[rec["dem"]], wide=wide, fill=st["cop30"] if fill else None)
        prof["inputs_hash"] = inputs_hash(rec)
        png = prof.pop("_terrain_png", None)
        if png is not None:
            write_atomic(Path(out) / "terrain" / f"{rec['slug']}.png", png)
        write_atomic(Path(out) / "profiles" / f"{rec['slug']}.json",
                     json.dumps(prof, separators=(",", ":")))
        res = {"id": rec["id"], "slug": rec["slug"], "status": "ok", "hash": prof["inputs_hash"],
               "dem": rec["dem"], "secs": round(time.time() - t0, 1), "summary": summary(prof)}
        if wide:
            res["wide"] = "done"
        elif prof["spill"].get("needs_wide"):
            res["wide"] = "pending"
        if fill:
            res["fill"] = "done"
        elif rec["dem"] == "3dep" and (prof["dem_gaps"]["grid"] > 0 or prof["dem_gaps"]["bed"] > 0):
            res["fill"] = "pending"
        return res
    except Exception as e:
        from .profile import NoDemData
        res = {"id": rec["id"], "slug": rec["slug"], "status": "error",
               "reason": f"{type(e).__name__}: {e}", "trace": traceback.format_exc()[-1500:]}
        if isinstance(e, NoDemData):
            if rec.get("dem") == "3dep" and not fill:
                res.update(fill="pending", hash=inputs_hash(rec))   # try again with Copernicus
            else:                            # can't succeed until the inputs change
                res.update(permanent=True, hash=inputs_hash(rec))
        return res


def stage_calc(data: Path, out: Path, recs, workers: int, force=False):
    """Compute profiles in three passes. Pass 1: every TD whose inputs changed.
    Pass 2: TDs whose lakes reached the edge of the flood test's search window
    (state "wide": "pending", from pass 1 or an earlier run) are recomputed with
    the wider window, after fetching the extra DEM tiles here in the main
    process. If pass 2 fails, the pass-1 profile stays and pass 2 retries next run.
    Pass 3 (biglake.py): after the wider window, top outlets whose lakes still reach
    its edge get a growing, coarser window until the lake is bounded (state "big")."""
    from .profile import inputs_hash
    todo, wide_todo, fill_todo, known = [], [], [], 0
    filled = set()                            # 3DEP rivers computed with Copernicus filling gaps
    for r in recs:
        if r["status"] != "ok":
            continue
        st = _get_status(out, r["slug"])
        h = inputs_hash(r)
        if st and st.get("fill") == "done" and not force:
            filled.add(r["slug"])
        fresh = (st and st.get("status") == "ok" and st.get("hash") == h
                 and (out / "profiles" / f"{r['slug']}.json").exists())
        if not force and st and st.get("status") == "error" and st.get("permanent") and st.get("hash") == h:
            known += 1                        # a permanent error, inputs unchanged: don't retry
        elif st and st.get("fill") == "pending" and st.get("hash") == h and not force:
            fill_todo.append(r)
        elif force or not fresh:
            todo.append(r)
        elif st.get("wide") == "pending":
            wide_todo.append(r)
    if known:
        log(f"compute: {known} TDs skipped: permanent errors with unchanged inputs (see `status`)")
    log(f"compute: {len(todo)} profiles to (re)compute, {workers} workers")
    ok, err, pending, need_fill = _run_pass(data, out, todo, workers, wide=False, filled=filled)
    wide_todo += [r for r in todo if r["slug"] in pending]
    fill_todo += [r for r in todo if r["slug"] in need_fill]
    if fill_todo:
        log(f"compute: {len(fill_todo)} 3DEP profiles have land with no 3DEP data (beyond the US border); "
            f"recomputing them with Copernicus filling the gaps")
        ready = _fetch_tiles(data, fill_todo, "cop30", wide=False, why="to fill 3DEP gaps")
        filled |= {r["slug"] for r in ready}
        ok1, err1, pending1, _ = _run_pass(data, out, ready, workers, wide=False, filled=filled)
        ok += ok1
        err += err1 + (len(fill_todo) - len(ready))
        wide_todo = [r for r in wide_todo if r["slug"] not in pending1] + [r for r in ready if r["slug"] in pending1]
    if wide_todo:
        log(f"compute: {len(wide_todo)} profiles have lakes reaching the edge of the search window; "
            f"recomputing them with the wider window")
        ready = _fetch_wide_tiles(data, wide_todo)
        fr = [r for r in ready if r["slug"] in filled]
        ok_fill = {r["slug"] for r in _fetch_tiles(data, fr, "cop30", wide=True, why="to fill 3DEP gaps")}
        ready = [r for r in ready if r["slug"] not in filled or r["slug"] in ok_fill]
        ok2, err2, _, _ = _run_pass(data, out, ready, workers, wide=True, filled=filled)
        err += err2 + (len(wide_todo) - len(ready))
    err += _big_pass(data, out, recs, workers)
    return ok, err


def _pool_results(fn, jobs, workers: int):
    """Run fn(*args) for each (args, ident) in jobs in worker processes; yield each result
    as it completes. A worker that dies (out of memory, a crash in native code) breaks the
    whole pool; then the jobs that were in flight are rerun one at a time, each in a pool
    of its own, so only the one that kills its worker is reported, as an error result
    (ident + status "error"), and the rest go on in a fresh full pool. Never raises
    BrokenProcessPool."""
    from concurrent.futures.process import BrokenProcessPool
    died = "worker process died (out of memory, or a crash in native code)"
    pending = list(jobs)
    while pending:
        done = set()
        try:
            with ProcessPoolExecutor(max_workers=workers) as ex:
                futs = {ex.submit(fn, *args): i for i, (args, _) in enumerate(pending)}
                for f in as_completed(futs):
                    res = f.result()
                    done.add(futs[f])
                    yield res
            return
        except BrokenProcessPool:
            rest = [j for i, j in enumerate(pending) if i not in done]
            # Jobs run in submission order, so the one that died is among the first few left.
            suspects, pending = rest[:2 * workers], rest[2 * workers:]
            log(f"  a worker process died; rerunning the {len(suspects)} TDs that were in flight one at a time")
            for args, ident in suspects:
                try:
                    with ProcessPoolExecutor(max_workers=1) as one:
                        yield one.submit(fn, *args).result()
                except BrokenProcessPool:
                    yield {**ident, "status": "error", "reason": died}


def _big_one(slug: str, data: str, out: str) -> dict:
    """Worker process: pass 3 for one profile. Never raises."""
    from .biglake import big_lakes
    from .dem import stores
    t0 = time.time()
    try:
        p = Path(out) / "profiles" / f"{slug}.json"
        prof = json.loads(p.read_text())
        png = big_lakes(prof, slug, Path(data), stores(Path(data), log=lambda *a: None)["cop30"], log=log)
        if png is None:
            if (prof["spill"].get("big") or {}).get("around"):   # plugs that hold nothing
                write_atomic(p, json.dumps(prof, separators=(",", ":")))
                return {"slug": slug, "status": "ok", "big": "done", "outlets": [], "summary": summary(prof)}
            return {"slug": slug, "status": "ok", "big": "none"}
        write_atomic(Path(out) / "terrain" / f"{slug}_big.png", png)
        write_atomic(p, json.dumps(prof, separators=(",", ":")))
        return {"slug": slug, "status": "ok", "big": "done", "secs": round(time.time() - t0, 1),
                "outlets": prof["spill"]["big"]["outlets"], "summary": summary(prof)}
    except Exception as e:
        return {"slug": slug, "status": "error", "reason": f"{type(e).__name__}: {e}",
                "trace": traceback.format_exc()[-1500:]}


def _big_pass(data: Path, out: Path, recs, workers: int) -> int:
    """Pass 3 for every selected TD that has had the wider window and not yet this
    check (or whose last attempt failed). Returns the number of errors."""
    from .biglake import needs_big
    todo = []
    for r in recs:
        st = _get_status(out, r["slug"]) if r["status"] == "ok" else None
        if not st or st.get("status") != "ok" or st.get("wide") != "done" or st.get("big") in ("done", "none"):
            continue
        p = out / "profiles" / f"{r['slug']}.json"
        if p.exists() and needs_big(json.loads(p.read_text())):
            todo.append(r)
        else:
            _set_status(out, r["slug"], {**st, "big": "none"})
    if not todo:
        return 0
    n = min(workers, 3)   # each grid needs ~1-2 GB of memory
    log(f"compute: {len(todo)} profiles have top outlets whose lakes are bigger than the wider window; "
        f"growing the window ({n} workers)")
    err = 0
    jobs = [((r["slug"], str(data), str(out)), {"slug": r["slug"], "id": r.get("id")}) for r in todo]
    for k, res in enumerate(_pool_results(_big_one, jobs, n), 1):
        st = _get_status(out, res["slug"]) or {}
        if res["status"] != "ok":
            err += 1
            with open(data / "failures.jsonl", "a") as fh:
                fh.write(json.dumps({**res, "big": True, "t": time.time()}) + "\n")
            _set_status(out, res["slug"], {**st, "big": "error"})
            log(f"  [{k}/{len(todo)}] ERROR big {res['slug']}: {res['reason'][:150]}")
            continue
        upd = {**st, "big": res["big"]}
        if res.get("summary"):
            upd["summary"] = res["summary"]
        _set_status(out, res["slug"], upd)
        desc = ", ".join(f"km {o['k']}: {o['status']} +{o['depth']} m, {o['lake_km2']:,.0f} km², "
                         f"{o['vol_km3']:,.0f} km³ (±{o['win_m'] / 1000:.0f} km at {o['res_m']:.0f} m)"
                         for o in res.get("outlets", []))
        log(f"  [{k}/{len(todo)}] ok    big {res['slug']} ({res.get('secs', 0)}s) {desc}")
    return err


def _fetch_tiles(data: Path, recs, key: str, wide: bool, why: str) -> list:
    """Download store ``key``'s tiles each river's flood test needs; return the rivers that
    have them all."""
    from .dem import stores
    from .profile import tile_bounds
    store = stores(data, log=log)[key]
    ready = []
    for r in recs:
        names = [n for n in store.tiles_for_bounds(*tile_bounds(r, wide=wide)) if n in store.existing()]
        missing = [n for n in names if not store.have(n)]
        if missing:
            log(f"  {r['id']}: {len(missing)} {key} tiles {why}")
            if store.fetch_many(missing):
                log(f"  {r['id']}: tiles failed; keeping the last profile, will retry next run")
                continue
        ready.append(r)
    return ready


def _fetch_wide_tiles(data: Path, recs) -> list:
    """Download the DEM tiles the wider window needs; return the TDs that have them all."""
    from .dem import stores
    from .profile import tile_bounds
    st = stores(data, log=log)
    ready = []
    for r in recs:
        store = st[r["dem"]]
        names = [n for n in store.tiles_for_bounds(*tile_bounds(r, wide=True))
                 if n in store.existing()]
        missing = [n for n in names if not store.have(n)]
        if missing:
            log(f"  {r['id']}: {len(missing)} more DEM tiles for the wider window")
            errors = store.fetch_many(missing)
            if errors:
                log(f"  {r['id']}: {len(errors)} tiles failed; keeping the normal profile, will retry next run")
                continue
        ready.append(r)
    return ready


def _run_pass(data: Path, out: Path, todo, workers: int, wide: bool, filled=frozenset()):
    """Compute ``todo`` in worker processes (those in ``filled`` with Copernicus filling
    3DEP's gaps). Returns (ok, errors, slugs pending the wide pass, slugs pending the fill)."""
    ok = err = 0
    pending, need_fill = set(), set()
    tag = "wide " if wide else ""
    jobs = [((str(data / "lines" / f"{r['slug']}.json"), str(data), str(out), r["dem"], wide,
              r["slug"] in filled), {"slug": r["slug"], "id": r["id"]}) for r in todo]
    for k, res in enumerate(_pool_results(_calc_one, jobs, workers), 1):
        prev = _get_status(out, res["slug"]) or {}
        if res["status"] != "ok" and res.get("fill") == "pending":
            need_fill.add(res["slug"])       # no 3DEP data here: the fill pass tries Copernicus
            _set_status(out, res["slug"], {**prev, "fill": "pending"} if prev.get("status") == "ok" else res)
            log(f"  [{k}/{len(todo)}] {tag}{res['id']}: no 3DEP data, will fill from Copernicus")
            continue
        if res["status"] != "ok":
            with open(data / "failures.jsonl", "a") as fh:
                fh.write(json.dumps({**res, "wide": wide, "t": time.time()}) + "\n")
            if res.get("permanent"):         # not retried, and not a failed run
                log(f"  [{k}/{len(todo)}] ERROR {tag}{res['id']} (permanent for these inputs): {res['reason'][:130]}")
            else:
                err += 1
                log(f"  [{k}/{len(todo)}] ERROR {tag}{res['id']}: {res['reason'][:150]}")
            if wide and prev.get("status") == "ok":
                continue   # keep the normal profile (still "wide": "pending": retried next run)
            # Keep serving the last good profile until a recompute succeeds.
            last = prev.get("hash") if prev.get("status") == "ok" else prev.get("last_ok_hash")
            if last:
                res["last_ok_hash"] = last
                sm = prev.get("summary") if prev.get("status") == "ok" else prev.get("last_ok_summary")
                if sm:
                    res["last_ok_summary"] = sm
            _set_status(out, res["slug"], res)
            continue
        _set_status(out, res["slug"], res)
        ok += 1
        if res.get("wide") == "pending":
            pending.add(res["slug"])
        if res.get("fill") == "pending":
            need_fill.add(res["slug"])
        log(f"  [{k}/{len(todo)}] ok    {tag}{res['id']} [{res['dem']}{'+cop30' if res.get('fill') == 'done' else ''}] ({res['secs']}s)"
            + (" - lakes reach the window edge" if res.get("wide") == "pending" else ""))
    return ok, err, pending, need_fill


def stage_names(data: Path, out: Path, recs):
    """OSM names for TDs whose data has no RIVER_NAME (cached; never fails the run)."""
    from .names import name_for
    todo = [r for r in recs if r["status"] == "ok" and not r["meta"].get("RIVER_NAME")
            and not (data / "names" / f"{r['slug']}.json").exists()
            and (out / "profiles" / f"{r['slug']}.json").exists()]
    if not todo:
        return
    log(f"names: looking up {len(todo)} unnamed rivers in OpenStreetMap")
    found = 0
    for k, r in enumerate(todo, 1):
        prof = json.loads((out / "profiles" / f"{r['slug']}.json").read_text())
        n = name_for(data, r["slug"], prof, log=log)
        found += bool(n)
        if k % 25 == 0 or k == len(todo):
            log(f"  [{k}/{len(todo)}] {found} named so far")


def summary(prof: dict) -> dict:
    """What the page's river list shows for one profile (see rivers.json)."""
    m = prof.get("meta") or {}
    return {"name": m.get("RIVER_NAME"), "main": m.get("MAIN_RIV_NAME"), "basin": m.get("MAIN_BAS_NAME"),
            "cont": m.get("CONTINENT"), "lon": prof["pp"]["lon"], "lat": prof["pp"]["lat"],
            "km": prof["s_km"][-1], "dem": prof.get("dem_key")}


def write_manifest(data: Path, out: Path):
    """Index of every profile that exists, read by the web page: manifest.json
    (id -> file and version; loaded with the page) and rivers.json (one row per
    profile for the river list; loaded when the list is opened)."""
    profiles, rivers = {}, []
    for p in sorted((out / ".state").glob("*.json")):
        st = json.loads(p.read_text())
        h = st.get("hash") if st.get("status") == "ok" else st.get("last_ok_hash")
        prof_path = out / "profiles" / f"{p.stem}.json"
        if not (h and prof_path.exists()):
            continue
        # Version for the page's cache: the inputs hash alone doesn't change when the
        # wider window or large-lake pass rewrites the file, so include the file itself.
        import hashlib
        stt = prof_path.stat()
        v = hashlib.sha1(f"{h}|{stt.st_size}|{stt.st_mtime_ns}".encode()).hexdigest()[:8]
        profiles[st["id"]] = {"f": p.stem, "h": v}
        sm = st.get("summary") if st.get("status") == "ok" else st.get("last_ok_summary")
        if sm is None:  # profiles computed before summaries were saved
            sm = summary(json.loads(prof_path.read_text()))
        npath = data / "names" / f"{p.stem}.json"
        if npath.exists():
            nm = json.loads(npath.read_text()).get("name")
            if nm:
                profiles[st["id"]]["osm_name"] = nm
                sm = {**sm, "osm_name": nm}
        rivers.append({"id": st["id"], **{k: v for k, v in sm.items() if v is not None}})
    now = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    write_atomic(out / "manifest.json", json.dumps(
        {"format": 1, "generated": now, "profiles": profiles}, separators=(",", ":"), sort_keys=True))
    write_atomic(out / "rivers.json", json.dumps(
        {"format": 1, "generated": now, "rivers": rivers}, separators=(",", ":")))
    return len(profiles)


# ---------------------------------------------------------------- commands
TILE_GB = {"cop30": 0.035, "3dep": 0.46}


def cmd_plan(a):
    from collections import Counter
    from .dem import stores
    from .fetch import fetch_layers
    fetch_layers(a.data, log=log)
    recs = stage_lines(a.data, a.out, a.bbox, a.dem, a.continent)
    st = stores(a.data, log=log)
    n_ok = sum(r["status"] == "ok" for r in recs)
    print(f"TDs selected: {len(recs)} ({n_ok} usable, {len(recs) - n_ok} skipped)")
    print(f"DEM per TD: {dict(Counter(r['dem'] for r in recs if r['status'] == 'ok'))}")
    for r in recs:
        if r["status"] != "ok":
            print(f"  skip {r['id']}: {r['reason']}")
    gb = 0.0
    for key, tiles in needed_tiles(st, recs).items():
        todo = [t for t in tiles if not st[key].have(t)]
        gb += len(todo) * TILE_GB[key]
        print(f"{key}: {len(tiles)} tiles needed, {len(todo)} to download (~{len(todo) * TILE_GB[key]:.1f} GB)")
    print(f"To download: ~{gb:.1f} GB "
          f"(~{gb * 8000 / 25 / 3600:.1f} h at 25 Mbps, ~{gb * 8000 / 100 / 3600:.1f} h at 100 Mbps)")


def _alive(pid: int) -> bool:
    """Whether a process with this id is running (on this machine)."""
    if sys.platform == "win32":
        import ctypes
        h = ctypes.windll.kernel32.OpenProcess(0x1000, False, pid)     # PROCESS_QUERY_LIMITED_INFORMATION
        if not h:
            return False
        code = ctypes.c_ulong()
        ctypes.windll.kernel32.GetExitCodeProcess(h, ctypes.byref(code))
        ctypes.windll.kernel32.CloseHandle(h)
        return code.value == 259                                        # STILL_ACTIVE
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


class RunLock:
    """One run at a time per data directory: two runs would write the same state,
    tiles and profiles. A lock left by a run that died (its process is gone) is taken
    over."""

    def __init__(self, data: Path):
        self.path = Path(data) / "wgprofile.lock"

    def __enter__(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        for _ in range(2):
            try:
                fd = os.open(self.path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            except FileExistsError:
                try:
                    held = json.loads(self.path.read_text())
                except (OSError, ValueError):
                    held = {}
                pid = held.get("pid")
                if isinstance(pid, int) and held.get("host") == _host() and _alive(pid):
                    sys.exit(f"another wgprofile run (pid {pid}, since {held.get('since', '?')}) is using "
                             f"{self.path.parent}; wait for it, or stop it first")
                if isinstance(pid, int) and held.get("host") not in (None, _host()):
                    sys.exit(f"{self.path} is held by a run on {held['host']} (pid {pid}); if that run is "
                             f"gone, delete the file")
                self.path.unlink(missing_ok=True)       # left by a run that died
                continue
            with os.fdopen(fd, "w") as f:
                json.dump({"pid": os.getpid(), "host": _host(), "since": time.strftime("%Y-%m-%d %H:%M")}, f)
            return self
        sys.exit(f"could not take {self.path}")

    def __exit__(self, *exc):
        self.path.unlink(missing_ok=True)


def _host() -> str:
    import socket
    return socket.gethostname()


# Waits between download rounds when tiles keep failing: a network outage of up to
# about 48 minutes costs only that time, not the night's work for those TDs.
TILE_WAITS_S = (60, 120, 300, 600, 900, 900)


def fetch_with_patience(store, missing: list, workers: int) -> list:
    """Download ``missing`` tiles; while some fail, wait and try again (TILE_WAITS_S).
    Returns the tiles still missing. A tile that doesn't exist (404) is not retried."""
    from .net import NotFound
    for wait in (0,) + TILE_WAITS_S:
        if not missing:
            break
        if wait:
            log(f"  {len(missing)} tiles failed (network down?); trying again in {wait // 60} min")
            time.sleep(wait)
        errors = store.fetch_many(missing, workers=workers)
        missing = [n for n, e in errors.items() if not e.startswith(NotFound.__name__)]
        gone = [n for n, e in errors.items() if e.startswith(NotFound.__name__)]
        if gone:
            log(f"  {len(gone)} tiles are not on the server: {', '.join(gone[:3])}{' ...' if len(gone) > 3 else ''}")
    return missing


def cmd_run(a):
    with RunLock(a.data):
        _run(a)


def _run(a):
    from .dem import stores
    from .fetch import fetch_layers
    keep_awake()
    from .net import throttle
    throttle.set_mbps(a.max_mbps)
    t0 = time.time()
    if a.workers is None:
        a.workers = default_workers()
        ram = total_ram_gb()
        log(f"workers: {a.workers} ({os.cpu_count()} cores, {ram:.0f} GB of memory; --workers to change)"
            if ram else f"workers: {a.workers} (--workers to change)")
    log(f"data: {a.data}   out: {a.out}")
    log("1/4 layers")
    fetch_layers(a.data, refresh=a.refresh, log=log)
    log("2/4 river lines")
    recs = stage_lines(a.data, a.out, a.bbox, a.dem, a.continent)
    log(f"  {sum(r['status'] == 'ok' for r in recs)} of {len(recs)} TDs usable (DEM: {a.dem})")
    log("3/4 DEM tiles")
    st = stores(a.data, log=log)
    missing_all = []
    for key, tiles in needed_tiles(st, recs).items():
        store = st[key]
        missing = [t for t in tiles if not store.have(t)]
        log(f"  {key}: {len(tiles)} needed, {len(missing)} to download")
        missing_all += fetch_with_patience(store, missing, a.dl_workers)
    missing = missing_all
    if missing:
        log(f"  {len(missing)} tiles still missing; their TDs will error and retry next run")
    log("4/4 profiles (+ OSM names)")
    ok, err = stage_calc(a.data, a.out, recs, a.workers, force=a.force)
    if not a.no_names:
        stage_names(a.data, a.out, recs)
    n = write_manifest(a.data, a.out)
    from .lakes import write_lakes
    write_lakes(a.out, min(a.workers, 4), log=log)
    from .ogimage import write_previews
    write_previews(a.out, a.data, site=a.site, images=a.public_url, workers=a.workers, log=log)
    log(f"done in {(time.time() - t0) / 60:.1f} min: {ok} computed, {err} errors; "
        f"manifest lists {n} profiles")
    if err or missing:
        log("Some items failed. Just run the same command again to retry them.")
        sys.exit(2)


def cmd_status(a):
    from collections import Counter
    sts = [json.loads(p.read_text()) for p in (a.out / ".state").glob("*.json")]
    c = Counter(s["status"] for s in sts)
    print(f"profiles in {a.out}: {dict(c)}  by DEM: {dict(Counter(s.get('dem') for s in sts if s['status'] == 'ok'))}")
    ok = [s for s in sts if s["status"] == "ok"]
    print(f"  wider window pending: {sum(s.get('wide') == 'pending' for s in ok)}   "
          f"large-lake pass: {dict(Counter(s.get('big') for s in ok if s.get('wide') == 'done'))}")
    for d in ("dem", "dem3dep"):
        tiles = list((a.data / d).glob("*.tif"))
        parts = list((a.data / d).glob("*.part"))
        print(f"{d}: {len(tiles)} tiles ({sum(t.stat().st_size for t in tiles) / 1e9:.1f} GB), {len(parts)} partial")
    errs = [s for s in sts if s["status"] == "error"]
    for title, group in (("permanent (not retried until the inputs change)", [s for s in errs if s.get("permanent")]),
                         ("retried next run", [s for s in errs if not s.get("permanent")])):
        if not group:
            continue
        print(f"errors, {title}: {len(group)}")
        kinds = Counter(s.get("reason", "").split(":")[0] for s in group)
        for kind, n in kinds.most_common():
            ex = next(s for s in group if s.get("reason", "").split(":")[0] == kind)
            print(f"  {n:5} {kind}  e.g. {ex['id']}: {ex.get('reason', '')[len(kind) + 2:][:90]}")


# The page reads these to find everything else, so they go up last: a manifest that
# names a new version of a profile before that profile is uploaded makes browsers cache
# the old file under the new version.
INDEX_FILES = ("manifest.json", "rivers.json", "lakes.json", "og.json")


def _published_count(remote: str) -> int | None:
    """How many profiles the published manifest lists (None if there is none yet)."""
    r = subprocess.run(["rclone", "cat", remote.rstrip("/") + "/manifest.json", "--s3-no-check-bucket"],
                       capture_output=True, text=True)
    try:
        return len(json.loads(r.stdout)["profiles"]) if r.returncode == 0 else None
    except (ValueError, KeyError, TypeError):
        return None


def cmd_push(a):
    if not shutil.which("rclone"):
        sys.exit("rclone not found: install it from https://rclone.org/downloads/")
    # Guard against wiping the bucket: the last step deletes what out/ doesn't have, so a
    # fresh or partial out/ (a new machine, a mistyped --out) must not be pushed blindly.
    man = a.out / "manifest.json"
    if not man.exists():
        sys.exit(f"{man} not found: nothing to publish (is --out right?)")
    local = len(json.loads(man.read_text())["profiles"])
    og = a.out / "og.json"
    if og.exists():   # the share pages carry these addresses: say which, before they go out
        o = json.loads(og.read_text())
        log(f"link previews: share pages open {o.get('site')} (images at {o.get('images')}); "
            "to change, run again with --site and --public-url")
    published = _published_count(a.remote)
    if published and local < 0.9 * published and not a.allow_shrink:
        sys.exit(f"{a.out} lists {local:,} profiles but {a.remote} has {published:,}: pushing would delete the "
                 f"difference. Check --out, or add --allow-shrink if that is intended.")
    # --s3-no-check-bucket: a token limited to one bucket may not create buckets (403 otherwise)
    common = ["--checksum", "--retries", "10", "--low-level-retries", "20", "--transfers", "8", "--progress",
              "--s3-no-check-bucket"]
    if a.dry_run:
        common.append("--dry-run")
    # 1. the data (profiles, terrain, previews), without the index files; nothing is deleted yet
    keep_local = ["--exclude", ".state/**", "--exclude", "debug/**",     # never published
                  "--exclude", "*.tmp", "--exclude", "*.part"]
    data = ["rclone", "copy", str(a.out), a.remote] + keep_local + \
           [x for f in INDEX_FILES for x in ("--exclude", "/" + f)] + common
    # 2. the index files
    index = ["rclone", "copy", str(a.out), a.remote] + [x for f in INDEX_FILES for x in ("--include", "/" + f)] + common
    # 3. then remove what out/ no longer has (the index no longer points to it)
    #    at most --max-delete files: rclone stops with an error past that
    prune = ["rclone", "sync", str(a.out), a.remote, "--max-delete", str(a.max_delete)] + keep_local + common
    for cmd in (data, index, prune):
        print(" ".join(cmd), flush=True)
        rc = subprocess.call(cmd)
        if rc:
            sys.exit(rc)


def main(argv=None):
    ap = argparse.ArgumentParser(prog="wgprofile", description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data", type=Path, default=HERE / "data", help="cache dir (DEM tiles, state)")
    ap.add_argument("--out", type=Path, default=HERE / "out", help="output dir to publish")
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name in ("plan", "run"):
        s = sub.add_parser(name)
        s.add_argument("--bbox", type=parse_bbox, help="W,S,E,N in degrees; default: whole world")
        s.add_argument("--continent", type=lambda v: set(v.split(",")),
                       help="only these CONTINENT codes, comma-separated: AF,AS,AU-WPAC,EU,NA,SA")
        s.add_argument("--dem", choices=["auto", "cop30", "3dep"], default="auto",
                       help="auto = USGS 3DEP 10 m where it covers the TD, else Copernicus 30 m")
        if name == "run":
            s.add_argument("--workers", type=int, default=None,
                           help=f"worker processes (default: spare cores, at most one per {GB_PER_WORKER} GB of memory)")
            s.add_argument("--dl-workers", type=int, default=3)
            s.add_argument("--max-mbps", type=float, default=0,
                           help="cap total download speed in megabits/s (0: no cap)")
            s.add_argument("--refresh", action="store_true", help="re-download the published layers")
            s.add_argument("--force", action="store_true", help="recompute every profile")
            s.add_argument("--no-names", action="store_true", help="skip OpenStreetMap name lookups")
            s.add_argument("--site", help="the map's address, for link previews (remembered in out/og.json)")
            s.add_argument("--public-url", help="where out/ is published, e.g. https://.../profiles/v1/ (remembered)")
    sub.add_parser("status")
    s = sub.add_parser("push")
    s.add_argument("remote")
    s.add_argument("--dry-run", action="store_true")
    s.add_argument("--max-delete", type=int, default=100, help="most files a push may delete (default 100)")
    s.add_argument("--allow-shrink", action="store_true",
                   help="push even though out/ lists far fewer profiles than the published manifest")
    a = ap.parse_args(argv)
    {"plan": cmd_plan, "run": cmd_run, "status": cmd_status, "push": cmd_push}[a.cmd](a)


if __name__ == "__main__":
    main()
