/* River profiles: the pure logic behind profile.js (no page, map or storage), so it can
 * be unit-tested in Node (tests/js). Loaded before profile.js as window.WGPCore;
 * `require('./wgp-core.js')` in Node.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WGPCore = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------------------------------------------------------------- chart helpers
  function niceTicks(a, b, count) {
    var span = b - a; if (!(span > 0)) return [a];
    var step0 = span / count, mag = Math.pow(10, Math.floor(Math.log10(step0)));
    var step = [1, 2, 2.5, 5, 10].map(function (m) { return m * mag; }).find(function (s) { return s >= step0; });
    var out = []; for (var t = Math.ceil(a / step) * step; t <= b + 1e-9; t += step) out.push(+t.toFixed(6)); return out;
  }
  function riverName(name, osm, main) { return name || osm || (main ? 'Tributary of the ' + main : 'Unnamed river'); }
  function esc(t) { return String(t).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  // ---------------------------------------------------------------- profiles
  // A profile as the page draws it, from the compact form the pipeline writes (format 2):
  // s_km (km from the source) from the even station spacing, the last station at the
  // river's length. Format 1 profiles (s_km stored) pass through. Returns d, filled in.
  function expand(d) {
    if (!d.s_km) {
      var n = d.lon.length, step = d.station_m / 1000, len = d.summary && d.summary.len_km;
      d.s_km = d.lon.map(function (_, i) { return Math.round(i * step * 100) / 100; });
      if (n > 1 && len != null) d.s_km[n - 1] = len;
    }
    if (d.kind === 'river' && d.bed && !d.bed_raw) {     // a river's bed as drawn: smoothed (bed_raw: the DEM's)
      d.bed_raw = d.bed;
      d.bed = smoothBed(d.bed, d.station_m);
    }
    return d;
  }

  // ---------------------------------------------------------------- the river bed, smoothed
  // The DEM errs high in a river bed (trees, bridges, buildings, gorges narrower than its
  // cells), so the raw bed has spikes, and a river never runs uphill. The bed as drawn is the
  // never-rising line closest to the raw one in the SMOOTH_Q-quantile sense (pool adjacent
  // violators, each pool at the quantile of its values: a narrow spike sits above its pool's
  // quantile and is ignored, and a single low pit can't drag the rest down as a running
  // minimum would), then a Gaussian of SMOOTH_SIGMA_M (an average of a never-rising line never
  // rises, so no bump comes back). ~1 ms for a 3,000-station river on a 6x-throttled CPU.
  var SMOOTH_Q = 0.25, SMOOTH_SIGMA_M = 500;
  function quantileOf(sorted, q) {
    var p = (sorted.length - 1) * q, i = Math.floor(p), f = p - i;
    return i + 1 < sorted.length ? sorted[i] * (1 - f) + sorted[i + 1] * f : sorted[i];
  }
  function mergeSorted(a, b) {
    var o = new Array(a.length + b.length), i = 0, j = 0, k = 0;
    while (i < a.length && j < b.length) o[k++] = a[i] <= b[j] ? a[i++] : b[j++];
    while (i < a.length) o[k++] = a[i++];
    while (j < b.length) o[k++] = b[j++];
    return o;
  }
  // The never-rising fit of z (null: no data; filled from the neighbours), source -> mouth.
  function fallingFit(z, q) {
    if (q == null) q = SMOOTH_Q;
    var idx = [], pools = [];
    z.forEach(function (v, i) {
      if (v == null || !isFinite(v)) return;
      idx.push(i); pools.push({ s: [v], fit: v });
      while (pools.length > 1 && pools[pools.length - 1].fit > pools[pools.length - 2].fit) {
        var b = pools.pop(), a = pools[pools.length - 1];
        a.s = mergeSorted(a.s, b.s); a.fit = quantileOf(a.s, q);
      }
    });
    var fit = []; pools.forEach(function (p) { for (var k = 0; k < p.s.length; k++) fit.push(p.fit); });
    var out = new Array(z.length), j = 0;
    for (var i = 0; i < z.length; i++) {
      if (!idx.length) { out[i] = null; continue; }
      while (j + 1 < idx.length && idx[j + 1] <= i) j++;
      if (i <= idx[0]) out[i] = fit[0];
      else if (j + 1 >= idx.length) out[i] = fit[fit.length - 1];
      else out[i] = fit[j] + (fit[j + 1] - fit[j]) * (i - idx[j]) / (idx[j + 1] - idx[j]);
    }
    return out;
  }
  // fallingFit, then the Gaussian; where the raw bed has no data, none (a mouth over open water)
  function smoothBed(bed, stationM, q, sigmaM) {
    var f = fallingFit(bed, q), sig = (sigmaM == null ? SMOOTH_SIGMA_M : sigmaM) / stationM, n = f.length, o = f;
    if (sig >= 0.3 && n) {
      var r = Math.ceil(4 * sig), w = [], ws = 0, k;
      for (k = -r; k <= r; k++) { w.push(Math.exp(-k * k / (2 * sig * sig))); ws += w[w.length - 1]; }
      o = new Array(n);
      for (var i = 0; i < n; i++) {
        var t = 0; for (k = -r; k <= r; k++) t += w[k + r] * f[Math.min(n - 1, Math.max(0, i + k))];
        o[i] = t / ws;
      }
    }
    return o.map(function (v, i) { return bed[i] == null || v == null ? null : Math.round(v * 10) / 10; });
  }

  // ---------------------------------------------------------------- TDs on a river
  // A profile's td block (tds.py): reaches [{id, from, to, pp, method}] in km from the source,
  // and per segment (seg_km long, from the source) its relative elevation and whether it is
  // transverse. Segment k (from 0) spans [k * seg_km, (k + 1) * seg_km].
  function segments(td, lenKm) {
    if (!td || !td.rel) return [];
    var out = [];
    var E = td.seg_edges;   // a traced river: each segment's ends on it (else seg_km apart, from the source)
    td.rel.forEach(function (rel, k) {
      var a = E ? E[k] : k * td.seg_km, b = Math.min(E ? E[k + 1] : (k + 1) * td.seg_km, lenKm == null ? Infinity : lenKm);
      if (a < b) out.push({ k: k + 1, from: a, to: b, rel: rel, tr: !!td.tr[k] });
    });
    return out;
  }
  // The line of the land around the river: per segment with a relative elevation, the median
  // of the river bed along it (so a spike in the bed doesn't bend the line) plus the dataset's
  // relative elevation, at the segment's middle: {s, z, from, to} (z null: no value there).
  // Deliberately on our bed, not the dataset's own segment elevation: that is HydroSHEDS
  // (~450 m cells), far too coarse for a river bed. Only the relative elevation is the dataset's.
  function landLine(d) {
    var S = d.s_km, B = d.bed;
    if (!hasRel(d.td) && d.swath && d.swath.z) {
      // ours (pipeline swath.py), for rivers the dataset has no relative elevation for: the
      // average ground itself, every step_km from the source (the last at the river's end)
      var st = d.swath.step_km || 1, len = d.summary && d.summary.len_km, n = d.swath.z.length;
      return d.swath.z.map(function (z, k) {
        var sk = k === n - 1 && len != null ? len : k * st;
        return { s: sk, z: z, from: Math.max(0, sk - st / 2), to: sk + st / 2, ours: true };
      });
    }
    var near = function (s) { var lo = 0, hi = S.length - 1; while (hi - lo > 1) { var m = (lo + hi) >> 1; if (S[m] < s) lo = m; else hi = m; } return (s - S[lo] < S[hi] - s) ? lo : hi; };
    return segments(d.td, d.summary && d.summary.len_km).map(function (g) {
      var q = { s: (g.from + g.to) / 2, z: null, from: g.from, to: g.to }, v = [];
      if (g.rel == null || !S || !S.length) return q;
      for (var j = near(g.from), b = near(g.to); j <= b; j++) if (B[j] != null) v.push(B[j]);
      if (!v.length) return q;
      v.sort(function (p, r) { return p - r; });
      q.z = v[v.length >> 1] + g.rel;
      return q;
    });
  }
  function hasRel(td) { return !!(td && td.rel && td.rel.some(function (v) { return v != null; })); }
  // Is there a swath line, and whose: 'dataset' (Lee 2026's relative elevation), 'ours'
  // (computed, where the dataset has none), or null.
  function swathSource(d) { return hasRel(d && d.td) ? 'dataset' : d && d.swath && d.swath.z && d.swath.z.some(function (v) { return v != null; }) ? 'ours' : null; }
  // Our swath line's height at km s (between its points), or null.
  function swathAt(d, s) {
    if (swathSource(d) !== 'ours') return null;
    var L = landLine(d);
    for (var k = 1; k < L.length; k++) {
      var a = L[k - 1], b = L[k];
      if (a.s <= s && s <= b.s) return a.z == null || b.z == null ? null : a.z + (b.z - a.z) * (s - a.s) / (b.s - a.s || 1);
    }
    return null;
  }
  // The relative elevation as bars, the dataset's own segments: [{k (1-based), from, to (km),
  // rel (m, null: none), tr (transverse or not)}]. None for rivers it has no values for.
  function relBars(d) {
    var len = d.summary && d.summary.len_km;
    if (hasRel(d.td)) return segments(d.td, len).map(function (g) { return { k: g.k, from: g.from, to: g.to, rel: g.rel, tr: g.tr }; });
    return [];   // the dataset has none (rivers under ~200 km): no bars
  }
  // The bar at km s (or null).
  function relAt(bars, s) {
    for (var k = 0; k < bars.length; k++) if (bars[k].from <= s && s <= bars[k].to) return bars[k];
    return null;
  }
  // The sea-level slider's top: the highest of the river bed (the pipeline's summary.top) and
  // the land-around line.
  function landTop(d) {
    var top = d.summary && d.summary.top != null ? d.summary.top : 0;
    if (d.bed_raw && d.bed) {                // a smoothed bed: its own top (the summary's is the raw bed's)
      top = 0; d.bed.forEach(function (v) { if (v != null && v > top) top = v; });
    }
    landLine(d).forEach(function (q) { if (q.z != null && q.z > top) top = q.z; });
    return top;
  }
  function segmentAt(td, km, lenKm) {
    return segments(td, lenKm).find(function (s) { return km >= s.from && km <= s.to; }) || null;
  }
  function reachAt(td, km, slackKm) {
    var e = slackKm || 0;
    return (td && td.reaches || []).find(function (r) { return km >= r.from - e && km <= r.to + e; }) || null;
  }
  // "70814357 - 18 - 15 - Poss TD" (or "Poss TD - 70814357 - 18 - 15") -> "70814357 - 18 - 15"
  function tdName(id) { return String(id).replace(/\s*-\s*Poss TD\s*$/i, '').replace(/^\s*Poss TD\s*-\s*/i, ''); }
  // Labels for the TD reaches above the profile, left to right: each centred on its reach
  // (x: the reach's middle in px), in the first of `rows` rows where it clears the labels
  // already there by `gap` px; the full name if it fits somewhere, else the short one, else
  // none (the hover tip still names it). items: [{x, full, short}], width(text) -> px.
  function placeLabels(items, width, rows, gap, lo, hi) {
    var ends = [], out = [];
    for (var r = 0; r < rows; r++) ends.push(-Infinity);
    items.slice().sort(function (a, b) { return a.x - b.x; }).forEach(function (it) {
      [it.full, it.short].some(function (text) {
        var w = width(text), a = Math.max(lo, Math.min(hi - w, it.x - w / 2));
        for (var r = 0; r < rows; r++) if (a >= ends[r] + gap) { ends[r] = a + w; out.push({ text: text, x: a, row: r, item: it }); return true; }
        return false;
      });
    });
    return out;
  }

  // ---------------------------------------------------------------- links
  // ?river=<STREAM_INDEX_NO> opens that river. The rest of the state a link can carry:
  //   &sea=<m>  the sea level   &x=<from>,<to>  the profile zoomed to that stretch (km)
  //   &list=1  the river list open (&area=, &rg=, &sort=)   &h=<tray height px>   &u=ft
  //   &ab=a|b  the profile's layout (A: one chart, two axes; B: two charts)
  var LINK_KEYS = ['river', 'sea', 'x', 'list', 'area', 'rg', 'sort', 'h', 'u', 'td', 'ab'];
  // A link to river `id` (none: the map alone) from the page at `href`, with state `st`
  // (keys not in st are removed; other parameters, e.g. ?rivers=, are kept).
  function riverLink(href, id, st) {
    var u = new URL(href), q = u.searchParams;
    LINK_KEYS.forEach(function (k) { q.delete(k); });
    if (id) q.set('river', id);
    LINK_KEYS.forEach(function (k) { if (k !== 'river' && st && st[k] != null) q.set(k, st[k]); });
    var s = q.toString().replace(/\+/g, '%20');
    return u.origin + u.pathname + (s ? '?' + s : '');
  }
  // A river's profile file: rivers/<slug>.json, named as the pipeline names it
  // (rivers.slug: "70598017 - 1" -> "r_70598017_1").
  function slug(id) { return 'r_' + String(id).replace(/\s+/g, '').split('-').filter(Boolean).join('_'); }
  // What a link asks of the river it opens: {x: [from, to] or null, sea: m asl or null, td: a TD id or null}
  // (below 0 for a river that ends below today's sea level; kept within -500 m, the
  // lowest land, and SEA_MAX, above the highest).
  var SEA_MAX = 9000;
  function parseLink(search) {
    var q = new URLSearchParams(search), x = (q.get('x') || '').split(',').map(Number);
    var sea = q.get('sea') == null || q.get('sea') === '' ? NaN : +q.get('sea');
    return { x: x.length === 2 && x.every(isFinite) && x[1] > x[0] ? x : null,
             sea: isFinite(sea) ? Math.max(-500, Math.min(SEA_MAX, sea)) : null,
             td: q.get('td') || null };
  }
  // The stretch of the profile to show: a link's zoom (x) within the river, else all of it
  // (a zoom outside the river, e.g. after the data changed, shows the whole river).
  function viewFor(sKm, x) {
    var all = [sKm[0], sKm[sKm.length - 1]];
    if (!x) return all;
    var v = [Math.max(all[0], x[0]), Math.min(all[1], x[1])];
    return v[1] - v[0] > 0.01 ? v : all;
  }

  // ---------------------------------------------------------------- the river list
  // Search ignores case and how an id's parts are separated: "70598017-1" and
  // "70598017 1" both find "70598017 - 1".
  function searchText(t) { return t.toLowerCase().replace(/[\s_-]+/g, '-'); }
  // The sea-level slider's top: a little above the highest ground along a river (its
  // summary.top), rounded up to 10 m (50 m above 500 m, 100 m above 2,000 m).
  function seaTop(top) {
    var m = Math.max(0, top || 0) * 1.05 + 20, u = m > 2000 ? 100 : m > 500 ? 50 : 10;
    return Math.ceil(m / u) * u;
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
  // The map view as lon/lat [west, south, east, north] from its corners (any longitudes, e.g.
  // after panning round the world): west > east when it spans the antimeridian; null: the
  // whole world across.
  function viewBox(w, s, e, n) {
    if (e - w >= 360) return [-180, s, 180, n];
    var wrap = function (x) { return ((x + 180) % 360 + 360) % 360 - 180; };
    return [wrap(w), s, wrap(e), n];
  }
  // Whether river r crosses the view: its extent (bb, else its midpoint) overlaps it.
  function inView(r, v) {
    if (!v) return true;
    var b = r.bb || [r.lon, r.lat, r.lon, r.lat];
    if (b[1] > v[3] || b[3] < v[1]) return false;
    return v[0] <= v[2] ? b[0] <= v[2] && b[2] >= v[0] : b[2] >= v[0] || b[0] <= v[2];
  }
  // The name sort: named rivers A-Z, then the unnamed ("Tributary of the ..."), then those
  // known only by a number.
  function nameRank(title) { return /^\d+\s*-/.test(title) || title === 'Unnamed river' ? 2 : /^Tributary of /.test(title) ? 1 : 0; }

  // Where the sea level starts: today's (0), or the river's lowest point when that is below
  // it (a river ending in a closed basin below sea level), so nothing starts flooded.
  function seaFloor(bed) {
    var lo = 0;
    (bed || []).forEach(function (b) { if (b != null && b < lo) lo = b; });
    return Math.floor(lo);
  }

  // ---------------------------------------------------------------- lab: the lakes-era flood test
  // Lake profiles (one per TD, from `wgprofile rivers --lakes` or the older per-TD pipeline):
  // their own stations (s_km, lon, lat, bed) and the flood test along them (spill). Only the
  // hidden lab view uses these (profile.js, ?lab=1).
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
  function fmtVol(v) {
    if (v == null) return '–';
    if (v < 0.01) return (v * 1000).toFixed(v < 0.001 ? 2 : 1) + ' million m³';
    return (v < 10 ? v.toFixed(2) : Math.round(v).toLocaleString()) + ' km³';
  }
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
    // no elevation (the sea, as the pipeline marks it: -z_offset): the water runs off there
    var nod = G.g.z_offset != null ? -G.g.z_offset + 1 : -Infinity, sea = false;
    var cells = 0, vsum = 0, minZ = Infinity, edge = false, rmin = h, rmax = -1, cmin = w, cmax = -1;
    var push = function (n2) {
      if (mask[n2]) return;
      var nr = (n2 / w) | 0, nc = n2 - nr * w;
      if (z[n2] <= nod) { sea = true; return; }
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
    return { mask: mask, cells: cells, vol: vsum * res * res / 1e9, minZ: minZ, reached: reached, sea: sea, edge: edge, box: [rmin, rmax, cmin, cmax] };
  }

  // The level a lake is shown and measured at: the highest of 0.5, 1 and 2 m below the
  // spill level that stays behind the plug on this grid (the spill level comes from the
  // flood test on finer, fractional terrain; on the page's whole-metre grid the water can
  // get around a little lower). If even 2 m below it gets around, the highest level that
  // holds, found by bisection. The pipeline (lakes.py, ogimage.py) uses the same rule.
  // Returns {above: metres above the bed, leaked: whether it took the bisection}.
  var HOLD_BELOW = [0.5, 1, 2];
  // Water that reaches the sea (no elevation) runs off, as water that gets around the plug
  // does: both are leaks. sea: the level had to come down because of the sea.
  function heldLevel(G, kStation, nStations, rM, bed, spill) {
    var leak = function (r) { return r.reached || r.sea; }, sea = false;
    for (var b = 0; b < HOLD_BELOW.length; b++) {
      var above = Math.max(0, spill - HOLD_BELOW[b]), r0 = floodLake(G, kStation, nStations, rM, bed + above);
      if (!leak(r0)) return { above: above, leaked: false, sea: sea };
      sea = sea || r0.sea;
    }
    var lo = 0, hi = Math.max(0, spill - 2);
    for (var it = 0; it < 12; it++) {
      var mid = (lo + hi) / 2;
      if (leak(floodLake(G, kStation, nStations, rM, bed + mid))) hi = mid; else lo = mid;
    }
    return { above: Math.floor(lo * 10) / 10, leaked: true, sea: sea };      // down: still holds
  }

  // Where a lake profile's stations are on the open river: the river station index for each
  // of them. A lake profile cut from this river's own line lists them (river_i); an older one
  // (traced on its own) goes by the nearest river station to each of its points.
  function alignLake(L, river) {
    var n = L.lon.length, out = new Array(n);
    if (L.river === river.id && L.river_i && L.river_i.length === n) return L.river_i.map(function (i) { return Math.min(river.lon.length - 1, i); });
    var coslat = Math.cos((L.lat[0] || 0) * Math.PI / 180), R = river.lon.length;
    for (var i = 0; i < n; i++) {
      var best = 0, bd = Infinity;
      for (var k = 0; k < R; k++) {
        var dx = (river.lon[k] - L.lon[i]) * coslat, dy = river.lat[k] - L.lat[i], dd = dx * dx + dy * dy;
        if (dd < bd) { bd = dd; best = k; }
      }
      out[i] = best;
    }
    return out;
  }

  // ---------------------------------------------------------------- water above the river (lab)
  // The river's water line for "water above the river": the bed's lowest value within ±half km
  // of each station (a bridge or a spike in the elevation data doesn't lift it), then made to
  // fall all the way from the source (the closest such line, least squares: a wider spike, as
  // where the river line catches a canyon's rims, is averaged into a level stretch instead of
  // lifting the water there alone); null where no station within ±half km has a bed.
  function riverBase(bed, sKm, halfKm) {
    var lo = riverMin(bed, sKm, halfKm), v = [], w = [], at = [];   // pool adjacent violators
    for (var i = 0; i < lo.length; i++) {
      if (lo[i] == null) continue;
      v.push(lo[i]); w.push(1); at.push([i]);
      while (v.length > 1 && v[v.length - 2] < v[v.length - 1]) {
        var n = v.length, ww = w[n - 2] + w[n - 1];
        v[n - 2] = (v[n - 2] * w[n - 2] + v[n - 1] * w[n - 1]) / ww; w[n - 2] = ww;
        at[n - 2] = at[n - 2].concat(at[n - 1]); v.pop(); w.pop(); at.pop();
      }
    }
    var out = lo.slice();
    at.forEach(function (idx, k) { idx.forEach(function (j) { out[j] = v[k]; }); });
    return out;
  }
  function riverMin(bed, sKm, halfKm) {
    var n = bed.length, out = new Array(n), a = 0, b = 0, dq = [];
    halfKm = halfKm == null ? 0.5 : halfKm;
    for (var i = 0; i < n; i++) {
      while (b < n && sKm[b] <= sKm[i] + halfKm) {               // in: b
        if (bed[b] != null) { while (dq.length && bed[dq[dq.length - 1]] >= bed[b]) dq.pop(); dq.push(b); }
        b++;
      }
      while (sKm[a] < sKm[i] - halfKm) a++;                      // out: before a
      while (dq.length && dq[0] < a) dq.shift();
      out[i] = dq.length ? bed[dq[0]] : null;
    }
    return out;
  }
  // Points along the river to measure from, about every stepKm: each the middle station of its
  // stretch, with the stretch's lowest water line. xy(lon, lat) -> [x, y] (the map's metres).
  function riverAnchors(lon, lat, base, sKm, stepKm, xy) {
    var X = [], Y = [], Z = [], n = base.length, a = 0;
    while (a < n) {
      var b = a, z = Infinity;
      while (b < n && sKm[b] < sKm[a] + stepKm) { if (base[b] != null && base[b] < z) z = base[b]; b++; }
      if (z < Infinity) { var m = (a + b - 1) >> 1, p = xy(lon[m], lat[m]); X.push(p[0]); Y.push(p[1]); Z.push(z); }
      a = b;
    }
    return { x: X, y: Y, z: Z };
  }
  // Height above the river of each cell of a w×h grid (row 0 at the top; cell (r, c) centred at
  // x0 + (c + .5) res, y0 - (r + .5) res): its elevation minus the water line of the nearest
  // anchor, NaN farther than radius from every anchor (or with no elevation). Nearest by
  // straight distance, not along the drainage: a cell across a ridge still belongs to this
  // river. Blocks of 8×8 cells keep it fast: only anchors that can be nearest to some cell in
  // a block are tried for its cells.
  function aboveRiver(elev, w, h, x0, y0, res, A, radius) {
    var out = new Float32Array(w * h).fill(NaN), n = A.x.length, B = 8, half = B * res * Math.SQRT2 / 2;
    if (!n) return out;
    var r2 = radius * radius, cand = new Int32Array(n);
    for (var br = 0; br < h; br += B) for (var bc = 0; bc < w; bc += B) {
      var cx = x0 + (bc + B / 2) * res, cy = y0 - (br + B / 2) * res, dmin = Infinity, k, d;
      for (k = 0; k < n; k++) { d = Math.hypot(A.x[k] - cx, A.y[k] - cy); if (d < dmin) dmin = d; }
      if (dmin - half > radius) continue;
      var lim = dmin + 2 * half, m = 0;
      for (k = 0; k < n; k++) if (Math.hypot(A.x[k] - cx, A.y[k] - cy) <= lim) cand[m++] = k;
      for (var r = br; r < Math.min(h, br + B); r++) for (var c = bc; c < Math.min(w, bc + B); c++) {
        var q = r * w + c, z = elev[q]; if (!(z === z)) continue;
        var px = x0 + (c + 0.5) * res, py = y0 - (r + 0.5) * res, best = Infinity, zb = 0;
        for (var j = 0; j < m; j++) { k = cand[j]; var dx = A.x[k] - px, dy = A.y[k] - py; d = dx * dx + dy * dy; if (d < best) { best = d; zb = A.z[k]; } }
        if (best <= r2) out[q] = z - zb;
      }
    }
    return out;
  }

  return {
    niceTicks: niceTicks, riverName: riverName, esc: esc, expand: expand, LINK_KEYS: LINK_KEYS, riverLink: riverLink,
    parseLink: parseLink, viewFor: viewFor, SEA_MAX: SEA_MAX, slug: slug,
    smoothBed: smoothBed, fallingFit: fallingFit,
    segments: segments, landLine: landLine, swathSource: swathSource, swathAt: swathAt, relBars: relBars, relAt: relAt, landTop: landTop, segmentAt: segmentAt, reachAt: reachAt, tdName: tdName, placeLabels: placeLabels,
    searchText: searchText, seaTop: seaTop, seaFloor: seaFloor,
    encodePoly: encodePoly, decodePoly: decodePoly, polyBox: polyBox, inBox: inBox, inPoly: inPoly, inRegion: inRegion,
    viewBox: viewBox, inView: inView, nameRank: nameRank,
    nearestSpill: nearestSpill, bedAt: bedAt, fmtVol: fmtVol, autoPlug: autoPlug, isBasinOutlet: isBasinOutlet,
    spillSeries: spillSeries, rankedOutlets: rankedOutlets, floodLake: floodLake, heldLevel: heldLevel, alignLake: alignLake,
    riverBase: riverBase, riverAnchors: riverAnchors, aboveRiver: aboveRiver,
  };
}));
