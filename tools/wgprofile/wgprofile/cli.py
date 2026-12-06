"""wgprofile: whole-river profiles for the public map (watergaps.com).

    wgprofile rivers [--continent ..] [--ids ..]   every river with a TD, source to mouth,
                                                   into out_rivers/ (see rivers.py);
                                                   safe to interrupt and rerun
              [--lakes]                            also the lake pass (lakewin.py): the flood
                                                   test around each TD's pour point, and the
                                                   pour points it discovers, into out_lakes/
    wgprofile push   REMOTE                        rclone sync out_rivers/ to e.g. r2:bucket/rivers/v1
    wgprofile --out out_lakes push REMOTE          the lakes, e.g. to r2:test-bucket/lakes/v1

Each run picks up where the last one stopped: up-to-date rivers (and lakes) are never redone.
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
from dataclasses import asdict
from pathlib import Path

from .net import write_atomic

HERE = Path(__file__).resolve().parent.parent
# The data folder (DEM tiles, layers, run state): --data, else this environment variable,
# else tools/wgprofile/data. The full tile store is large (hundreds of GB) and usually on an
# external drive: set the variable in the shell profile so no run reads the world remotely
# by mistake.
DATA_ENV = "WGPROFILE_DATA"


GB_PER_WORKER = 2        # a worker's peak is ~0.4 GB (a long river, read in 25 km pieces): room to spare
GB_PER_LAKE_WORKER = 3   # the lake pass: the wide window's grid and the large-lake pass's
MAX_WORKERS = 6          # remote terrain reads are network-bound: more workers only add memory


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

def default_workers(gb: float = GB_PER_WORKER) -> int:
    """One worker per spare core, but no more than memory allows (``gb`` each, leaving
    some for the system) and at most MAX_WORKERS."""
    cores = min(MAX_WORKERS, max(1, (os.cpu_count() or 2) - 1))
    ram = total_ram_gb()
    return max(1, min(cores, int((ram - 2) // gb))) if ram else min(cores, 4)


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def default_data() -> Path:
    v = os.environ.get(DATA_ENV)
    return Path(v).expanduser() if v else HERE / "data"


def check_data(a) -> None:
    """Stop before anything runs if the data folder chosen isn't there (an external drive not
    mounted), and say which folder this run uses and why."""
    src = "--data" if a.data_given else (f"${DATA_ENV}" if os.environ.get(DATA_ENV) else "the default")
    if (a.data_given or os.environ.get(DATA_ENV)) and not a.data.is_dir():
        sys.exit(f"wgprofile: the data folder {a.data} (from {src}) doesn't exist: is its drive mounted?")
    log(f"data: {a.data} (from {src})")


def tile_report(store, boxes, what: str) -> dict:
    """How many of the Copernicus tiles these areas (lon0, lat0, lon1, lat1) need are on disk,
    and how many will be read over the network; logged, with a warning when most aren't on
    disk (the wrong data folder?)."""
    try:
        exist = store.existing()
    except Exception as e:                                    # offline and no tile list yet
        log(f"terrain: tile list unavailable ({type(e).__name__}), no tile count")
        return {}
    need = {n for b in boxes for n in store.tiles_for_bounds(*b)} & exist
    local = sum(1 for n in need if store.have(n))
    r = {"need": len(need), "local": local, "remote": len(need) - local}
    if need:
        log(f"terrain for {what}: {local:,} of {len(need):,} Copernicus tiles on disk in {store.dir}, "
            f"{len(need) - local:,} read from AWS")
        if len(need) >= 20 and local < len(need) / 2:
            log(f"WARNING: most tiles aren't on disk: is --data (or ${DATA_ENV}) the folder with the full tile store? "
                f"Remote reads are slower and depend on the network.")
    return r

def keep_awake():
    """Stop the computer sleeping while we run (sleep kills downloads)."""
    if sys.platform == "darwin" and shutil.which("caffeinate"):
        subprocess.Popen(["caffeinate", "-i", "-w", str(os.getpid())])
    elif sys.platform == "win32":
        import ctypes
        ES_CONTINUOUS, ES_SYSTEM_REQUIRED = 0x80000000, 0x00000001
        ctypes.windll.kernel32.SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)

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

def _host() -> str:
    import socket
    return socket.gethostname()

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

def _pool_results(fn, jobs, workers: int):
    """Run fn(*args) for each (args, ident) in jobs in worker processes; yield each result
    as it completes. A worker that dies (out of memory, a crash in native code) breaks the
    whole pool; then the jobs that were in flight are rerun one at a time, each in a pool
    of its own, so only the one that kills its worker is reported, as an error result
    (ident + status "error"), and the rest go on in a fresh full pool. Never raises
    BrokenProcessPool. A run that is stopped (Ctrl-C, kill) stops its workers too: left
    alone they would go on as orphans, holding memory and the network."""
    from concurrent.futures.process import BrokenProcessPool
    died = "worker process died (out of memory, or a crash in native code)"
    pending = list(jobs)
    while pending:
        done = set()
        try:
            with ProcessPoolExecutor(max_workers=workers, mp_context=MP_CONTEXT, initializer=_worker_init) as ex:
                futs = {ex.submit(fn, *args): i for i, (args, _) in enumerate(pending)}
                try:
                    for f in as_completed(futs):
                        res = f.result()
                        done.add(futs[f])
                        yield res
                except (KeyboardInterrupt, SystemExit, GeneratorExit):
                    _stop_workers(ex)
                    raise
            return
        except BrokenProcessPool:
            rest = [j for i, j in enumerate(pending) if i not in done]
            # Jobs run in submission order, so the one that died is among the first few left.
            suspects, pending = rest[:2 * workers], rest[2 * workers:]
            log(f"  a worker process died; rerunning the {len(suspects)} rivers that were in flight one at a time")
            for args, ident in suspects:
                try:
                    with ProcessPoolExecutor(max_workers=1, mp_context=MP_CONTEXT, initializer=_worker_init) as one:
                        yield one.submit(fn, *args).result()
                except BrokenProcessPool:
                    yield {**ident, "status": "error", "reason": died}

MP_CONTEXT = None        # the pool's start method: None = the platform's (fork on Linux, spawn on macOS)


def _worker_init():
    """In each worker: the default SIGTERM. A worker forked from a run (Linux) inherits the
    run's _on_sigterm, which turns SIGTERM into SystemExit; the pool catches that as the job's
    error and the worker carries on, so _stop_workers couldn't stop it (orphans)."""
    import signal
    signal.signal(signal.SIGTERM, signal.SIG_DFL)


def _stop_workers(ex):
    """Stop a pool's worker processes now (shutdown() would wait for their jobs): SIGTERM,
    then SIGKILL for any still there a second later."""
    procs = list((getattr(ex, "_processes", None) or {}).values())
    for proc in procs:
        try:
            proc.terminate()
        except Exception:
            pass
    for proc in procs:
        try:
            proc.join(1)
            if proc.is_alive():
                proc.kill()
                proc.join(1)
        except Exception:
            pass
    ex.shutdown(wait=False, cancel_futures=True)


def _on_sigterm(*_):
    """kill (SIGTERM) ends a run the way Ctrl-C does: workers stopped, lock released."""
    raise SystemExit(143)


def _river_one(rec_path: str, data: str, out: str) -> dict:
    """Worker process: one whole river (rivers.py). Never raises."""
    # Remote tiles: read windows over HTTP; a dropped or stalled connection times out and
    # is retried (without timeouts a network failure hung the worker for good). A small
    # block cache per worker: six workers with 512 MB each used ~3 GB.
    _gdal_env()
    from .dem import USGS3DEPStore, stores
    from .rivers import compute, list_row
    rec = json.loads(Path(rec_path).read_text())
    t0 = time.time()
    try:
        store = stores(Path(data), log=lambda *a: None)["cop30"]
        s3 = USGS3DEPStore(Path(data), log=lambda *a: None)       # used where it covers a river (rivers.choose_store)
        for attempt, wait in enumerate(NET_WAITS_S + (None,)):
            try:
                prof = compute(rec, store, s3)
                break
            except Exception as e:                        # a dropped connection: wait, then again
                if wait is None or not _network_error(e):
                    raise
                time.sleep(wait)
        prof["inputs_hash"] = rec["hash"]
        text = json.dumps(prof, separators=(",", ":"), allow_nan=False)   # NaN is not JSON: browsers reject the file
        write_atomic(Path(out) / "rivers" / f"{rec['slug']}.json", text)
        return {"id": rec["id"], "slug": rec["slug"], "status": "ok", "row": list_row(prof),
                "sha": _sha(text.encode()), "secs": round(time.time() - t0, 1)}
    except Exception as e:
        return {"id": rec["id"], "slug": rec["slug"], "status": "error", "reason": f"{type(e).__name__}: {e}",
                "trace": traceback.format_exc()[-1500:]}


NET_WAITS_S = (15, 60)   # a river whose terrain read fails on the network is tried again after these


def _gdal_env():
    for k, v in (("GDAL_DISABLE_READDIR_ON_OPEN", "EMPTY_DIR"), ("CPL_VSIL_CURL_ALLOWED_EXTENSIONS", ".tif"),
                 ("GDAL_HTTP_TIMEOUT", "60"), ("GDAL_HTTP_CONNECTTIMEOUT", "20"),
                 ("GDAL_HTTP_MAX_RETRY", "6"), ("GDAL_HTTP_RETRY_DELAY", "5"), ("GDAL_CACHEMAX", "128")):
        os.environ.setdefault(k, v)


def _lake_one(win_path: str, data: str, out: str) -> dict:
    """Worker process: one TD's lake profile, all three passes (lakewin.run). Never raises."""
    _gdal_env()
    from .dem import TileStore, USGS3DEPStore
    from .lakewin import NoDemData, run
    win = json.loads(Path(win_path).read_text())
    t0 = time.time()
    try:
        quiet = lambda *a: None
        st = {"cop30": TileStore(Path(data), log=quiet), "3dep": USGS3DEPStore(Path(data), log=quiet)}
        for attempt, wait in enumerate(NET_WAITS_S + (None,)):
            try:
                prof, png, big = run(win, st, Path(data))
                break
            except Exception as e:                        # a dropped connection: wait, then again
                if wait is None or not _network_error(e):
                    raise
                time.sleep(wait)
        prof["inputs_hash"] = win["hash"]
        o = Path(out)
        write_atomic(o / "terrain" / f"{win['slug']}.png", png)
        if big:
            write_atomic(o / "terrain" / f"{win['slug']}_big.png", big)
        else:
            (o / "terrain" / f"{win['slug']}_big.png").unlink(missing_ok=True)
        text = json.dumps(prof, separators=(",", ":"), allow_nan=False)
        write_atomic(o / "profiles" / f"{win['slug']}.json", text)     # last: its presence means the rest is there
        sp = prof["spill"]
        return {"id": win["id"], "slug": win["slug"], "status": "ok", "sha": _sha(text.encode()),
                "secs": round(time.time() - t0, 1), "wide": sp["win_m"] > 30000 or bool(sp.get("needs_wide")),
                "big": bool(big), "dem": prof["dem_key"]}
    except NoDemData as e:
        return {"id": win["id"], "slug": win["slug"], "status": "error", "permanent": True, "reason": f"NoDemData: {e}"}
    except Exception as e:
        return {"id": win["id"], "slug": win["slug"], "status": "error", "reason": f"{type(e).__name__}: {e}",
                "trace": traceback.format_exc()[-1500:]}


def _network_error(e: Exception) -> bool:
    """A remote read that failed on the network (DNS, a dropped or empty reply, a timeout)."""
    s = f"{type(e).__name__}: {e}"
    return "RasterioIOError" in s and any(k in s for k in ("CURL", "Read failed", "vsicurl", "HTTP", "timed out"))


def _sha(b: bytes) -> str:
    import hashlib
    return hashlib.sha1(b).hexdigest()[:12]


INDEX = ".index.json"    # local only (not published): {id: {h: inputs hash, sha: profile's, row}}


def _load_index(out: Path, known: dict) -> dict:
    """What `out` holds: every river with a profile on disk, by id. Kept in out/.index.json
    (so a run needn't read every profile); rebuilt from the profiles when that is missing,
    e.g. after an older run."""
    from .rivers import list_row
    p = out / INDEX
    if p.exists():
        try:
            idx = json.loads(p.read_text())
            return {i: e for i, e in idx.items() if (out / "rivers" / f"{e['slug']}.json").exists()}
        except (ValueError, KeyError):
            pass
    idx = {}
    slugs = {rec["slug"] for rec in known.values()}
    for f in (out / "rivers").glob("*.json") if (out / "rivers").exists() else []:
        if f.stem not in slugs:
            f.unlink()                                       # a river no longer in the dataset
    for i, rec in known.items():
        f = out / "rivers" / f"{rec['slug']}.json"
        if not f.exists():
            continue
        try:
            raw = f.read_bytes(); prof = json.loads(raw)
        except ValueError:
            continue
        idx[i] = {"slug": rec["slug"], "h": prof.get("inputs_hash"), "sha": _sha(raw), "row": list_row(prof)}
    if idx:
        log(f"rivers: rebuilt the index from {len(idx):,} profiles on disk")
    return idx


def _write_index(out: Path, idx: dict) -> None:
    """The index files the page reads: rivers.json (the list) and manifest.json (a few bytes:
    the data version, which the page puts on every profile's URL so a changed profile is
    never served from a cache, and the count)."""
    rows = [idx[i]["row"] for i in sorted(idx)]
    version = _sha("".join(f"{i}:{idx[i]['sha']};" for i in sorted(idx)).encode())
    write_atomic(out / "rivers.json", json.dumps({"format": 2, "kind": "rivers", "rivers": rows}, separators=(",", ":")))
    write_atomic(out / "manifest.json", json.dumps({"format": 2, "kind": "rivers", "version": version, "count": len(rows)},
                                                   separators=(",", ":")))
    write_atomic(out / INDEX, json.dumps(idx, separators=(",", ":")))


def cmd_rivers(a):
    """Whole rivers for the public view (rivers.py): every river of the TD watersheds that
    crosses at least one TD, source to mouth, into out_rivers/ (rivers/<slug>.json, rivers.json, manifest.json).
    The index lists every river with a profile, whatever this run selected: a run of a
    few rivers, or a failed recompute, leaves the others listed as they were."""
    import hashlib
    from . import refine as RF, rivers as RV
    from .fetch import fetch_layers
    out = a.out
    keep_awake()
    with RunLock(a.data):
        lay = fetch_layers(a.data, refresh=a.refresh_layers, log=log)
        allrecs = RV.load_rivers({"endo": lay["endo"], "exo": lay["exo"], "reach": lay["reach"]})
        # only rivers with a TD: the list is for stepping from TD to TD (a profile of a river
        # without one, from an earlier run, is removed below like a river gone from the dataset)
        allrecs = [r for r in allrecs if r["tds"]]
        params = json.dumps([RV.FORMAT, RV.CODE_REV, RV.STATION_M, RV.MAX_STATIONS, RV.CHANNEL_M, RV.REMOTE_RES_DEG,
                             RV.TRACE, asdict(RV.ROUTE), RV.PIECE_M, RV.OVERLAP_M, RV.TRACE_PAD_M, RV.MAX_LINE_SRC,
                             RV.BREACH, RF.MAX_PLUG_M, RF.PLUG_ABOVE_M, RF.MAX_BREACHES, RF.BREACH_HALF_WIDTH_M, RF.SILL_M])
        for r in allrecs:
            r["hash"] = hashlib.sha1((json.dumps([r["coords"], r["meta"], r["tds"]], sort_keys=True) + params).encode()).hexdigest()[:16]
        known = {r["id"]: r for r in allrecs}
        idx = _load_index(out, known)
        gone = [i for i in idx if i not in known]           # no longer in the dataset, or no TD
        for i in gone:
            (out / "rivers" / f"{idx.pop(i)['slug']}.json").unlink(missing_ok=True)
        if gone:
            _write_index(out, idx)                           # the list no longer offers them
        recs = allrecs
        if a.continent:
            recs = [r for r in recs if r["meta"].get("CONTINENT") in a.continent]
        if a.ids:
            recs = [r for r in recs if r["id"] in set(a.ids)]
        recdir = a.data / "river_lines"
        recdir.mkdir(parents=True, exist_ok=True)
        todo = [r for r in recs if a.force or idx.get(r["id"], {}).get("h") != r["hash"]]
        for r in todo:
            (recdir / f"{r['slug']}.json").write_text(json.dumps(r))
        if todo:
            from .dem import TileStore
            pad = 0.01                                         # the bed's search, with a margin, in degrees
            tile_report(TileStore(a.data, log=log), [(min(c[0] for c in r["coords"]) - pad, min(c[1] for c in r["coords"]) - pad,
                                                      max(c[0] for c in r["coords"]) + pad, max(c[1] for c in r["coords"]) + pad)
                                                     for r in todo], f"{len(todo):,} rivers")
        workers = a.workers or default_workers()
        log(f"rivers: {len(recs):,} selected, {len(todo):,} to compute ({len(recs) - len(todo):,} up to date), "
            f"{workers} workers" + (f"; {len(gone)} no longer published (gone from the dataset, or no TD), removed" if gone else ""))
        jobs = [((str(recdir / f"{r['slug']}.json"), str(a.data), str(out)), {"id": r["id"], "slug": r["slug"]}) for r in todo]
        err, t0, km = 0, time.time(), 0.0
        for k, res in enumerate(_pool_results(_river_one, jobs, workers), 1):
            if res["status"] != "ok":
                err += 1                                     # a river listed before keeps its last profile
                log(f"  [{k}/{len(todo)}] ERROR {res['id']}: {res.get('reason', '')[:150]}")
                with open(a.data / "failures.jsonl", "a") as fh:
                    fh.write(json.dumps({**res, "rivers": True, "t": time.time()}) + "\n")
                continue
            idx[res["id"]] = {"slug": res["slug"], "h": known[res["id"]]["hash"], "sha": res["sha"], "row": res["row"]}
            km += res["row"]["len_km"]
            if k % 25 == 0 or k == len(todo) or res["secs"] > 60:
                log(f"  [{k}/{len(todo)}] {res['id']} {res['row']['len_km']:,.0f} km ({res['secs']}s); "
                    f"{km:,.0f} km done, {km / max(1, time.time() - t0):.0f} km/s")
            if k % 500 == 0:
                _write_index(out, idx)                       # progress survives an interrupted run
        tdblocks = _annotate(out, idx, lay)
        _swath(out, idx, a.data)
        _write_index(out, idx)
        log(f"rivers: done in {(time.time() - t0) / 60:.1f} min: {len(todo) - err} computed, {err} errors; "
            f"rivers.json lists {len(idx):,}")
        if a.lakes:
            err += _lakes_stage(a, [r["id"] for r in recs if r["id"] in idx], idx, tdblocks)
        if err:
            sys.exit(2)


def _swath(out: Path, idx: dict, data: Path) -> None:
    """Our swath average line (swath.py) on every profile the dataset gives no relative
    elevation for. Needs only the river's line, not its bed, and is redone only where the line
    or the method changed, so it runs over all of them each time (after _annotate, which says
    which profiles have the dataset's numbers)."""
    from . import swath
    from .biglake import LowRes
    from .dem import TileStore
    low = LowRes(TileStore(data, log=lambda *a: None), data, log=log)
    changed, ours, t0 = 0, 0, time.time()
    for k, (i, e) in enumerate(sorted(idx.items()), 1):
        f = out / "rivers" / f"{e['slug']}.json"
        if not f.exists():
            continue
        prof = json.loads(f.read_text())
        if swath.add(prof, low):
            text = json.dumps(prof, separators=(",", ":"), allow_nan=False)
            write_atomic(f, text)
            e["sha"] = _sha(text.encode())
            changed += 1
        ours += "swath" in prof
        if k % 500 == 0:
            log(f"  swath: {k:,}/{len(idx):,} profiles, {changed:,} updated ({time.time() - t0:.0f}s)")
    log(f"rivers: our swath average line: on {ours:,} profiles (the dataset has none for them), "
        f"{changed:,} updated in {(time.time() - t0) / 60:.1f} min")


def cmd_swath(a):
    """Only the swath pass (swath.py), over the profiles already in out/: nothing is recomputed."""
    out = a.out
    if not (out / INDEX).exists():                           # rebuilding it needs the dataset's river list, and
        sys.exit(f"no {INDEX} in {out}: run `wgprofile rivers` first")   # would remove profiles not on it
    with RunLock(a.data):
        idx = _load_index(out, {})
        if not idx:
            sys.exit(f"no profiles in {out}")
        _swath(out, idx, a.data)
        _write_index(out, idx)


LAKE_INDEX = ".index.json"   # out_lakes/: {TD id: {f: file stem, h: inputs hash, sha: profile's}}


def _write_lake_index(lout: Path, lidx: dict) -> None:
    """manifest.json (what the lab view reads: {TD id: {f, h}}, h the profile's checksum, on
    its URL and its terrain's so a changed one is never served from a cache) and the index."""
    write_atomic(lout / "manifest.json", json.dumps(
        {"format": 1, "kind": "lakes", "generated": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
         "count": len(lidx), "profiles": {i: {"f": e["f"], "h": e["sha"][:8]} for i, e in sorted(lidx.items())}},
        separators=(",", ":")))
    write_atomic(lout / LAKE_INDEX, json.dumps(lidx, separators=(",", ":")))


def _lakes_stage(a, river_ids: list, idx: dict, tdblocks: dict) -> int:
    """The lake pass (lakewin.py) for every TD on the selected rivers, into --lakes-out.
    Resumable like the rivers: a TD whose window and settings are unchanged is skipped. A TD
    gone from the dataset loses its files. Returns the number of errors."""
    from . import lakes as LK
    from . import lakewin as LW
    lout = a.lakes_out
    (lout / "profiles").mkdir(parents=True, exist_ok=True)
    (lout / "terrain").mkdir(parents=True, exist_ok=True)
    try:
        lidx = json.loads((lout / LAKE_INDEX).read_text())
    except (OSError, ValueError):
        lidx = {}
    lidx = {i: e for i, e in lidx.items() if (lout / "profiles" / f"{e['f']}.json").exists()}
    alive = {r["id"] for b in tdblocks.values() for r in (b or {}).get("reaches", [])}
    for i in [i for i in lidx if i not in alive]:              # no longer in the dataset
        f = lidx.pop(i)["f"]
        for p in (lout / "profiles" / f"{f}.json", lout / "terrain" / f"{f}.png", lout / "terrain" / f"{f}_big.png"):
            p.unlink(missing_ok=True)
    wins = []
    for rid in river_ids:
        f = a.out / "rivers" / f"{idx[rid]['slug']}.json"
        if f.exists():
            wins += LW.windows(json.loads(f.read_text()))
    wins = list({w["id"]: w for w in wins}.values())
    todo = [w for w in wins if a.force or lidx.get(w["id"], {}).get("h") != w["hash"]]
    windir = a.data / "lake_windows"
    windir.mkdir(parents=True, exist_ok=True)
    for w in todo:
        (windir / f"{w['slug']}.json").write_text(json.dumps(w))
    if todo:
        from .dem import TileStore
        tile_report(TileStore(a.data, log=log), [LW._box(w["lon"], w["lat"], LW.SP.wide_win_m + 2000) for w in todo],
                    f"{len(todo):,} TDs' flood tests (with the wider pass's search)")
        try:                                                   # the 3DEP tile list, once (cached), before the workers need it
            from .dem import USGS3DEPStore
            USGS3DEPStore(a.data, log=log).existing()
        except Exception as e:
            log(f"lakes: no USGS 3DEP tile list ({type(e).__name__}: {e}); Copernicus everywhere this run")
    workers = a.workers or default_workers(GB_PER_LAKE_WORKER)
    log(f"lakes: {len(wins):,} TDs, {len(todo):,} to compute ({len(wins) - len(todo):,} up to date), {workers} workers; "
        f"about 15-60 s per TD on one worker (more where a lake needs the wider or the large-lake pass)")
    jobs = [((str(windir / f"{w['slug']}.json"), str(a.data), str(lout)), {"id": w["id"], "slug": w["slug"]}) for w in todo]
    err, t0 = 0, time.time()
    for k, res in enumerate(_pool_results(_lake_one, jobs, workers), 1):
        if res["status"] != "ok":
            err += 0 if res.get("permanent") else 1
            log(f"  [{k}/{len(todo)}] ERROR {res['id']}: {res.get('reason', '')[:150]}")
            with open(a.data / "failures.jsonl", "a") as fh:
                fh.write(json.dumps({**res, "lakes": True, "t": time.time()}) + "\n")
            continue
        lidx[res["id"]] = {"f": res["slug"], "h": next(w["hash"] for w in todo if w["id"] == res["id"]), "sha": res["sha"]}
        if k % 25 == 0 or k == len(todo) or res["secs"] > 120:
            el = time.time() - t0
            log(f"  [{k}/{len(todo)}] {res['id']} ({res['secs']}s, {res['dem']}{', wide' if res['wide'] else ''}"
                f"{', large lake' if res['big'] else ''}); about {el / k * (len(todo) - k) / 60:.0f} min left")
        if k % 200 == 0:
            _write_lake_index(lout, lidx)
    _write_lake_index(lout, lidx)
    LK.write_lakes(lout, workers=max(1, min(4, workers)), log=log)
    log(f"lakes: done in {(time.time() - t0) / 60:.1f} min: {len(todo) - err} computed, {err} errors; "
        f"the manifest lists {len(lidx):,}")
    return err


def _annotate(out: Path, idx: dict, lay: dict) -> None:
    """The TDs on each river (tds.py), added to every profile: they need no terrain, so this
    runs over all of them each time and rewrites only those that changed. Each river's row in
    the list is refreshed from its profile on the way (a new list field needs no recompute)."""
    from . import tds
    from .rivers import list_row
    info = tds.load(lay["reach"], lay["pp"], lay.get("segments"))
    changed, blocks = 0, {}
    for i, e in idx.items():
        f = out / "rivers" / f"{e['slug']}.json"
        if not f.exists():
            continue
        prof = json.loads(f.read_text())
        e["row"] = list_row(prof)                            # the list's row, as this code writes it
        if tds.annotate(prof, info.get(i)):
            text = json.dumps(prof, separators=(",", ":"), allow_nan=False)   # NaN is not JSON: browsers reject the file
            write_atomic(f, text)
            e["sha"] = _sha(text.encode())
            changed += 1
        blocks[i] = prof.get("td")
    _write_td_rivers(out, blocks)
    log(f"rivers: TDs and relative elevation: {changed:,} profiles updated, "
        f"{sum(1 for i in idx if i in info and 'seg' in info[i]):,} with relative elevation")
    return blocks


def _write_td_rivers(out: Path, blocks: dict) -> None:
    """td_rivers.json: the river each TD is on ({TD id: river id}), for the page's lab view
    (its lake sorts: lakes.json is by TD). The TD ID's first parts are not always the river's."""
    td = {r["id"]: i for i in sorted(blocks) for r in ((blocks[i] or {}).get("reaches") or [])}
    write_atomic(out / "td_rivers.json", json.dumps({"format": 1, "kind": "td_rivers", "td": td}, separators=(",", ":")))


def _published_count(remote: str) -> int | None:
    """How many rivers the published manifest lists (None if there is none yet)."""
    import gzip
    r = subprocess.run(["rclone", "cat", remote.rstrip("/") + "/manifest.json", "--s3-no-check-bucket"],
                       capture_output=True)
    try:
        if r.returncode != 0:
            return None
        raw = r.stdout if isinstance(r.stdout, bytes) else str(r.stdout).encode()
        m = json.loads(gzip.decompress(raw) if raw[:2] == b"\x1f\x8b" else raw)   # published compressed
        return m["count"] if "count" in m else len(m.get("profiles", {}))
    except (ValueError, KeyError, TypeError):
        return None


GZ = ".gz"               # local only: the published copy of out/, gzip-compressed (see gz_mirror)


def gz_mirror(out: Path) -> Path:
    """out/.gz/: every JSON file of out/ compressed, the copy that is published (with
    Content-Encoding: gzip, which R2 serves and browsers decompress: a river's profile
    goes from ~145 KB to ~40 KB, the list from ~2 MB to ~0.4 MB). Only files newer than
    their copy are compressed, without a timestamp, so an unchanged file compresses to the
    same bytes and rclone's checksums skip it. Copies whose file is gone are removed."""
    import gzip
    dst = out / GZ
    want = set()
    for f in out.rglob("*.json"):
        rel = f.relative_to(out)
        if rel.parts[0] == GZ or rel.name == INDEX:
            continue
        want.add(rel)
        g = dst / rel
        if not g.exists() or g.stat().st_mtime_ns < f.stat().st_mtime_ns:
            write_atomic(g, gzip.compress(f.read_bytes(), compresslevel=9, mtime=0))
    for g in list(dst.rglob("*.json")) if dst.exists() else []:
        if g.relative_to(dst) not in want:
            g.unlink()
    return dst


def cmd_push(a):
    if not shutil.which("rclone"):
        sys.exit("rclone not found: install it from https://rclone.org/downloads/")
    # Guard against wiping the bucket: the last step deletes what out/ doesn't have, so a
    # fresh or partial out/ (a new machine, a mistyped --out) must not be pushed blindly.
    man = a.out / "manifest.json"
    if not man.exists():
        sys.exit(f"{man} not found: nothing to publish (is --out right?)")
    m = json.loads(man.read_text())
    local = m["count"] if "count" in m else len(m.get("profiles", {}))
    published = _published_count(a.remote)
    if published and local < 0.9 * published and not a.allow_shrink:
        sys.exit(f"{a.out} lists {local:,} rivers but {a.remote} has {published:,}: pushing would delete the "
                 f"difference. Check --out, or add --allow-shrink if that is intended.")
    # --s3-no-check-bucket: a token limited to one bucket may not create buckets (403 otherwise)
    common = ["--checksum", "--retries", "10", "--low-level-retries", "20", "--transfers", "8", "--progress",
              "--s3-no-check-bucket"]
    if a.dry_run:
        common.append("--dry-run")
    # everything is published compressed, from out/.gz/
    src = str(gz_mirror(a.out))
    common += ["--header-upload", "Content-Encoding: gzip", "--header-upload", "Content-Type: application/json"]
    keep_local = ["--exclude", "*.tmp", "--exclude", "*.part", "--exclude", "/terrain/**"]
    # 1. the data (one profile per river), without the index files; nothing is deleted yet
    data = ["rclone", "copy", src, a.remote] + keep_local + \
           [x for f in INDEX_FILES for x in ("--exclude", "/" + f)] + common
    # 2. the index files
    index = ["rclone", "copy", src, a.remote] + [x for f in INDEX_FILES for x in ("--include", "/" + f)] + common
    # 3. then remove what out/ no longer has (the index no longer points to it)
    #    at most --max-delete files: rclone stops with an error past that
    prune = ["rclone", "sync", src, a.remote, "--max-delete", str(a.max_delete)] + keep_local + common
    steps = [data, index] if a.no_prune else [data, index, prune]
    if (a.out / "terrain").is_dir():
        # the lakes' terrain grids (PNG, already compressed): published as they are, before
        # the profiles that point to them, and pruned on their own (at most --max-delete)
        plain = [x for x in common if x not in ("Content-Encoding: gzip", "Content-Type: application/json", "--header-upload")]
        terrain = ["rclone", "copy" if a.no_prune else "sync", str(a.out / "terrain"), a.remote.rstrip("/") + "/terrain"] + \
                  ([] if a.no_prune else ["--max-delete", str(a.max_delete)]) + [
                   "--exclude", "*.tmp", "--header-upload", "Content-Type: image/png"] + plain
        steps.insert(0, terrain)
    for cmd in steps:
        print(" ".join(cmd), flush=True)
        rc = subprocess.call(cmd)
        if rc:
            sys.exit(rc)


INDEX_FILES = ("manifest.json", "rivers.json", "lakes.json", "td_rivers.json")


def main(argv=None):
    ap = argparse.ArgumentParser(prog="wgprofile", description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data", type=Path, default=None,
                    help=f"data folder (DEM tiles, layers, state); default ${DATA_ENV}, else tools/wgprofile/data")
    ap.add_argument("--out", type=Path, default=HERE / "out_rivers", help="output dir to publish")
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("rivers", help="whole-river profiles (the default; see rivers.py)")
    s.add_argument("--continent", type=lambda v: set(v.split(",")), help="only these CONTINENT codes, comma-separated")
    s.add_argument("--ids", nargs="+", help="only these rivers (STREAM_INDEX_NO, e.g. '70598017 - 1')")
    s.add_argument("--workers", type=int, default=None,
                   help=f"worker processes (default: spare cores, at most one per {GB_PER_WORKER} GB of memory)")
    s.add_argument("--force", action="store_true", help="recompute every river")
    s.add_argument("--refresh-layers", action="store_true",
                   help="download the dataset's layers again (after the dataset is updated); otherwise the cached copies are used")
    s.add_argument("--lakes", action="store_true",
                   help="also the lake pass (lakewin.py): the flood test around each TD's pour point and the pour points "
                        "it discovers, for the page's lab view (?lab=1). Slow: hours for the world")
    s.add_argument("--lakes-out", type=Path, default=HERE / "out_lakes", help="where the lake pass writes (default out_lakes/)")
    sub.add_parser("swath", help="only our swath average line, on the profiles already computed (swath.py)")
    s = sub.add_parser("push")
    s.add_argument("remote")
    s.add_argument("--dry-run", action="store_true")
    s.add_argument("--max-delete", type=int, default=100, help="most files a push may delete (default 100)")
    s.add_argument("--no-prune", action="store_true", help="upload only: delete nothing from the bucket")
    s.add_argument("--allow-shrink", action="store_true",
                   help="push even though out/ lists far fewer rivers than the published manifest")
    a = ap.parse_args(argv)
    a.data_given = a.data is not None
    if a.data is None:
        a.data = default_data()
    if a.cmd in ("rivers", "swath"):
        check_data(a)
    import signal
    import threading
    if threading.current_thread() is threading.main_thread():
        signal.signal(signal.SIGTERM, _on_sigterm)
    {"rivers": cmd_rivers, "swath": cmd_swath, "push": cmd_push}[a.cmd](a)


if __name__ == "__main__":
    main()
