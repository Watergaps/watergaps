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
  // river's length; each cross-section's heights from its reference z. Format 1 profiles
  // (s_km stored, heights absolute) pass through. Returns d, filled in.
  function expand(d) {
    if (!d.s_km) {
      var n = d.lon.length, step = d.station_m / 1000, len = d.summary && d.summary.len_km;
      d.s_km = d.lon.map(function (_, i) { return Math.round(i * step * 100) / 100; });
      if (n > 1 && len != null) d.s_km[n - 1] = len;
    }
    (d.xsec && d.xsec.rows || []).forEach(function (r) {
      if (r.z == null) return;
      var add = function (v) { return v == null ? null : v + r.z; };
      r.l = r.l.map(add); r.r = r.r.map(add); delete r.z;
    });
    return d;
  }

  // ---------------------------------------------------------------- TDs on a river
  // A profile's td block (tds.py): reaches [{id, from, to, pp, method}] in km from the source,
  // and per segment (seg_km long, from the source) its relative elevation and whether it is
  // transverse. Segment k (from 0) spans [k * seg_km, (k + 1) * seg_km].
  function segments(td, lenKm) {
    if (!td || !td.rel) return [];
    var out = [];
    td.rel.forEach(function (rel, k) {
      var a = k * td.seg_km, b = Math.min((k + 1) * td.seg_km, lenKm == null ? Infinity : lenKm);
      if (a < b) out.push({ k: k + 1, from: a, to: b, rel: rel, tr: !!td.tr[k] });
    });
    return out;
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
  var LINK_KEYS = ['river', 'sea', 'x', 'list', 'area', 'rg', 'sort', 'h', 'u'];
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
  // What a link asks of the river it opens: {x: [from, to] or null, sea: m asl or null}
  // (below 0 for a river that ends below today's sea level; kept within -500 m, the
  // lowest land, and SEA_MAX, above the highest).
  var SEA_MAX = 9000;
  function parseLink(search) {
    var q = new URLSearchParams(search), x = (q.get('x') || '').split(',').map(Number);
    var sea = q.get('sea') == null || q.get('sea') === '' ? NaN : +q.get('sea');
    return { x: x.length === 2 && x.every(isFinite) && x[1] > x[0] ? x : null,
             sea: isFinite(sea) ? Math.max(-500, Math.min(SEA_MAX, sea)) : null };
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

  return {
    niceTicks: niceTicks, riverName: riverName, esc: esc, expand: expand, LINK_KEYS: LINK_KEYS, riverLink: riverLink,
    parseLink: parseLink, viewFor: viewFor, SEA_MAX: SEA_MAX, slug: slug,
    segments: segments, segmentAt: segmentAt, reachAt: reachAt, tdName: tdName, placeLabels: placeLabels,
    searchText: searchText, seaTop: seaTop, seaFloor: seaFloor,
    encodePoly: encodePoly, decodePoly: decodePoly, polyBox: polyBox, inBox: inBox, inPoly: inPoly, inRegion: inRegion,
    viewBox: viewBox, inView: inView, nameRank: nameRank,
  };
}));
