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

from dataclasses import dataclass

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
    src, dst, wt = [], [], []
    for dr, dc in ((0, 1), (1, 0), (1, 1), (1, -1)):
        # pairs (cell, its neighbour at +dr, +dc)
        A = idx[:h - dr, max(0, -dc):w - max(0, dc)].ravel()
        B = idx[dr:, max(0, dc):w + min(0, dc)].ravel()
        keep = okf[A] & okf[B]
        A, B = A[keep], B[keep]
        cost = r * np.hypot(dr, dc) * (c[A] + c[B]) / 2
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
