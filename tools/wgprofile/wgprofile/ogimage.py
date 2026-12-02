"""Link-preview images (og:image) and share pages, one per river.

A preview crawler (Slack, iMessage, mail, social sites) reads the og: tags of the
page at a link and doesn't run JavaScript, so a river's link needs a page of its
own with its own tags. For each river this writes

    og/<slug>.jpg    1200 x 630: the river's elevation profile plugged at the #1
                     predicted pour point, with its lake on the map and its numbers
    r/<slug>.html    a tiny page with the og: tags that sends the visitor on to
                     the map (/?td=<id>), keeping the link's other parameters

The page is the river's default view: a link's plug or water level (km=, lvl=) still
opens as shared, but the picture shows the #1 prediction.

    python3 -m wgprofile.ogimage [--force] [ID ...]     (also the last step of `wgprofile run`)
    first time: add --site https://the-map/ --public-url https://where-out-is-published/
"""
from __future__ import annotations

import argparse
from urllib.parse import quote
import time
from concurrent.futures import ProcessPoolExecutor
import html
import json
import os
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import matplotlib.ticker  # noqa: E402
import numpy as np  # noqa: E402
from matplotlib.colors import LightSource  # noqa: E402
from pyproj import Transformer  # noqa: E402
from scipy import ndimage  # noqa: E402

from .biglake import LowRes, _stretches, _tile_n  # noqa: E402
from .dem import stores  # noqa: E402
from .lakes import _grid, _rowcol  # noqa: E402
from .net import write_atomic  # noqa: E402
from .spill import SpillParams, seed_stations  # noqa: E402

W, H, DPI = 1200, 630, 100
BRAND = "#1d4e89"                                  # the site's name on the preview
RIVER, SPILL, OUTLET, INK, MUTED = "#257de0", "#d8d0c0", "#f08c50", "#191919", "#666666"
CONT = {"AF": "Africa", "AS": "Asia", "EU": "Europe", "NA": "North America", "SA": "South America",
        "AU-WPAC": "Australia & W. Pacific"}


def _fmt(x, unit):
    return (f"{x:,.0f}" if x >= 100 else f"{x:.1f}" if x >= 10 else f"{x:.2f}") + unit


def _lake(prof, out: Path, k: int, r: int, level: float):
    """The lake behind a plug at spill index k filled to ``level``, on the grid the page
    draws it on (the large-lake grid for a pass-3 outlet). If at that level the water
    gets around the plug (on this whole-metre grid it can, a little below the spill level
    the search found on finer data), the lake is the one at the highest level that still
    stays behind the plug, as lakes.py measures it. Returns
    (Z, mask, row, col, res, big outlet or None, level used, leaked)."""
    s = prof["spill"]
    big = next((o for o in ((s.get("big") or {}).get("outlets") or []) if o["k"] == k and int(o["r"]) == r), None)
    g = s["big"]["grid"] if big else s["grid"]
    Z = _grid(out, g)
    row, col = _rowcol(prof, g)
    res = g["res_m"]
    i = s["i"][k]
    ku, kd = seed_stations(row, col, i, r, SpillParams(res_m=res))
    h, w = Z.shape
    inside = lambda j: j is not None and 0 <= row[j] < h and 0 <= col[j] < w
    if not inside(ku):
        return Z, np.zeros(Z.shape, bool), row, col, res, big, level, False
    rr, cc = np.ogrid[0:h, 0:w]
    plug = (rr - row[i]) ** 2 + (cc - col[i]) ** 2 <= (r / res) ** 2
    box = lambda j: (slice(max(0, row[j] - 1), row[j] + 2), slice(max(0, col[j] - 1), col[j] + 2))

    def fill(lv):
        m = (Z < lv) & ~plug
        m[box(ku)] = True
        lab, _ = ndimage.label(m)
        lk = lab == lab[row[ku], col[ku]]
        return lk, inside(kd) and bool(lk[box(kd)].any())

    lk, leaked = fill(level)
    if leaked:                                   # highest level that stays behind the plug
        lo, hi, held = float(Z[box(ku)].min()), level, None
        for _ in range(12):
            mid = (lo + hi) / 2
            m2, lk2 = fill(mid)
            if lk2:
                hi = mid
            else:
                lo, held = mid, m2
        lk, level = (held, lo) if held is not None else (np.zeros(Z.shape, bool), lo)
    return Z, lk, row, col, res, big, level, leaked


def _grid_of(prof, k, r):
    """The terrain grid the page draws this plug's lake on."""
    s = prof["spill"]
    big = any(o["k"] == k and int(o["r"]) == r for o in ((s.get("big") or {}).get("outlets") or []))
    return s["big"]["grid"] if big else s["grid"]


def render(prof: dict, river: dict, out: Path, dst: Path, low, below: float = 2):
    s = prof["spill"]
    r = int(s.get("auto_plug_m", s["radii_m"][0]))
    R = str(r)
    skm, bed = np.asarray(prof["s_km"], float), np.asarray(prof["bed"], float)
    si = np.asarray(s["i"])
    st = _stretches(s, r)
    k = st[0][2] if st else int(np.nanargmax([d if d not in (None, s["no_escape"]) else -1 for d in s["depth"][R]]))
    depth, area = s["depth"][R][k], s["lake_km2"][R][k]
    i = s["i"][k]
    level = bed[i] + depth - below
    Z, lk, row, col, res, big, level, leaked = _lake(prof, out, k, r, level)
    if leaked:
        depth = max(0, level - bed[i])          # the lake drawn: held below where it would leak
    vol = (big["vol_km3"] if big and big.get("vol_km3") is not None and not leaked
           else float(np.clip(level - Z[lk], 0, None).sum()) * res * res / 1e9)
    lake_km2 = float(lk.sum()) * res * res / 1e6
    # On flat ground the saved terrain (whole metres, coarser cells) can leave only a
    # puddle at the page's level while the pour-point search (30 m, fractional heights)
    # found a real lake just below the spill level: then quote the search's numbers and
    # say the lake is too shallow to draw at this scale (never fill to the spill level:
    # there the water is already getting around the plug).
    shallow = lake_km2 < 1 and area is not None and area >= 1 and area > 3 * lake_km2
    if shallow:
        lake_km2, vol = float(area), None

    fig = plt.figure(figsize=(W / DPI, H / DPI), dpi=DPI)
    fig.patch.set_facecolor("white")
    pp = prof.get("pp") or {}

    # The map across the top: the lake on shaded relief, framed at the panel's shape.
    # Terrain comes from the river's own grid when the frame fits inside it, else from
    # low-resolution Copernicus (the preview needs only ~1,200 px across), so the map
    # never runs out of terrain.
    MAP = [0.0, 0.36, 1.0, 0.64]
    PX = int(MAP[2] * W)
    aspect = (MAP[2] * W) / (MAP[3] * H)
    ys, xs = np.nonzero(lk) if lk.any() else (np.array([row[i]]), np.array([col[i]]))
    pts_y = np.concatenate([ys, [row[i]]] + ([[row[pp["i"]]]] if pp.get("i") is not None else []))
    pts_x = np.concatenate([xs, [col[i]]] + ([[col[pp["i"]]]] if pp.get("i") is not None else []))
    hh = (np.ptp(pts_y) + 1) * res * 1.3 + 4000          # metres, with a margin
    ww = (np.ptp(pts_x) + 1) * res * 1.15 + 4000
    ww, hh = max(ww, hh * aspect), max(hh, ww / aspect)
    g = _grid_of(prof, k, r)
    cxm = g["x0"] + (pts_x.min() + pts_x.max()) / 2 * res
    cym = g["y1"] - (pts_y.min() + pts_y.max()) / 2 * res
    cell = ww / PX
    nx, ny = PX, int(round(hh / cell))
    gx = cxm - ww / 2 + (np.arange(nx) + 0.5) * cell
    gy = cym + hh / 2 - (np.arange(ny) + 0.5) * cell
    GX, GY = np.meshgrid(gx, gy)
    fr, fc = (g["y1"] - GY) / res, (GX - g["x0"]) / res
    inside = (fr >= 0) & (fr <= Z.shape[0] - 1) & (fc >= 0) & (fc <= Z.shape[1] - 1)
    if inside.all():
        z = ndimage.map_coordinates(Z.astype(float), [fr, fc], order=1)
    else:
        lon, lat = Transformer.from_crs(f"EPSG:{g['epsg']}", "EPSG:4326", always_xy=True).transform(GX.ravel(), GY.ravel())
        z = low.sample(np.asarray(lon), np.asarray(lat), _tile_n(max(cell, 90))).reshape(GX.shape).astype(float)
        z[~np.isfinite(z)] = 0.0                  # ocean
        zi = ndimage.map_coordinates(Z.astype(float), [np.clip(fr, 0, Z.shape[0] - 1), np.clip(fc, 0, Z.shape[1] - 1)], order=1)
        if cell < 300:
            z[inside] = zi[inside]                # the finer data where we have it
    lake_d = ndimage.map_coordinates(lk.astype(float), [fr, fc], order=0, cval=0) > 0.5
    shade = LightSource(azdeg=315, altdeg=40).hillshade(z, vert_exag=3 if cell < 500 else 6, dx=cell, dy=cell)
    sea = z <= 0
    mx = fig.add_axes(MAP)
    mx.imshow(shade, cmap="gray", vmin=-0.1, vmax=1.25, interpolation="bilinear", aspect="equal")
    mx.imshow(np.ma.masked_where(~sea, np.ones_like(z)), cmap=matplotlib.colors.ListedColormap(["#c9dcec"]), interpolation="nearest", aspect="equal")
    mx.imshow(np.ma.masked_where(~lake_d, np.ones_like(z)), cmap=matplotlib.colors.ListedColormap([RIVER]), alpha=0.8, interpolation="nearest", aspect="equal")
    to_px = lambda r_, c_: ((g["x0"] + np.asarray(c_) * res - (cxm - ww / 2)) / cell - 0.5,
                            ((cym + hh / 2) - (g["y1"] - np.asarray(r_) * res)) / cell - 0.5)
    rx, ry = to_px(row, col)
    mx.plot(rx, ry, color="#0b3d91", lw=1.4)
    marks = [to_px(row[i], col[i])]
    if pp.get("i") is not None:
        px_, py_ = to_px(row[pp["i"]], col[pp["i"]]); marks.append((px_, py_))
        mx.plot([px_], [py_], marker="o", ms=11, mfc="white", mec=INK, mew=2.2)
    mx.plot([marks[0][0]], [marks[0][1]], marker="D", ms=11, color=INK, mec="white", mew=1.8)
    mx.set_xlim(-0.5, nx - 0.5); mx.set_ylim(ny - 0.5, -0.5)
    mx.set_axis_off()

    # Name and numbers in the map corner that covers the least lake and no marker; the
    # credit line goes in a bottom corner they leave free.
    bw, bh = int(0.47 * nx), int(0.44 * ny)
    def cost(left, top):
        rs = slice(0, bh) if top else slice(ny - bh, ny)
        cs = slice(0, bw) if left else slice(nx - bw, nx)
        c = int(lake_d[rs, cs].sum())
        for mx_, my_ in marks:
            if ((my_ < bh) if top else (my_ >= ny - bh)) and ((mx_ < bw) if left else (mx_ >= nx - bw)):
                c += 10 ** 9
        return c
    left, top = min([(True, True), (False, True), (True, False), (False, False)], key=lambda q: (cost(*q), q != (True, True)))
    xa, ha = (0.025, "left") if left else (0.975, "right")
    name = river.get("name") or "Unnamed river"
    where = " · ".join(x for x in (CONT.get(river.get("cont"), river.get("cont")),
                                   (river["basin"] + " basin") if river.get("basin") else "") if x)
    box = dict(boxstyle="round,pad=0.55", fc="white", ec="none", alpha=0.92)
    stats = (f"Lake {_fmt(lake_km2, ' km²')} · {depth:.0f} m deep · " +
             ("too shallow to draw at this scale" if shallow else _fmt(vol, ' km³')) + f" · plug at km {skm[i]:.1f}\n{where}")
    y_top, y_bot = MAP[1] + MAP[3], MAP[1]
    if top:
        fig.text(xa, y_top - 0.045, name, fontsize=26, fontweight="bold", color=INK, va="top", ha=ha, bbox=box)
        fig.text(xa, y_top - 0.165, stats, fontsize=13, color=INK, va="top", ha=ha, multialignment=ha, linespacing=1.5, bbox=box)
    else:
        fig.text(xa, y_bot + 0.035, stats, fontsize=13, color=INK, va="bottom", ha=ha, multialignment=ha, linespacing=1.5, bbox=box)
        fig.text(xa, y_bot + 0.175, name, fontsize=26, fontweight="bold", color=INK, va="bottom", ha=ha, bbox=box)
    # The site's name, prominent, in the bottom corner the text leaves free; the scale
    # and the data credit small beneath it.
    cl = not left
    bx, bha = (0.02, "left") if cl else (0.98, "right")
    fig.text(bx, y_bot + 0.072, "watergaps.com", fontsize=22, fontweight="bold", color="white", ha=bha, va="bottom",
             bbox=dict(boxstyle="round,pad=0.45", fc=BRAND, ec="none"))
    fig.text(bx, y_bot + 0.018, f"{ww / 1000:,.0f} km across · elevation: Copernicus GLO-30",
             fontsize=9.5, color=MUTED, ha=bha, va="bottom",
             bbox=dict(boxstyle="round,pad=0.3", fc="white", ec="none", alpha=0.85))

    # the profile across the bottom: bed, spill level, outlets, the plug and the published pour point
    ax = fig.add_axes([0.05, 0.075, 0.93, 0.255])
    ss = skm[si]
    sd = np.array([np.nan if d in (None, s["no_escape"]) else d for d in s["depth"][R]], float)
    top = bed[si] + np.nan_to_num(sd)
    ax.fill_between(ss, bed[si], top, step="mid", color=SPILL, lw=0)
    ok = [j for j in range(len(ss)) if any(a <= j <= b for a, b, _ in st[:3])]
    for j in ok:
        ax.fill_between([ss[j] - 0.5, ss[j] + 0.5], bed[si[j]], top[j], color=OUTLET, lw=0)
    lo = np.nanmin(bed) - 0.08 * (np.nanmax(top) - np.nanmin(bed))
    ax.fill_between(skm, lo, bed, color=RIVER, lw=0)
    ax.axvline(skm[i], color=RIVER, lw=2.5)
    ax.plot([skm[i]], [bed[i]], marker="D", ms=10, color=INK, mec="white", mew=1.5, zorder=5)
    if pp.get("s_km") is not None:
        ax.axvline(pp["s_km"], color=MUTED, lw=1.2, ls=(0, (3, 3)))
        ax.plot([pp["s_km"]], [np.interp(pp["s_km"], skm, bed)], marker="o", ms=10, mfc="white", mec=INK, mew=2, zorder=5)
    ax.set_xlim(skm[0], skm[-1])
    ax.set_ylim(lo, np.nanmax(top) + 0.05 * (np.nanmax(top) - lo))
    for sp in ("top", "right"):
        ax.spines[sp].set_visible(False)
    ax.tick_params(labelsize=10, colors=MUTED)
    ax.yaxis.set_major_locator(matplotlib.ticker.MaxNLocator(3))
    ax.text(1.0, -0.2, "km", transform=ax.transAxes, fontsize=10, color=MUTED, ha="right", va="top")
    ax.text(-0.005, 1.0, "m", transform=ax.transAxes, fontsize=10, color=MUTED, ha="right", va="bottom")
    dst.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(dst, dpi=DPI, facecolor="white", pil_kwargs={"quality": 85, "optimize": True})
    plt.close(fig)
    return {"km": round(float(skm[i]), 1), "lake_km2": lake_km2, "depth": depth, "vol": vol}


# Link-preview crawlers, by the names they give themselves. Only these stay on the share
# page (some run its script: iMessage loads it in WebKit as facebookexternalhit /
# Twitterbot); everyone else goes on to the map. Not the apps' own in-app browsers
# (LinkedInApp, Pinterest, Telegram, Slack desktop), and not "bot" inside a word (CUBOT).
CRAWLERS = (r"/facebookexternalhit|Facebot|Twitterbot|Slackbot|LinkedInBot|Pinterestbot|TelegramBot|Discordbot"
            r"|WhatsApp\/|SkypeUriPreview|Embedly|redditbot|Applebot|Googlebot|bingbot|\bbot\b|crawler|spider/i")

PAGE = """<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<title>{title}</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Global Transverse Drainages">
<meta property="og:title" content="{title}">
<meta property="og:description" content="{desc}">
<meta property="og:image" content="{image}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:url" content="{url}">
<meta name="twitter:card" content="summary_large_image">
<meta name="description" content="{desc}">
<script>
// People go on to the map; link-preview crawlers stay to read the tags above. Some run
// this script (iMessage loads the page in WebKit, identifying as facebookexternalhit /
// Twitterbot), so they are recognised by their user agent.
if (!{crawlers}.test(navigator.userAgent))
  location.replace({target} + (location.search ? '&' + location.search.slice(1) : '') + location.hash);
</script>
<noscript><meta http-equiv="refresh" content="0; url={target_attr}"></noscript>
</head><body><p><a href="{target_attr}">Open {title_body} on the map</a></p></body></html>
"""


def page(river: dict, slug: str, site: str, image: str, m: dict) -> str:
    name = river.get("name") or "Unnamed river"
    title = f"{name}: elevation profile"
    desc = (f"Transverse drainage {river['id']} ({CONT.get(river.get('cont'), river.get('cont'))}). "
            f"Plugged at km {m['km']}: a lake of {_fmt(m['lake_km2'], ' km²')}, {m['depth']:.0f} m deep" +
            (f", {_fmt(m['vol'], ' km³')}." if m["vol"] is not None else "."))
    target = site + "?td=" + quote(river["id"], safe="")
    return PAGE.format(title=html.escape(title), desc=html.escape(desc), image=html.escape(image),
                       url=html.escape(target), target=json.dumps(target).replace("<", "\\u003c"), crawlers=CRAWLERS,
                       target_attr=html.escape(target), title_body=html.escape(name))


_W = {}


def _init(out, data, site, images, pages):
    _W.update(out=Path(out), site=site, images=images, pages=Path(pages),
              low=LowRes(stores(Path(data), log=lambda *x: None)["cop30"], Path(data), log=lambda *x: None))


def _one(job):
    """Worker: one river's image and share page. Never raises."""
    pid, slug, river = job
    try:
        out = _W["out"]
        prof = json.loads((out / "profiles" / f"{slug}.json").read_text())
        m = render(prof, river, out, out / "og" / f"{slug}.jpg", _W["low"])
        (_W["pages"] / "r").mkdir(parents=True, exist_ok=True)
        write_atomic(_W["pages"] / "r" / f"{slug}.html", page(river, slug, _W["site"], _W["images"] + f"og/{slug}.jpg", m))
        return pid, slug, None, m
    except Exception as e:
        plt.close("all")
        return pid, slug, f"{type(e).__name__}: {e}", None


def write_previews(out: Path, data: Path, site: str | None = None, images: str | None = None,
                   workers: int = 1, force: bool = False, ids=None, log=print) -> int:
    """The pipeline's preview step: image and share page for every river whose profile
    is newer than its image (or all with force, or just ``ids``), then og.json. The two
    addresses are remembered in og.json, so they are given once. Returns the error count."""
    out, data = Path(out), Path(data)
    idx = out / "og.json"
    old = json.loads(idx.read_text()) if idx.exists() else {}
    site, images = site or old.get("site"), images or old.get("images")
    if not site or not images:
        log("previews: skipped (give --site and --public-url once; they are remembered in out/og.json)")
        return 0
    site, images = site.rstrip("/") + "/", images.rstrip("/") + "/"
    if old.get("site") and (site, images) != (old.get("site"), old.get("images")):
        force = True                                   # new addresses: every page changes
    man = json.loads((out / "manifest.json").read_text())["profiles"]
    rv = json.loads((out / "rivers.json").read_text())["rivers"]
    rivers = {x["id"]: x for x in (rv.values() if isinstance(rv, dict) else rv)}

    def stale(pid):
        f = man[pid]["f"]
        img, pg, prof = out / "og" / f"{f}.jpg", out / "r" / f"{f}.html", out / "profiles" / f"{f}.json"
        if not prof.exists():
            return False                       # listed but gone: nothing to draw from
        return force or not img.exists() or not pg.exists() or img.stat().st_mtime < prof.stat().st_mtime

    unknown = [pid for pid in (ids or []) if pid not in man]
    if unknown:
        log(f"previews: not in the manifest, skipped: {', '.join(unknown[:5])}{' ...' if len(unknown) > 5 else ''}")
    todo = [pid for pid in (ids or sorted(man)) if pid in man and stale(pid)]
    t0, errs = time.time(), 0
    log(f"previews: {len(todo)} of {len(man)} rivers to draw ({workers} workers)")
    jobs = [(pid, man[pid]["f"], rivers.get(pid, {"id": pid})) for pid in todo]
    args = (str(out), str(data), site, images, str(out))
    def report(results):
        nonlocal errs
        for n, (pid, slug, err, m) in enumerate(results, 1):
            if err:
                errs += 1
                log(f"  [{n}/{len(jobs)}] ERROR preview {pid}: {err[:150]}")
            if n % 500 == 0:
                log(f"  previews {n}/{len(jobs)} ({time.time() - t0:.0f}s)")
    if jobs and workers > 1:
        with ProcessPoolExecutor(workers, initializer=_init, initargs=args) as ex:
            report(ex.map(_one, jobs, chunksize=4))
    elif jobs:
        _init(*args)
        report(map(_one, jobs))
    done = {v["f"] for v in man.values() if (out / "r" / f"{v['f']}.html").exists()}   # every river with a page
    write_atomic(idx, json.dumps({"format": 1, "site": site, "images": images, "pages": sorted(done)}, separators=(",", ":")))
    log(f"previews: {len(todo) - errs} drawn, {errs} errors, {time.time() - t0:.0f}s; og.json lists {len(done)}")
    return errs


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("ids", nargs="*", help="only these rivers (default: every river whose image is out of date)")
    ap.add_argument("--force", action="store_true", help="redraw every river")
    ap.add_argument("--workers", type=int, default=max(1, (os.cpu_count() or 2) - 1))
    ap.add_argument("--out", type=Path, default=Path(os.environ.get("WGPROFILE_OUT", "out")))
    ap.add_argument("--data", type=Path, default=Path(os.environ.get("WGPROFILE_DATA", "data")), help="cache dir (low-res terrain)")
    ap.add_argument("--site", help="the map's address (remembered in out/og.json)")
    ap.add_argument("--public-url", help="where out/ is published (remembered in out/og.json)")
    a = ap.parse_args()
    write_previews(a.out, a.data, a.site, a.public_url, a.workers, a.force, a.ids or None)


if __name__ == "__main__":
    main()
