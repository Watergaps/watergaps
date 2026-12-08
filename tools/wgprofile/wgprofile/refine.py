"""Trace the river along the valley floor in the DEM.

The TD reach lines come from HydroSHEDS (15 arc-seconds, ~450 m grid). They
are staircases that cut across meanders and can sit hundreds of metres off
the channel. Profiles drawn along them climb valley walls and mis-place the
pour point.

``route_line`` finds the cheapest route along the valley floor within a band
around the reach (see its docstring). As a shortest path it cannot loop, and
the costs keep it out of neighbouring valleys. It replaced a row-by-row snap
across the reach, which looped where the reach turned sharply and could
jump to a lower valley next door.
"""
from __future__ import annotations

from dataclasses import dataclass, replace

import numpy as np
from scipy.ndimage import gaussian_filter1d


def _resample(xy, spacing):
    seg = np.hypot(*np.diff(xy, axis=0).T)
    cum = np.concatenate([[0], np.cumsum(seg)])
    s = np.arange(0, cum[-1] + 1e-6, spacing)
    return np.column_stack([np.interp(s, cum, xy[:, 0]), np.interp(s, cum, xy[:, 1])])


@dataclass(frozen=True)
class RouteParams:
    res_m: float = 30            # routing grid
    half_width_m: float = 1500   # how far the river may sit from the dataset's line
    end_radius_m: float = 300    # start/end cells: lowest ground within this of the line's ends
    floor_radius_m: float = 450  # valley floor = lowest ground within this (square half-side)
    section_m: float = 150       # cross-valley floor: ±this along the line
    height_scale_m: float = 5    # a cell this high above the floor costs 2x its length
    free_m: float = 300          # no penalty this close to the line
    stray_scale_m: float = 600   # beyond free_m, this much further costs 2x its length
    out_smoothing_m: float = 45
    climb_m: float = 0           # each metre the route climbs (source -> mouth) costs this much length


def route_line(xy: np.ndarray, sample, rp: RouteParams = RouteParams()) -> np.ndarray:
    """The river as the cheapest route along the valley floor.

    xy: (n, 2) UTM metres, oriented source -> mouth. sample(X, Y) -> elevations.

    On a regular grid over a band of ``half_width_m`` around the dataset's line,
    each step costs its length times
        1 + (height above the local valley floor / height_scale_m)^2
          + (distance from the line beyond free_m / stray_scale_m)^2
    and Dijkstra finds the cheapest route from the lowest ground at the top of
    the line to the lowest ground at the bottom. A shortest path never loops,
    a short bump in the DEM (trees, a bridge) costs little to cross, and a
    detour over higher ground or into a neighbouring valley costs a lot.
    """
    from scipy.ndimage import distance_transform_edt, minimum_filter, minimum_filter1d
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import dijkstra

    r = rp.res_m
    pad = rp.half_width_m + 2 * r
    x0, y1 = xy[:, 0].min() - pad, xy[:, 1].max() + pad
    w = int(np.ceil((xy[:, 0].max() + pad - x0) / r))
    h = int(np.ceil((y1 - (xy[:, 1].min() - pad)) / r))
    dense = _resample(xy, r / 2)
    ci = np.clip(np.round((dense[:, 0] - x0) / r).astype(int), 0, w - 1)
    ri = np.clip(np.round((y1 - dense[:, 1]) / r).astype(int), 0, h - 1)
    on = np.zeros((h, w), bool)
    on[ri, ci] = True
    pos = np.zeros((h, w), np.int32)            # 32-bit indices: half the memory, exact
    pos[ri, ci] = np.arange(len(dense))          # where along the line each line cell is
    dist, (nr, nc) = distance_transform_edt(~on, return_indices=True)
    dist *= r
    band = dist <= rp.half_width_m
    rows, cols = np.nonzero(band)
    z = np.full((h, w), np.nan)
    z[rows, cols] = sample(x0 + cols * r, y1 - rows * r)
    ok = band & np.isfinite(z)
    if ok.sum() < 10:
        return xy
    zi = np.where(ok, z, np.inf)
    # Floor 1: lowest ground nearby (square window; separable, so fast).
    k = int(round(rp.floor_radius_m / r))
    floor = minimum_filter(zi, size=2 * k + 1, mode="nearest")
    # Floor 2: lowest ground across the valley at the same point along the
    # line (nearest line position, ±section_m). Steep reaches: the river ahead
    # is lower than the channel here, so floor 1 alone would penalise it.
    along = pos[nr, nc]
    del pos, nr, nc                             # full-grid arrays no longer needed
    sec = np.full(len(dense), np.inf)
    np.minimum.at(sec, along[ok], z[ok])
    sec = minimum_filter1d(sec, size=2 * int(round(rp.section_m / (r / 2))) + 1, mode="nearest")
    floor = np.maximum(floor, sec[along])     # low against either floor = low
    del zi, along
    hgt = np.where(ok, z - floor, 0)
    del floor
    stray = np.maximum(0, dist - rp.free_m) / rp.stray_scale_m
    del dist
    cell = 1 + (hgt / rp.height_scale_m) ** 2 + stray ** 2
    del hgt, stray

    def lowest_near(p):
        rr, cc = np.ogrid[:h, :w]
        m = ok & ((x0 + cc * r - p[0]) ** 2 + (y1 - rr * r - p[1]) ** 2 <= rp.end_radius_m ** 2)
        if not m.any():
            return None
        return int(np.argmin(np.where(m, z, np.inf)))

    a, b = lowest_near(xy[0]), lowest_near(xy[-1])
    if a is None or b is None:
        return xy
    # Graph over the band's cells only (numbered 0..n-1)
    okf = ok.ravel()
    cells = np.flatnonzero(okf)
    node = np.full(h * w, -1, np.int32)
    node[cells] = np.arange(len(cells))
    idx = np.arange(h * w, dtype=np.int64 if h * w >= 2 ** 31 else np.int32).reshape(h, w)
    c = cell.ravel()
    zf = np.where(ok, z, 0).ravel() if rp.climb_m else None
    src, dst, wt = [], [], []
    for dr, dc in ((0, 1), (1, 0), (1, 1), (1, -1)):
        # pairs (cell, its neighbour at +dr, +dc)
        A = idx[:h - dr, max(0, -dc):w - max(0, dc)].ravel()
        B = idx[dr:, max(0, dc):w + min(0, dc)].ravel()
        keep = okf[A] & okf[B]
        A, B = A[keep], B[keep]
        cost = r * np.hypot(dr, dc) * (c[A] + c[B]) / 2
        if rp.climb_m:                      # a river doesn't flow uphill (directed costs)
            up = rp.climb_m * (zf[B] - zf[A])
            src += [node[A], node[B]]; dst += [node[B], node[A]]
            wt += [cost + np.maximum(up, 0), cost + np.maximum(-up, 0)]
        else:
            src += [node[A], node[B]]; dst += [node[B], node[A]]; wt += [cost, cost]
    n = len(cells)
    G = coo_matrix((np.concatenate(wt), (np.concatenate(src), np.concatenate(dst))), shape=(n, n)).tocsr()
    d, pred = dijkstra(G, indices=node[a], return_predecessors=True)
    if not np.isfinite(d[node[b]]):
        return xy
    path = [int(node[b])]
    while path[-1] != node[a]:
        path.append(int(pred[path[-1]]))
    pr, pc = np.divmod(cells[np.array(path[::-1])], w)
    out = np.column_stack([x0 + pc * r, y1 - pr * r]).astype(float)
    s = rp.out_smoothing_m / r
    return np.column_stack([gaussian_filter1d(out[:, 0], s, mode="nearest"),
                            gaussian_filter1d(out[:, 1], s, mode="nearest")])


# A river never flows uphill: ground along a traced line that rises this far above
# the lowest ground upstream of it means the trace may have left the river (e.g. cut
# across a meander through a side channel over a sill, the real channel looping
# farther from the dataset's line than RouteParams.half_width_m). Trees and gorges
# narrower than the DEM's cells also read high, and on a fan with no channel neither
# route means much, so a retrace is kept only if it halves the sill or brings it
# under SILL_M (of ~2,100 traces with a sill, 260 were retraced by this rule).
SILL_M = 10.0


def wide_route(rp: RouteParams) -> RouteParams:
    """The retrace's search: 4 km either side, free to stray 1.5 km from the line, and
    climbing costly (a metre up = 300 m farther), so a longer way round on lower ground
    beats a short cut over a sill."""
    return replace(rp, half_width_m=4000, free_m=1500, stray_scale_m=1500, res_m=max(rp.res_m, 30), climb_m=300)


def sill(bed: np.ndarray) -> tuple[float, int]:
    """(height, station) of the largest rise of the ground along a river above the
    lowest ground upstream of it; NaN = no data."""
    b = np.where(np.isfinite(bed), bed, np.inf)
    rise = np.where(np.isfinite(b), b - np.minimum.accumulate(b), 0.0)
    k = int(np.argmax(rise)) if len(rise) else 0
    return (float(rise[k]) if len(rise) else 0.0), k


def route_river(xy: np.ndarray, sample, rp: RouteParams, ground) -> tuple[np.ndarray, dict]:
    """route_line, then, if the ground along the route (``ground(line)``: the river
    bed per station) has a sill over SILL_M, route again with wide_route(rp) and keep
    that if its sill is at most half as high, or under SILL_M. Returns (line, trace info)."""
    line = route_line(xy, sample, rp)
    s0, _ = sill(ground(line))
    info = {"sill_m": round(s0, 1)}
    if s0 > SILL_M:
        alt = route_line(xy, sample, wide_route(rp))
        s1, _ = sill(ground(alt))
        info["retrace_sill_m"] = round(s1, 1)
        if s1 <= max(SILL_M, s0 / 2):
            line, info["retraced"], info["sill_m"] = alt, True, round(s1, 1)
    return line, info


# Gorges narrower than the DEM's cells. A slot a few metres wide reads as solid ground in a
# 30 m DEM (radar sees the rim, not the floor), so the valley floor rises tens of metres
# across it and drops again beyond. route_river then finds no low way through: it climbs
# the gentlest divide nearby, which can be a different valley (as the dataset's HydroSHEDS
# line, built on SRTM with the same blind spot, often does). breach_river cuts such plugs:
# the cheapest cut, scored by how much ground it removes (metres above the water level
# upstream, per metre of route), so a short tall plug is cut before a long divide; only
# up to MAX_PLUG_M of ground above that level (least-cost breaching, as Lindsay 2016).
MAX_PLUG_M = 1500.0
PLUG_ABOVE_M = 30.0             # ground this far above the water upstream is plug (lower: the floor's noise)
MAX_BREACHES = 4
BREACH_HALF_WIDTH_M = 4000.0     # the search band: as the wide retrace


def _band(xy, half, r, sample):
    """A grid over a band of ``half`` metres around the line: (x0, y1, h, w, z with NaN
    outside the band)."""
    from scipy.ndimage import distance_transform_edt
    pad = half + 2 * r
    x0, y1 = xy[:, 0].min() - pad, xy[:, 1].max() + pad
    w = int(np.ceil((xy[:, 0].max() + pad - x0) / r))
    h = int(np.ceil((y1 - (xy[:, 1].min() - pad)) / r))
    dense = _resample(xy, r / 2)
    on = np.zeros((h, w), bool)
    on[np.clip(np.round((y1 - dense[:, 1]) / r).astype(int), 0, h - 1),
       np.clip(np.round((dense[:, 0] - x0) / r).astype(int), 0, w - 1)] = True
    band = distance_transform_edt(~on) * r <= half
    rows, cols = np.nonzero(band)
    z = np.full((h, w), np.nan)
    z[rows, cols] = sample(x0 + cols * r, y1 - rows * r)
    return x0, y1, h, w, z


def _cut(z, r, level, A, B):
    """The cheapest cut from cells A to cells B (flat indices) through grid z: each step
    costs its length x (0.01 + metres above ``level``). (path as flat indices, or None)."""
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import dijkstra
    h, w = z.shape
    ok = np.isfinite(z).ravel()
    cells = np.flatnonzero(ok)
    node = np.full(h * w, -1, np.int64)
    node[cells] = np.arange(len(cells))
    ex = 0.01 + np.maximum(0.0, np.nan_to_num(z, nan=0.0).ravel() - level)
    idx = np.arange(h * w).reshape(h, w)
    src, dst, wt = [], [], []
    for dr, dc in ((0, 1), (1, 0), (1, 1), (1, -1)):
        P = idx[:h - dr, max(0, -dc):w - max(0, dc)].ravel()
        Q = idx[dr:, max(0, dc):w + min(0, dc)].ravel()
        keep = ok[P] & ok[Q]
        P, Q = P[keep], Q[keep]
        L = r * np.hypot(dr, dc)
        src += [node[P], node[Q]]; dst += [node[Q], node[P]]; wt += [L * ex[Q], L * ex[P]]
    n = len(cells)
    G = coo_matrix((np.concatenate(wt), (np.concatenate(src), np.concatenate(dst))), shape=(n, n)).tocsr()
    a = node[A[ok[A]]]
    if not len(a):
        return None
    d, pred, _ = dijkstra(G, indices=a, min_only=True, return_predecessors=True)
    b = node[B[ok[B]]]
    b = b[np.isfinite(d[b])]
    if not len(b):
        return None
    t = int(b[np.argmin(d[b])])
    path = [t]
    while pred[path[-1]] >= 0:
        path.append(int(pred[path[-1]]))
    return cells[np.array(path[::-1])]


def breach_river(xy, sample, rp: RouteParams, ground_of, station_m: float):
    """route_river, then while a sill over SILL_M is left: if the water level upstream of
    it (the lowest bed upstream) does not reach the lower ground beyond it anywhere within
    BREACH_HALF_WIDTH_M of the line, cut the cheapest way through (_cut) when it removes at
    most MAX_PLUG_M of ground, lower the DEM along the cut (a straight fall from the floor
    before it to the floor after it) and trace again.

    ground_of(sample) -> ground(line): the bed per station (every station_m along the line).
    Returns (line, info, sample with the cuts, cuts: [{"xy": cut line, "plug_m", "cut_m"}])."""
    from scipy import ndimage as ndi
    from scipy.spatial import cKDTree
    line, info = route_river(xy, sample, rp, ground_of(sample))
    cuts, cut_x, cut_y, cut_z = [], [], [], []
    cur = sample
    r = max(rp.res_m, 30)
    for _ in range(MAX_BREACHES):
        g = ground_of(cur)(line)
        s0, k = sill(g)
        if not s0 > SILL_M:
            break
        up = np.where(np.isfinite(g[:k + 1]), g[:k + 1], np.inf)
        level = float(np.min(up)) + 1.0
        lower = np.flatnonzero(np.isfinite(g[k:]) & (g[k:] < level - 1.0))
        if not len(lower):
            info.setdefault("breach", []).append({"sill_m": round(s0, 1), "skip": "nothing lower beyond"})
            break
        P = _resample(np.asarray(line), station_m)
        pa, pb = P[min(int(np.argmin(up)), len(P) - 1)], P[min(k + int(lower[0]), len(P) - 1)]
        x0, y1, h, w, z = _band(np.asarray(xy, float), BREACH_HALF_WIDTH_M, r, cur)
        low = np.isfinite(z) & (z <= level)
        lab, _ = ndi.label(low, structure=np.ones((3, 3)))

        def comp(p):
            c = int(round((p[0] - x0) / r)); rr = int(round((y1 - p[1]) / r))
            win = (slice(max(0, rr - 4), rr + 5), slice(max(0, c - 4), c + 5))
            L = np.where(lab[win] > 0, lab[win], 0)
            if not L.any():
                return 0
            zz = np.where(L > 0, z[win], np.inf)
            return int(L.ravel()[np.argmin(zz)])
        def lowest(p):
            c = int(round((p[0] - x0) / r)); rr = int(round((y1 - p[1]) / r))
            win = z[max(0, rr - 4):rr + 5, max(0, c - 4):c + 5]
            return float(np.nanmin(win)) if np.isfinite(win).any() else np.nan
        za = lowest(pa)                            # the water level, from this grid (the bed is a ring's lowest)
        if np.isfinite(za) and za + 1.0 > level:
            level = za + 1.0
            low = np.isfinite(z) & (z <= level)
            lab, _ = ndi.label(low, structure=np.ones((3, 3)))
        ca, cb = comp(pa), comp(pb)
        if not ca or not cb or ca == cb:          # a low way round exists (or no floor found): not a plug
            info.setdefault("breach", []).append({"sill_m": round(s0, 1), "skip": "low way round" if ca and ca == cb else "no floor"})
            break
        path = _cut(z, r, level, np.flatnonzero((lab == ca).ravel()), np.flatnonzero((lab == cb).ravel()))
        if path is None:
            break
        pr, pc = np.divmod(path, w)
        zp = z[pr, pc]
        hi = np.flatnonzero(zp > level)
        if not len(hi):
            break
        i0, i1 = max(0, hi[0] - 1), min(len(path) - 1, hi[-1] + 1)
        seg = np.hypot(np.diff(pc[i0:i1 + 1]), np.diff(pr[i0:i1 + 1])) * r
        steps = np.hypot(np.diff(pc), np.diff(pr)) * r
        plug = float(np.sum(steps[(zp[:-1] > level + PLUG_ABOVE_M) | (zp[1:] > level + PLUG_ABOVE_M)]))   # length of the wall
        if plug > MAX_PLUG_M:
            info.setdefault("breach", []).append({"sill_m": round(s0, 1), "skip": f"plug {plug:.0f} m"})
            break
        za, zb = min(zp[i0], level), min(zp[i1], zp[i0], level)
        t = np.concatenate([[0], np.cumsum(seg)]) / max(1.0, seg.sum())
        cx, cy = x0 + pc[i0:i1 + 1] * r, y1 - pr[i0:i1 + 1] * r
        cz = np.minimum(zp[i0:i1 + 1], za + (zb - za) * t)
        cut_x += list(cx); cut_y += list(cy); cut_z += list(cz)
        cuts.append({"xy": np.column_stack([cx, cy]), "plug_m": round(plug), "cut_m": round(float(np.max(zp[i0:i1 + 1] - cz)), 1)})
        tree, CZ = cKDTree(np.column_stack([cut_x, cut_y])), np.asarray(cut_z)

        def cut_sample(X, Y, base=sample, tree=tree, CZ=CZ):
            X, Y = np.asarray(X, float), np.asarray(Y, float)
            zz = np.asarray(base(X, Y), float)
            d, j = tree.query(np.column_stack([X.ravel(), Y.ravel()]), distance_upper_bound=1.5 * r)
            hit = np.isfinite(d)
            out = zz.ravel().copy()
            out[hit] = np.fmin(out[hit], CZ[j[hit]])
            return out.reshape(zz.shape)
        # trace again on the cut DEM: as before, and free to follow low ground anywhere in
        # the search band (the way through can be kilometres from the dataset's line)
        ground = ground_of(cut_sample)
        a_line, a_info = route_river(xy, cut_sample, rp, ground)
        b_line = route_line(xy, cut_sample, replace(wide_route(rp), half_width_m=BREACH_HALF_WIDTH_M, free_m=BREACH_HALF_WIDTH_M))
        sa, sb = sill(ground(a_line))[0], sill(ground(b_line))[0]
        new_line, new_info, s1 = (a_line, a_info, sa) if sa <= sb else (b_line, {"sill_m": round(sb, 1), "retraced": True}, sb)
        rec = {"sill_m": round(s0, 1), "plug_m": round(plug), "cut_m": cuts[-1]["cut_m"], "after_m": round(s1, 1)}
        if not s1 < s0 - SILL_M / 2:                  # the cut didn't help: undo it, stop
            del cut_x[-len(cx):], cut_y[-len(cx):], cut_z[-len(cx):]
            cuts.pop()
            info.setdefault("breach", []).append(dict(rec, skip="no lower route"))
            break
        new_info["breach"] = info.get("breach", []) + [rec]
        line, info, cur = new_line, new_info, cut_sample
    return line, info, cur, cuts
