"""Resumable, verified, atomic HTTP downloads for flaky connections.

A download streams to ``<dest>.part``. After a dropped connection it resumes
with an HTTP Range request. Only once the full file is verified is it renamed
to ``dest``, so ``dest`` existing means the file is complete and good.
"""
from __future__ import annotations

import os
import random
import threading
import time
from pathlib import Path
from typing import Callable

import requests

UA = "wgprofile/0.1 (watergaps.com elevation profiles)"
TIMEOUT = (10, 120)  # connect, read (seconds)
CHUNK = 1 << 20


class _Throttle:
    """Caps total download speed across all threads (``--max-mbps``), so a long
    run doesn't saturate the computer's network. Off (0) by default."""

    def __init__(self):
        self.bytes_per_s = 0.0
        self.next_t = 0.0
        self.lock = threading.Lock()

    def set_mbps(self, mbps: float) -> None:
        self.bytes_per_s = max(0.0, mbps) * 1e6 / 8

    def take(self, n: int) -> None:
        if not self.bytes_per_s:
            return
        with self.lock:
            now = time.monotonic()
            start = max(now, self.next_t)
            self.next_t = start + n / self.bytes_per_s
        if start > now:
            time.sleep(start - now)


throttle = _Throttle()


class NotFound(Exception):
    """The server says the resource does not exist (HTTP 404/403 on S3)."""


def _sleep_backoff(attempt: int, cap: float = 120.0) -> None:
    time.sleep(min(cap, 2 ** attempt) * (0.5 + random.random()))


def download(url: str, dest: Path, *, verify: Callable[[Path], None] | None = None,
             max_attempts: int = 8, log=print) -> Path:
    """Download ``url`` to ``dest`` (no-op if ``dest`` exists).

    Retries transient failures with exponential backoff and resumes partial
    files. Raises NotFound on 404, RuntimeError after ``max_attempts``.
    ``verify(path)`` must raise if the finished .part file is bad; the .part
    is then deleted and the download restarts from scratch.
    """
    dest = Path(dest)
    if dest.exists():
        return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_name(dest.name + ".part")
    last = None
    for attempt in range(max_attempts):
        have = part.stat().st_size if part.exists() else 0
        headers = {"User-Agent": UA}
        if have:
            headers["Range"] = f"bytes={have}-"
            log(f"  resuming {dest.name} at {have / 1e6:.1f} MB")
        try:
            with requests.get(url, headers=headers, stream=True, timeout=TIMEOUT) as r:
                if r.status_code in (403, 404):
                    raise NotFound(f"{url} -> HTTP {r.status_code}")
                if r.status_code == 416:  # range past end: .part already complete
                    pass
                elif r.status_code == 200 and have:
                    have = 0  # server ignored Range; restart
                    part.unlink(missing_ok=True)
                elif r.status_code not in (200, 206):
                    raise requests.HTTPError(f"HTTP {r.status_code}")
                if r.status_code != 416:
                    total = r.headers.get("Content-Length")
                    total = int(total) + have if total else None
                    with open(part, "ab") as f:
                        for chunk in r.iter_content(CHUNK):
                            throttle.take(len(chunk))
                            f.write(chunk)
                    if total is not None and part.stat().st_size != total:
                        raise requests.ConnectionError(
                            f"short read {part.stat().st_size}/{total}")
            if verify:
                try:
                    verify(part)
                except Exception as e:
                    part.unlink(missing_ok=True)
                    raise requests.ConnectionError(f"verify failed: {e}") from e
            os.replace(part, dest)  # atomic on the same volume (POSIX and Windows)
            return dest
        except NotFound:
            raise
        except (requests.RequestException, OSError) as e:
            last = e
            log(f"  retry {attempt + 1}/{max_attempts} {dest.name}: {type(e).__name__}: {str(e)[:100]}")
            if attempt < max_attempts - 1:          # no point waiting after the last try
                _sleep_backoff(attempt)
    raise RuntimeError(f"giving up on {url}: {last}")


def write_atomic(path: Path, data: bytes | str) -> None:
    """Write a file so a crash never leaves it half-written. The temporary file is this
    process and thread's own (two writers never share one), and is removed if the write
    fails (e.g. a full disk). On Windows, a virus scanner or the indexer can hold the
    destination for a moment: the final rename is retried briefly."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f"{path.name}.{os.getpid()}.{threading.get_ident()}.tmp")
    try:
        with open(tmp, "wb") as f:
            f.write(data.encode() if isinstance(data, str) else data)
            f.flush()
            os.fsync(f.fileno())
        for attempt in range(6):
            try:
                os.replace(tmp, path)
                return
            except PermissionError:
                if attempt == 5:
                    raise
                time.sleep(0.2 * (attempt + 1))
    finally:
        tmp.unlink(missing_ok=True)


def retry(fn: Callable, what: str, attempts: int = 6, log=print):
    """fn() with backoff on network errors (requests errors, OSError); NotFound is final."""
    for attempt in range(attempts):
        try:
            return fn()
        except NotFound:
            raise
        except (requests.RequestException, OSError) as e:
            if attempt == attempts - 1:
                raise
            log(f"  retry {attempt + 1}/{attempts} {what}: {type(e).__name__}: {str(e)[:100]}")
            _sleep_backoff(attempt)
