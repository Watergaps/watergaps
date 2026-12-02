"""Stage 1: fetch the site's published FlatGeobuf layers from R2."""
from __future__ import annotations

import os
from pathlib import Path
from urllib.parse import quote

import pyogrio

from .net import download

R2_BASE = "https://pub-cd860c4a373e4093b459558baa5eb15f.r2.dev/"
LAYERS = {
    "reach": "TD reach.fgb",
    "pp": "pour points into the td.fgb",
    "up": "points upstream of pp.fgb",
    "down": "points downstream of pp.fgb",
    "exo": "TD watersheds exorheic streams.fgb",
    "endo": "TD watersheds endorheic streams.fgb",
}


def _verify_fgb(p: Path) -> None:
    pyogrio.read_info(p)  # raises if truncated/corrupt


def layer_path(data: Path, key: str) -> Path:
    return data / "layers" / LAYERS[key]


def fetch_layers(data: Path, refresh: bool = False, log=print) -> dict[str, Path]:
    """Download every layer once. ``refresh`` re-downloads (after the data is updated)."""
    out = {}
    for key, name in LAYERS.items():
        dest = layer_path(data, key)
        if refresh and dest.exists():
            # Download the new copy beside the old one and swap only when it is complete
            # and readable: a failed refresh keeps the layers we have.
            new = dest.with_name(dest.name + ".new")
            new.unlink(missing_ok=True)
            log(f"refreshing {name}")
            download(R2_BASE + quote(name), new, verify=_verify_fgb, log=log)
            os.replace(new, dest)
        elif not dest.exists():
            log(f"fetching {name}")
        out[key] = download(R2_BASE + quote(name), dest, verify=_verify_fgb, log=log)
    return out
