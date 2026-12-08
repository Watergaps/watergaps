"""Stage 1: fetch the site's published FlatGeobuf layers from R2."""
from __future__ import annotations

import os
from pathlib import Path
from urllib.parse import quote

import pyogrio

from .net import download

R2_BASE = "https://pub-cd860c4a373e4093b459558baa5eb15f.r2.dev/"
LAYERS = {
    "reach": "TD reach.fgb",                    # how many TDs each river has, and where (tds.py)
    "exo": "TD watersheds exorheic streams.fgb",
    "endo": "TD watersheds endorheic streams.fgb",
    "pp": "pour points into the td.fgb",        # each TD's pour point (tds.py)
}
# Each river's segments with their relative elevation (tds.py); not every river has them
SEGMENTS = "stream_profiles.json"


def _verify_fgb(p: Path) -> None:
    pyogrio.read_info(p)  # raises if truncated/corrupt


def _verify_json(p: Path) -> None:
    import json
    json.loads(p.read_text())


def layer_path(data: Path, key: str) -> Path:
    return data / "layers" / LAYERS[key]


def fetch_layers(data: Path, refresh: bool = False, log=print) -> dict[str, Path]:
    """Download every layer once. ``refresh`` re-downloads (after the data is updated).
    The segments file ("segments") is optional: None if it can't be had."""
    out = {}
    files = [(k, n, _verify_fgb) for k, n in LAYERS.items()] + [("segments", SEGMENTS, _verify_json)]
    for key, name, verify in files:
        dest = data / "layers" / name
        if refresh and dest.exists():
            # Download the new copy beside the old one and swap only when it is complete
            # and readable: a failed refresh keeps the layers we have.
            new = dest.with_name(dest.name + ".new")
            new.unlink(missing_ok=True)
            log(f"refreshing {name}")
            try:
                download(R2_BASE + quote(name), new, verify=verify, log=log)
                os.replace(new, dest)
            except Exception as e:
                if key != "segments":
                    raise
                log(f"  {name}: {e} (keeping the copy we have)")
        elif not dest.exists():
            log(f"fetching {name}")
        try:
            out[key] = download(R2_BASE + quote(name), dest, verify=verify, log=log)
        except Exception as e:
            if key != "segments":
                raise
            log(f"  {name}: {e}; profiles get no relative elevation")
            out[key] = None
    return out
