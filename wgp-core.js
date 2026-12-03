/* Elevation profiles: the pure logic behind profile.js (no page, map or storage),
 * so it can be unit-tested in Node (tests/js). Loaded before profile.js as
 * window.WGPCore; `require('./wgp-core.js')` in Node.
 *
 * Profile data (`d`): one river's profile JSON from tools/wgprofile (s_km, bed,
 * spill {i, radii_m, depth, lake_km2, no_escape, step_m, auto_plug_m}, xsec, pp).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WGPCore = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var PUB = 'published pour point';      // a pick's source when the published pour point is right

  // ---------------------------------------------------------------- chart helpers
  function niceTicks(a, b, count) {
    var span = b - a; if (!(span > 0)) return [a];
    var step0 = span / count, mag = Math.pow(10, Math.floor(Math.log10(step0)));
    var step = [1, 2, 2.5, 5, 10].map(function (m) { return m * mag; }).find(function (s) { return s >= step0; });
    var out = []; for (var t = Math.ceil(a / step) * step; t <= b + 1e-9; t += step) out.push(+t.toFixed(6)); return out;
  }
  // Index into spill.i of the flood-test station nearest km s.
  function nearestSpill(d, s) {
    var I = d.spill.i, best = 0;
    for (var j = 1; j < I.length; j++) if (Math.abs(d.s_km[I[j]] - s) < Math.abs(d.s_km[I[best]] - s)) best = j;
    return best;
  }
  // The river bed at station i; where the DEM had no data there (e.g. a 3DEP river at the
  // Canadian border), interpolated from the nearest stations that have one (as the pipeline).
  function bedAt(d, i) {
    var b = d.bed; if (b[i] != null) return b[i];
    var lo = i - 1, hi = i + 1;
    while (lo >= 0 && b[lo] == null) lo--;
    while (hi < b.length && b[hi] == null) hi++;
    if (lo < 0 && hi >= b.length) return null;
    if (lo < 0) return b[hi]; if (hi >= b.length) return b[lo];
    return b[lo] + (b[hi] - b[lo]) * (i - lo) / (hi - lo);
  }
  function riverName(name, osm, main) { return name || osm || (main ? 'Tributary of the ' + main : 'Unnamed river'); }
  function fmtVol(v) {
    if (v == null) return '–';
    if (v < 0.01) return (v * 1000).toFixed(v < 0.001 ? 2 : 1) + ' million m³';
    return (v < 10 ? v.toFixed(2) : Math.round(v).toLocaleString()) + ' km³';
  }
  function fmtN(x) { return x >= 100 ? Math.round(x).toLocaleString() : x >= 10 ? x.toFixed(1) : x >= 1 ? x.toFixed(2) : x.toFixed(3); }
  function esc(t) { return String(t).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  // ---------------------------------------------------------------- the flood test's results
  // Plug size for this river: a plug only works if it spans the valley floor, or water
  // just flows round it inside the river's own channel and floodplain. Floor half-width
  // = how far from the channel the ground stays within 5 m of the bed, on each side
  // (median over every cross-section, both sides averaged). Auto radius = the smallest
  // precomputed radius >= 1.5 x that, never below the smallest one. Newer profiles store
  // the pipeline's choice (same rule): it wins, so the page and the pipeline agree.
  function autoPlug(d) {
    var offs = d.xsec.offsets_m, hws = [];
    d.xsec.rows.forEach(function (r) {
      var b = d.bed[r.i]; if (b == null) return;
      var hw = 0;
      ['l', 'r'].forEach(function (side) {
        var z = r[side], j = 0;
        while (j < z.length && z[j] != null && z[j] <= b + 5) j++;
        hw += (j < offs.length ? offs[j] : offs[offs.length - 1]) / 2;
      });
      hws.push(hw);
    });
    hws.sort(function (a, b) { return a - b; });
    var med = hws.length ? hws[hws.length >> 1] : 0, radii = d.spill.radii_m, idx = 0;
    while (idx < radii.length - 1 && radii[idx] < 1.5 * med) idx++;
    var stored = d.spill.auto_plug_m != null ? radii.indexOf(d.spill.auto_plug_m) : -1;
    return { idx: stored >= 0 ? stored : idx, floorHalfM: med };
  }
  // Basin outlet: water rises enough to pond, and the pond is wide and shallow.
  function isBasinOutlet(v, a, NO, opt) {
    return v != null && v !== NO && a != null && v >= opt.bSmin && a >= opt.bAmin && a / Math.max(v, 1) >= opt.bRatio;
  }
  // The candidate pour points along the river for the detection settings `opt` at plug
  // radius `key` (string metres): {S, sd, la, NO, runs, preds, others, hi}.
  function spillSeries(d, opt, key) {
    var sp = d.spill, sd = sp.depth[key], NO = sp.no_escape, n = sd.length;
    var S = sp.i.map(function (i) { return d.s_km[i]; });
    var la = (sp.lake_km2 || {})[key] || sd.map(function () { return null; });
    if (opt.detect === 'basin') {
      var ok = sd.map(function (v, j) { return isBasinOutlet(v, la[j], NO, opt); });
      var bruns = [];
      ok.forEach(function (f, j) {
        if (f && (j === 0 || !ok[j - 1])) bruns.push({ a: j, b: j });
        if (f) bruns[bruns.length - 1].b = j;
      });
      var outs = bruns.map(function (r) {
        var best = r.a; for (var j = r.a; j <= r.b; j++) if ((la[j] || 0) > (la[best] || 0)) best = j;
        return { s: S[best], end: S[best], k: best, edge: false, area: la[best] };
      });
      // The predicted pour point is the top-ranked outlet: largest spill x lake area
      // (the same order as the candidate table, so the prediction is always #1).
      var score = function (o) { return (sd[o.k] || 0) * (o.area || 0); };
      var chosen = outs.length ? outs.reduce(function (m, o) { return score(o) > score(m) ? o : m; }) : null;
      return { S: S, sd: sd, la: la, NO: NO, runs: bruns, preds: chosen ? [chosen] : [], others: outs.filter(function (o) { return o !== chosen; }), hi: ok };
    }
    var hi = sd.map(function (v) { return v != null && v >= opt.th; });
    var runs = [];
    hi.forEach(function (f, j) {
      if (f && (j === 0 || !hi[j - 1])) runs.push({ a: j, b: j });
      if (f) runs[runs.length - 1].b = j;
    });
    var minN = Math.max(1, Math.round(opt.minRun * 1000 / sp.step_m));
    runs = runs.filter(function (r) { return r.b - r.a + 1 >= minN; });
    var half = sp.step_m / 2000;
    var preds = runs.map(function (r) {
      if (opt.rule === 'start') return { s: S[r.a] - half, end: S[r.b], k: r.a, edge: r.a === 0 };
      if (opt.rule === 'end') return { s: S[r.b] + half, end: S[r.b] + half, k: r.b, edge: r.b === n - 1 };
      var best = r.a; for (var j = r.a; j <= r.b; j++) if ((sd[j] || 0) > (sd[best] || 0)) best = j;
      return { s: S[best], end: S[best], k: best, edge: false };
    });
    // For a run cut by the window edge the predicted point is unknown; keep its span
    // so the status line can say the pour point is inside it.
    preds.forEach(function (q, idx) { if (q.edge) { q.s = S[runs[idx].a]; q.end = S[runs[idx].b]; } });
    return { S: S, sd: sd, la: la, NO: NO, runs: runs, preds: preds, others: [], hi: hi };
  }
  // The outlets ranked by spill x lake area (the candidate table). With the basin
  // rule and no outlet at all, the best local peaks instead, marked weak.
  function rankedOutlets(d, Q, key, detect) {
    var sd = d.spill.depth[key], la = (d.spill.lake_km2 || {})[key] || [], NO = d.spill.no_escape;
    var out = Q.preds.concat(Q.others || []).map(function (o) {
      var v = sd[o.k]; return { k: o.k, s: o.s, spill: v, area: o.area, vol: (v || 0) * (o.area || 0), predicted: Q.preds.indexOf(o) >= 0 };
    }).sort(function (a, b) { return b.vol - a.vol; });
    if (out.length || detect !== 'basin') return out;
    var score = sd.map(function (v, j) { return v == null || v === NO || la[j] == null ? 0 : v * la[j]; });
    var peaks = [];
    score.forEach(function (v, j) { if (v > 0 && v >= (score[j - 1] || 0) && v > (score[j + 1] || 0)) peaks.push(j); });
    return peaks.sort(function (a, b) { return score[b] - score[a]; }).slice(0, 5).map(function (j) {
      return { k: j, s: d.s_km[d.spill.i[j]], spill: sd[j], area: la[j], vol: score[j], predicted: false, weak: true };
    });
  }

  // ---------------------------------------------------------------- the lake on the map
  // Fill from just upstream of a plug of radius rM metres at river station kStation
  // (of nStations) through every cell below `level` (4-connected), never entering the
  // plug disc. G: {w, h, z (elevations, row-major), rc ([row, col] per station), g.res_m}.
  // Seeds: the nearest stations at least rM + 300 m from the plug centre in a straight
  // line, as the pipeline does. Returns the mask, its size and volume, and whether it
  // reached the river just downstream (the water gets around the plug) or the grid edge.
  // The returned mask is the grid's own buffer, reused by the next call on that grid
  // (allocating two grid-sized arrays per call cost more than the fill on large grids):
  // read it before flooding the same grid again. Only the last fill's box is cleared.
  function floodLake(G, kStation, nStations, rM, level) {
    var res = G.g.res_m, w = G.w, h = G.h, z = G.z, top = 0;
    if (!G._mask || G._mask.length !== w * h) { G._mask = new Uint8Array(w * h); G._stack = new Int32Array(w * h); G._box = null; }
    var mask = G._mask, stack = G._stack, lb = G._box;
    if (lb) for (var lr = lb[0]; lr <= lb[1]; lr++) mask.fill(0, lr * w + lb[2], lr * w + lb[3] + 1);
    var r0 = G.rc[kStation][0], c0 = G.rc[kStation][1], rr = (rM / res) * (rM / res);
    var need = Math.pow((rM + 300) / res - 0.5, 2);   // half a cell of slack for rounding
    var far = function (i) { var a = G.rc[i][0] - r0, b = G.rc[i][1] - c0; return a * a + b * b >= need; };
    var ku = kStation - 1, kd = kStation + 1;
    while (ku > 0 && !far(ku)) ku--;
    while (kd < nStations - 1 && !far(kd)) kd++;
    if (ku < 0) ku = 0; if (kd >= nStations) kd = nStations - 1;
    var inPlug = function (row, col) { var a = row - r0, b = col - c0; return a * a + b * b <= rr; };
    var su = G.rc[ku], sdn = G.rc[kd], dr, dc;
    for (dr = -1; dr <= 1; dr++) for (dc = -1; dc <= 1; dc++) {
      var rr2 = su[0] + dr, cc2 = su[1] + dc;
      if (rr2 >= 0 && rr2 < h && cc2 >= 0 && cc2 < w && !inPlug(rr2, cc2)) { var q0 = rr2 * w + cc2; if (!mask[q0]) { mask[q0] = 1; stack[top++] = q0; } }
    }
    var cells = 0, vsum = 0, minZ = Infinity, edge = false, rmin = h, rmax = -1, cmin = w, cmax = -1;
    var push = function (n2) {
      if (mask[n2]) return;
      var nr = (n2 / w) | 0, nc = n2 - nr * w;
      if (z[n2] < level && !inPlug(nr, nc)) { mask[n2] = 1; stack[top++] = n2; }
    };
    while (top > 0) {
      var q = stack[--top], row = (q / w) | 0, col = q - row * w;
      cells++; if (z[q] < minZ) minZ = z[q]; if (z[q] < level) vsum += level - z[q];
      if (row < rmin) rmin = row; if (row > rmax) rmax = row; if (col < cmin) cmin = col; if (col > cmax) cmax = col;
      if (row === 0 || col === 0 || row === h - 1 || col === w - 1) edge = true;
      if (row > 0) push(q - w);
      if (row < h - 1) push(q + w);
      if (col > 0) push(q - 1);
      if (col < w - 1) push(q + 1);
    }
    var reached = false;
    for (dr = -1; dr <= 1 && !reached; dr++) for (dc = -1; dc <= 1; dc++) {
      var rr3 = sdn[0] + dr, cc3 = sdn[1] + dc;
      if (rr3 >= 0 && rr3 < h && cc3 >= 0 && cc3 < w && mask[rr3 * w + cc3]) { reached = true; break; }
    }
    G._box = rmax >= 0 ? [rmin, rmax, cmin, cmax] : null;
    return { mask: mask, cells: cells, vol: vsum * res * res / 1e9, minZ: minZ, reached: reached, edge: edge, box: [rmin, rmax, cmin, cmax] };
  }

  // The level a lake is shown and measured at: the highest of 0.5, 1 and 2 m below the
  // spill level that stays behind the plug on this grid (the spill level comes from the
  // flood test on finer, fractional terrain; on the page's whole-metre grid the water can
  // get around a little lower). If even 2 m below it gets around, the highest level that
  // holds, found by bisection. The pipeline (lakes.py, ogimage.py) uses the same rule.
  // Returns {above: metres above the bed, leaked: whether it took the bisection}.
  var HOLD_BELOW = [0.5, 1, 2];
  function heldLevel(G, kStation, nStations, rM, bed, spill) {
    for (var b = 0; b < HOLD_BELOW.length; b++) {
      var above = Math.max(0, spill - HOLD_BELOW[b]);
      if (!floodLake(G, kStation, nStations, rM, bed + above).reached) return { above: above, leaked: false };
    }
    var lo = 0, hi = Math.max(0, spill - 2);
    for (var it = 0; it < 12; it++) {
      var mid = (lo + hi) / 2;
      if (floodLake(G, kStation, nStations, rM, bed + mid).reached) hi = mid; else lo = mid;
    }
    return { above: Math.floor(lo * 10) / 10, leaked: true };      // down: still holds
  }

  // ---------------------------------------------------------------- picks and review
  // Same spot: within one spill test point (0.6 km), or both "the published pour point".
  function samePick(a, b) {
    if (a.source === PUB || b.source === PUB) return a.source === b.source;
    return Math.abs(a.s_km - b.s_km) < 0.6;
  }
  // A river's review status from its picks: none = not reviewed; only the published
  // pour point = confirmed; any other pick = corrected.
  function reviewOf(list) {
    if (!list || !list.length) return 'todo';
    return list.every(function (p) { return p.source === PUB; }) ? 'confirmed' : 'corrected';
  }

  // ---------------------------------------------------------------- links
  // The plug and the UI state a link can carry (see shareLink in profile.js).
  var LINK_KEYS = ['km', 'plug', 'lvl', 'x', 'map', 'list', 'area', 'rg', 'status', 'sort', 'lakes', 'h', 'u', 'mode', 'view', 'sea'];
  // A link to river `id` from the page at `href`, with state `st` (keys not in st are
  // removed; other parameters of the page, e.g. ?profiles=, are kept).
  function buildLink(href, id, st) {
    var u = new URL(href), q = u.searchParams;
    q.set('td', id);
    LINK_KEYS.forEach(function (k) { if (st && st[k] != null) q.set(k, st[k]); else q.delete(k); });
    return u.origin + u.pathname + '?' + q.toString().replace(/\+/g, '%20');
  }
  // A shared link's state for the open river:
  //   &km=<plug station>&plug=<radius m>&lvl=<water level above the bed, m>
  //   &x=<from>,<to>   the profile zoomed to that stretch (km)
  //   &map=close       the lake's close-up;  &map=<lon>,<lat>,<zoom>  a locked map view
  // null when the link carries none of it.
  function parseLink(search) {
    var q = new URLSearchParams(search), num = function (k) { var v = q.get(k); return v == null || v === '' || isNaN(+v) ? null : +v; };
    var nums = function (k, n) { var a = (q.get(k) || '').split(',').map(Number); return a.length === n && a.every(isFinite) ? a : null; };
    var st = { km: num('km'), plug: num('plug'), lvl: num('lvl'), x: nums('x', 2), map: q.get('map') === 'close' ? 'close' : nums('map', 3) };
    return st.km != null || st.x || st.map ? st : null;
  }
  // The share page for a map link: <base>r/<f>.html with the link's parameters but td
  // (the page adds it), resolved against the page address `href`.
  function shareUrlFor(link, f, base, href) {
    var q = new URL(link).searchParams; q.delete('td');
    var s = q.toString().replace(/\+/g, '%20');
    return new URL(base + 'r/' + f + '.html', href).href + (s ? '?' + s : '');
  }

  // ---------------------------------------------------------------- the river list
  // Search ignores case and how an id's parts are separated: "60443230-711-1",
  // "60443230 711 1" and "poss_td_60443230_711_1" all find "Poss TD - 60443230 - 711 - 1".
  function searchText(t) { return t.toLowerCase().replace(/[\s_-]+/g, '-'); }

  // Lakes (lakes.json): each river's top candidates ("c") and published pour point ("p")
  // with spill depth d (m), lake area a (km²), volume v (km³) and quality flags.
  var LAKE_SORT = { la: 'a', ld: 'd', lv: 'v' };
  var LAKE_FLAG = {
    e: ['open', 'The lake never closes, or reaches the edge of the terrain searched: area, depth and volume are at least what is shown'],
    w: ['reservoir', 'The river just upstream crosses an existing lake or reservoir, and Copernicus records only its water surface: depth and volume are measured from that surface, so the real ones are larger. The area is fine'],
    s: ['shallow', 'Under 15 m deep: depth and volume are within the noise of a surface model (forest canopy, buildings). The area is fine'],
    c: ['coarse', 'Measured on a coarse grid (90 m cells or more): all three numbers are rough, depth ±10–30 m'],
    x: ['leaks', 'On the page\'s terrain the lake gets around the plug: the volume is at the highest level that holds, so at least what is shown'],
    g: ['terrain gap', 'The search area includes terrain Copernicus withholds (Armenia, Azerbaijan), which reads as sea: water may seem to escape there, so the spill level, area, depth and volume may all be too low'],
  };
  // Per number: flags that make it only a minimum (≥), or rough (~).
  var LAKE_MIN = { a: /[eg]/, d: /[ewg]/, v: /[ewxg]/ }, LAKE_ROUGH = { a: /c/, d: /[sc]/, v: /[sc]/ };
  // A river's biggest lake by the sorted number (candidates and the published one).
  function bestLake(r, sort) {
    if (!r.lakes) return null;
    var key = LAKE_SORT[sort], best = null;
    r.lakes.c.concat(r.lakes.p ? [Object.assign({ pub: true }, r.lakes.p)] : []).forEach(function (l) {
      if (l[key] == null) return;
      if (!best || l[key] > best[key]) best = l;
    });
    return best;
  }
  // The list row's two lake cells: [the sorted number, the line with the others and flags].
  function lakeCells(l, sort) {
    var mark = function (k, s) {
      var q = LAKE_MIN[k].test(l.f) ? '≥' : LAKE_ROUGH[k].test(l.f) ? '~' : '';
      return q ? '<span class="est" data-tip="' + (q === '≥' ? 'At least this: see the flags' : 'Rough: see the flags') + '">' + q + s + '</span>' : s;
    };
    var parts = { a: mark('a', fmtN(l.a) + ' km²'), d: l.d == null ? '' : mark('d', l.d + ' m deep'), v: l.v == null ? '' : mark('v', fmtN(l.v) + ' km³') }, key = LAKE_SORT[sort];
    var rest = ['a', 'd', 'v'].filter(function (k) { return k !== key && parts[k]; }).map(function (k) { return parts[k]; });
    var flags = l.f.split('').map(function (f) { var t = LAKE_FLAG[f]; return t ? '<span class="fl" title="' + esc(t[1]) + '">' + t[0] + '</span>' : ''; }).join('');
    return ['<span class="lk" title="' + (l.pub ? 'At the published pour point' : 'Candidate pour point') + ' at km ' + l.km + '">' + parts[key] + '</span>',
      '<span class="lk2">' + (l.pub ? 'published, ' : '') + 'km ' + l.km + ' · ' + rest.join(' · ') + flags + '</span>'];
  }

  // ---------------------------------------------------------------- regions
  // A region's shape in a link (rg=): its corners in thousandths of a degree (~100 m),
  // lon,lat of the first, then each next one as the change from the one before.
  function encodePoly(poly) {
    var out = [], px = 0, py = 0;
    poly.forEach(function (c) { var x = Math.round(c[0] * 1000), y = Math.round(c[1] * 1000); out.push(x - px, y - py); px = x; py = y; });
    return out.join(',');
  }
  function decodePoly(s) {
    var v = String(s).split(',').map(Number), poly = [], x = 0, y = 0;
    if (v.length < 6 || v.length % 2 || v.some(function (n) { return !isFinite(n); })) return null;
    for (var i = 0; i < v.length; i += 2) { x += v[i]; y += v[i + 1]; poly.push([x / 1000, y / 1000]); }
    return poly;
  }
  function polyBox(poly) {
    var lons = poly.map(function (c) { return c[0]; }), lats = poly.map(function (c) { return c[1]; });
    return [Math.min.apply(null, lons), Math.min.apply(null, lats), Math.max.apply(null, lons), Math.max.apply(null, lats)];
  }
  function inBox(r, b) { return !!b && r.lon >= b[0] && r.lon <= b[2] && r.lat >= b[1] && r.lat <= b[3]; }
  function inPoly(r, ring) {   // ray casting on lon/lat
    var inside = false;
    for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      var xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
      if ((yi > r.lat) !== (yj > r.lat) && r.lon < (xj - xi) * (r.lat - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  function inRegion(r, g) { return !!g && inBox(r, g.bbox) && (!g.poly || inPoly(r, g.poly)); }

  return {
    PUB: PUB, niceTicks: niceTicks, nearestSpill: nearestSpill, bedAt: bedAt, riverName: riverName, fmtVol: fmtVol, fmtN: fmtN, esc: esc,
    autoPlug: autoPlug, isBasinOutlet: isBasinOutlet, spillSeries: spillSeries, rankedOutlets: rankedOutlets,
    floodLake: floodLake, HOLD_BELOW: HOLD_BELOW, heldLevel: heldLevel, samePick: samePick, reviewOf: reviewOf,
    LINK_KEYS: LINK_KEYS, buildLink: buildLink, parseLink: parseLink, shareUrlFor: shareUrlFor,
    searchText: searchText, LAKE_SORT: LAKE_SORT, LAKE_FLAG: LAKE_FLAG, LAKE_MIN: LAKE_MIN, LAKE_ROUGH: LAKE_ROUGH,
    bestLake: bestLake, lakeCells: lakeCells,
    encodePoly: encodePoly, decodePoly: decodePoly, polyBox: polyBox, inBox: inBox, inPoly: inPoly, inRegion: inRegion,
  };
}));
