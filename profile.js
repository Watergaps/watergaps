/* Elevation profiles for transverse drainages.
 *
 * Adds a "📈 Elevation profile" button to map popups for TDs that have a
 * precomputed profile, and draws it in a drawer along the bottom of the map:
 * the river bed, the land on each side, and where the land on BOTH sides
 * rises downstream ("apparently uphill"). Data comes from static JSON made by
 * tools/wgprofile. No libraries; needs the page's global `map` (OpenLayers).
 */
(function () {
  'use strict';

  // Where profiles live, first match wins:
  //   ?profiles=<url>                      explicit override, for testing
  //   tools/wgprofile/out/                 on localhost: the local pipeline output
  //   profiles/v1/ next to this page       a site that hosts its own profiles
  //   R2 bucket profiles/v1/               the published set
  var qp = new URLSearchParams(location.search).get('profiles');
  var LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  var R2 = 'https://pub-cd860c4a373e4093b459558baa5eb15f.r2.dev/profiles/v1/';
  var candidates = qp ? [qp] : LOCAL ? ['tools/wgprofile/out/'] : ['profiles/v1/', R2];
  candidates = candidates.map(function (b) { return /\/$/.test(b) ? b : b + '/'; });
  var BASE = candidates[0];

  var manifest = null;
  function loadManifest(i) {
    if (i >= candidates.length) return Promise.reject(new Error('no manifest found'));
    return fetch(candidates[i] + 'manifest.json', { cache: 'no-cache' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (m) { BASE = candidates[i]; manifest = m.profiles || {}; })
      .catch(function () { return loadManifest(i + 1); });
  }
  var manifestReady = loadManifest(0)
    .catch(function (e) { manifest = {}; console.warn('[profile] no profiles found in ' + candidates.join(', '), e); });

  // ------------------------------------------------------------ styles + DOM
  var css = `
  #wgp { position:absolute; left:0; right:0; bottom:0; height:min(46vh, 430px); min-height:300px; box-sizing:border-box; z-index:3000;
    background:#fff; border-top:1px solid #ccc; box-shadow:0 -2px 10px rgba(0,0,0,.15);
    font-family:'Segoe UI',Tahoma,Geneva,Verdana,sans-serif; color:#191919; display:none; flex-direction:column;
    --river:#257de0; --left:#6a4ce2; --right:#00b894; --rise:#f47230; --land:#d8cfbf;
    --grid:#e6e4df; --t2:#666; }
  #wgp.open { display:flex; }
  #wgp header { display:flex; align-items:center; gap:14px; padding:6px 12px; border-bottom:1px solid #eee; font-size:12px; flex-wrap:wrap; }
  #wgp header h2 { margin:0; font-size:14px; font-weight:600; }
  #wgp header .sub { color:var(--t2); font-size:11px; }
  #wgp header .sp { flex:1; }
  #wgp .seg { display:inline-flex; border:1px solid #ccc; border-radius:3px; overflow:hidden; }
  #wgp .seg button { border:0; background:#fff; padding:3px 8px; font-size:11px; cursor:pointer; color:#333; }
  #wgp .seg button.on { background:#444; color:#fff; }
  #wgp .x { border:0; background:transparent; font-size:16px; cursor:pointer; color:#888; }
  #wgp .x:hover { color:#222; }
  #wgp .body { flex:1; display:flex; min-height:0; }
  #wgp .main { flex:3; display:flex; flex-direction:column; min-width:0; min-height:0; position:relative; }
  #wgp .side { flex:1.1; display:flex; flex-direction:column; border-left:1px solid #eee; min-width:220px; min-height:0; }
  #wgp svg { display:block; width:100%; font-size:10.5px; user-select:none; min-height:0; }
  #wgp svg text { fill:var(--t2); }
  #wgp .grid line { stroke:var(--grid); }
  #wgp .cap { font-size:11px; color:var(--t2); padding:2px 10px; }
  #wgp .legend { display:flex; gap:12px; flex-wrap:wrap; font-size:11px; padding:2px 10px 4px; color:#333; }
  #wgp .tools { display:flex; align-items:center; gap:10px; font-size:11px; color:#333; padding:0 10px 2px; }
  #wgp .tools input[type=range] { width:140px; accent-color:#f47230; }
  #wgp .tools b { min-width:58px; display:inline-block; }
  #wgp .tools .sp { flex:1; }
  #wgp .tools.v2 { flex-wrap:wrap; row-gap:3px; }
  #wgp .tools.v2 input[type=range] { width:80px; }
  #wgp .tools.v2 b { min-width:36px; }
  #wgp .tools select { font-size:11px; }
  #wgp .tools label { white-space:nowrap; }
  #wgp .hide { display:none !important; }
  #wgp .tools button { border:1px solid #ccc; background:#fff; border-radius:3px; padding:2px 8px; font-size:11px; cursor:pointer; }
  #wgp .tools button:hover { background:#f2f2f2; }
  #wgp .legend i { display:inline-block; width:14px; height:9px; margin-right:4px; vertical-align:-1px; border-radius:2px; }
  #wgp .legend i.ln { height:2px; vertical-align:2px; }
  #wgp .tip { position:absolute; pointer-events:none; background:rgba(255,255,255,.97); border:1px solid #ccc;
    border-radius:3px; padding:6px 8px; font-size:11px; line-height:1.45; box-shadow:0 2px 6px rgba(0,0,0,.12); display:none; width:200px; }
  #wgp .tip .k { color:var(--t2); }
  #wgp .msg { padding:20px; color:var(--t2); font-size:12px; }
  .popup-actions { display:flex; gap:6px; margin:0 0 6px; }
  .popup-link-btn { flex:0 0 auto; background:#fff; color:#333; border:1px solid #bbb; border-radius:4px; padding:5px 8px;
    font-size:10.5px; font-weight:600; cursor:pointer; white-space:nowrap; }
  .popup-link-btn:hover { background:#f2f2f2; }
  .popup-link-input { width:100%; box-sizing:border-box; font-size:10.5px; margin:0 0 6px; padding:3px 4px; }
  .popup-profile-btn { flex:1; display:block; margin:0; background:#257de0; color:#fff !important; text-align:center;
    padding:5px 6px; border-radius:4px; font-size:10.5px; font-weight:600; cursor:pointer; text-decoration:none; border:0; width:100%; }
  .popup-profile-btn:hover { background:#1a64b8; }
  `;
  var style = document.createElement('style'); style.textContent = css; document.head.appendChild(style);

  var root = document.createElement('div'); root.id = 'wgp';
  root.innerHTML = `
    <header>
      <h2 id="wgp-title">Elevation profile</h2><span class="sub" id="wgp-sub"></span><span class="sp"></span>
      <span class="seg" id="wgp-algo" title="v1: our first algorithm (cross-lines). v2: the published circular-buffer method, with tuning controls">
        <button data-v="v1">v1 Cross-lines</button><button data-v="v2">v2 Circular buffers</button></span>
      <span class="seg" id="wgp-method" title="How the height of the land on each side is measured">
        <button data-v="pct" class="on">90th percentile</button><button data-v="crest">Ridge crest</button></span>
      <span class="seg" id="wgp-sides"><button data-v="1" class="on">Each side</button><button data-v="0">Lower side only</button></span>
      <span class="seg" id="wgp-units"><button data-v="m" class="on">m</button><button data-v="ft">ft</button></span>
      <button class="x" id="wgp-close" title="Close">✖</button>
    </header>
    <div class="body">
      <div class="main">
        <div class="legend" id="wgp-legend"></div>
        <div class="tools" id="wgp-tools-v1">
          <label for="wgp-thr">Orange where the lower side rises faster than</label>
          <input type="range" id="wgp-thr" min="0" max="20" step="0.5" value="1">
          <b id="wgp-thr-val">1 m/km</b><span id="wgp-runs" style="color:#666"></span>
          <span class="sp"></span>
          <button class="wgp-zoomout" title="Show the whole profile (or double-click the chart)" style="display:none">Zoom out</button>
        </div>
        <div class="tools v2 hide" id="wgp-tools-v2">
          <label title="Radius of the circle around each point (the published method uses 10 km, plus 5 km half-segments)">Circle
            <select id="wgp-rad"><option value="2500">2.5 km</option><option value="5000">5 km</option><option value="10000" selected>10 km</option></select></label>
          <span class="seg" id="wgp-half" title="Whole circle = published method. Lower half = the lower of the left and right half-circles, so one high valley wall can't trigger it">
            <button data-v="all" class="on">Whole circle</button><button data-v="lower">Lower half</button></span>
          <label title="Mean ground height in the circle minus the river (published threshold 100 m)"><input type="checkbox" id="wgp-use-ae" checked> AE &gt;
            <input type="range" id="wgp-th-ae" min="0" max="400" step="10" value="100"></label><b id="wgp-th-ae-v">100 m</b>
          <label title="Most common ground height in the circle minus the river (published threshold 50 m)"><input type="checkbox" id="wgp-use-me" checked> ME &gt;
            <input type="range" id="wgp-th-me" min="0" max="300" step="10" value="50"></label><b id="wgp-th-me-v">50 m</b>
          <label title="Mean slope in the circle (published threshold 12%)"><input type="checkbox" id="wgp-use-asp" checked> ASP &gt;
            <input type="range" id="wgp-th-asp" min="0" max="40" step="1" value="12"></label><b id="wgp-th-asp-v">12%</b>
          <label title="A point is flagged if the raw value or its moving average crosses a threshold">Moving avg
            <select id="wgp-ma"><option value="0">off</option><option value="5">±5 km</option><option value="10" selected>±10 km</option><option value="20">±20 km</option></select></label>
          <span id="wgp-flags" style="color:#666"></span>
          <span class="sp"></span>
          <button class="wgp-zoomout" title="Show the whole profile (or double-click the chart)" style="display:none">Zoom out</button>
        </div>
        <svg id="wgp-prof" style="flex:1"></svg>
        <div id="wgp-strip-v1" style="display:contents">
          <div class="cap">Valley width (wall to wall, where the ground is 30 m above the river)</div>
          <svg id="wgp-vw" style="height:44px;flex:none"></svg>
        </div>
        <div id="wgp-strip-v2" class="hide" style="display:contents">
          <div class="cap">Height above the river in the circle: mean (AE, solid) and most common (ME, dashed); orange lines = thresholds; hollow dots = published values</div>
          <svg id="wgp-ae" style="height:58px;flex:none"></svg>
          <div class="cap">Mean slope in the circle (ASP, %)</div>
          <svg id="wgp-asp" style="height:40px;flex:none"></svg>
        </div>
        <div class="tip" id="wgp-tip"></div>
      </div>
      <div class="side">
        <div class="cap" id="wgp-xs-title" style="padding-top:6px">Cross-section</div>
        <svg id="wgp-xs" style="flex:1"></svg>
        <div class="cap" id="wgp-foot" style="padding-bottom:6px"></div>
      </div>
    </div>`;
  (document.getElementById('map') || document.body).appendChild(root);

  // ------------------------------------------------------------ map layer
  var mapLayer = null, mapSrc = null;
  function ensureMapLayer() {
    if (mapLayer || typeof ol === 'undefined' || typeof map === 'undefined') return;
    mapSrc = new ol.source.Vector();
    mapLayer = new ol.layer.Vector({
      source: mapSrc, zIndex: 99990,
      style: function (f) {
        var k = f.wgpKind;  // kept off the feature's properties, which the popup lists
        if (k === 'river') return new ol.style.Style({ stroke: new ol.style.Stroke({ color: 'rgba(37,125,224,.9)', width: 5 }) });
        if (k === 'xs') return new ol.style.Style({ stroke: new ol.style.Stroke({ color: '#191919', width: 1.5, lineDash: [4, 3] }) });
        if (k === 'circle') return new ol.style.Style({ stroke: new ol.style.Stroke({ color: '#c4501a', width: 2 }), fill: new ol.style.Fill({ color: 'rgba(244,114,48,0.08)' }) });
        return new ol.style.Style({ image: new ol.style.Circle({ radius: 6, fill: new ol.style.Fill({ color: '#257de0' }), stroke: new ol.style.Stroke({ color: '#fff', width: 2 }) }) });
      }
    });
    map.addLayer(mapLayer);
  }

  // ------------------------------------------------------------ state
  var D = null, method = 'pct', sides = true, ft = false, view = null, thr = 1;
  // v2 (circular buffers) parameters. Defaults = the published method.
  var qAlgo = new URLSearchParams(location.search).get('algo');
  var algo = (qAlgo === 'v1' || qAlgo === 'v2') ? qAlgo : (localStorage.getItem('wgp-algo') || 'v1');
  var V2 = { rad: '10000', half: 'all', use: { ae: true, me: true, asp: true }, th: { ae: 100, me: 50, asp: 12 }, maKm: 10 };
  var trackCross = [];
  var NS = 'http://www.w3.org/2000/svg';
  function el(tag, attrs, parent) { var e = document.createElementNS(NS, tag); for (var k in attrs) e.setAttribute(k, attrs[k]); if (parent) parent.appendChild(e); return e; }
  function V(name) { return getComputedStyle(root).getPropertyValue(name).trim(); }
  function conv(m) { return ft ? m * 3.28084 : m; }
  function fmt(m) { return m == null ? '–' : Math.round(conv(m)).toLocaleString() + (ft ? ' ft' : ' m'); }
  function niceTicks(a, b, count) {
    var span = b - a; if (!(span > 0)) return [a];
    var step0 = span / count, mag = Math.pow(10, Math.floor(Math.log10(step0)));
    var step = [1, 2, 2.5, 5, 10].map(function (m) { return m * mag; }).find(function (s) { return s >= step0; });
    var out = []; for (var t = Math.ceil(a / step) * step; t <= b + 1e-9; t += step) out.push(+t.toFixed(6)); return out;
  }
  function nearestIdx(s) { var S = D.s_km, lo = 0, hi = S.length - 1; while (hi - lo > 1) { var m = (lo + hi) >> 1; if (S[m] < s) lo = m; else hi = m; } return (s - S[lo] < S[hi] - s) ? lo : hi; }

  // Trend of the both-sides envelope (m per km, + = rising downstream), 2 km smoothing.
  function grade(E) {
    var n = E.length, w = Math.max(1, Math.round(1000 / D.station_m)), sm = new Array(n), g = new Array(n);
    for (var i = 0; i < n; i++) { var s = 0, c = 0; for (var j = i - w; j <= i + w; j++) if (j >= 0 && j < n && E[j] != null) { s += E[j]; c++; } sm[i] = c ? s / c : null; }
    for (i = 0; i < n; i++) { var a = sm[Math.max(0, i - 1)], b = sm[Math.min(n - 1, i + 1)], dk = D.s_km[Math.min(n - 1, i + 1)] - D.s_km[Math.max(0, i - 1)]; g[i] = (a != null && b != null && dk > 0) ? (b - a) / dk : 0; }
    return g;
  }

  // ------------------------------------------------------------ open/close
  var seq = 0, currentId = null;  // latest request wins if clicks outrun the network
  function open(id) {
    var entry = manifest && manifest[id];
    if (!entry) return;
    var my = ++seq; currentId = id;
    ensureMapLayer();
    root.classList.add('open');
    document.getElementById('wgp-title').textContent = 'Elevation profile';
    document.getElementById('wgp-sub').textContent = 'loading…';
    clearSvgs(); document.getElementById('wgp-tip').style.display = 'none';
    fetch(BASE + 'profiles/' + entry.f + '.json?h=' + entry.h).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status); return r.json();
    }).then(function (d) {
      if (my !== seq) return;
      D = d; view = [d.s_km[0], d.s_km[d.s_km.length - 1]];
      D._g = { pct: grade(d.methods.pct.envelope), crest: grade(d.methods.crest.envelope) };
      var m = d.meta || {}, osm = entry.osm_name;
      var name = m.RIVER_NAME || osm || (m.MAIN_RIV_NAME ? 'Tributary of the ' + m.MAIN_RIV_NAME : 'Unnamed river');
      var nameNote = (!m.RIVER_NAME && osm) ? ' · name from OpenStreetMap' : '';
      document.getElementById('wgp-title').textContent = name + ' — elevation profile';
      document.getElementById('wgp-sub').textContent = 'TD ' + d.id + nameNote + ' · ' + view[1].toFixed(0) + ' km shown, flowing left → right' +
        (d.clipped.up || d.clipped.down ? ' (of a ' + d.clipped.reach_km + ' km reach)' : '');
      document.getElementById('wgp-foot').innerHTML = 'Elevation: ' + d.dem + '. River line: the TD reach snapped to the valley floor in that elevation data. ' +
        'Black dots: watergaps.com checkpoints (' + (d.pp.dem || 'SRTM') + ' elevations). ' +
        'Drag on the chart to zoom, double-click to reset.';
      drawMapRiver(); requestAnimationFrame(function () { drawAll(); fitMap(); });
    }).catch(function (e) {
      if (my !== seq) return;
      document.getElementById('wgp-sub').textContent = '';
      document.getElementById('wgp-prof').innerHTML = '';
      root.querySelector('.main').insertAdjacentHTML('afterbegin', '<div class="msg">Could not load this profile (' + e.message + ').</div>');
    });
  }
  function close() {
    seq++; currentId = null;
    root.classList.remove('open'); if (mapSrc) mapSrc.clear(); hoverDot = hoverXs = null; D = null;
    var pop = document.getElementById('popup'); if (pop) pop.style.maxHeight = '';
  }

  // While the drawer is open, keep the map popup in the strip of map above it:
  // cap the popup's height to that strip, then pan the map up just enough that
  // the popup's bottom clears the drawer.
  function keepPopupAboveDrawer() {
    var pop = document.getElementById('popup');
    if (!pop || typeof overlay === 'undefined' || !overlay.getPosition() || !root.classList.contains('open')) return;
    var mapEl = map.getTargetElement(), mr = mapEl.getBoundingClientRect();
    var drawerTop = root.getBoundingClientRect().top - mr.top;   // in map pixels
    var margin = 12, minTop = 8;
    pop.style.maxHeight = Math.max(120, Math.min(260, drawerTop - minTop - 2 * margin)) + 'px';
    var pr = pop.getBoundingClientRect();
    var bottom = pr.bottom - mr.top, topY = pr.top - mr.top;
    var over = bottom - (drawerTop - margin);                   // > 0: popup runs under the drawer
    if (over <= 0) return;
    var dy = Math.min(over, topY - minTop);                     // never push its top off the map
    if (dy <= 0) return;
    var view = map.getView(), c = map.getPixelFromCoordinate(view.getCenter());
    view.animate({ center: map.getCoordinateFromPixel([c[0], c[1] + dy]), duration: 300 });
  }
  function clearSvgs() { ['wgp-prof', 'wgp-vw', 'wgp-xs', 'wgp-ae', 'wgp-asp'].forEach(function (k) { document.getElementById(k).innerHTML = ''; }); var m = root.querySelector('.msg'); if (m) m.remove(); }

  // Our map features carry the TD reach's attributes, so a click on them opens
  // the same info box as a click on the red TD reach line.
  function tdAttributes(id) {
    var props = null;
    if (typeof tdReachLayer !== 'undefined' && tdReachLayer) {
      tdReachLayer.getSource().getFeatures().some(function (f) {
        if (f.get('TD_INDEX_NO') === id) { props = f.getProperties(); return true; }
        return false;
      });
    }
    if (!props) { var pp = findPourPoint(id); props = pp ? pp.getProperties() : { TD_INDEX_NO: id }; }
    var out = {}; for (var k in props) if (k !== 'geometry') out[k] = props[k];
    return out;
  }
  function ourFeature(kind, geom) {
    var f = new ol.Feature(D ? tdAttributes(D.id) : {});
    if (geom) f.setGeometry(geom);
    f.wgpKind = kind;
    return f;
  }

  function drawMapRiver() {
    if (!mapSrc) return;
    mapSrc.clear(); hoverDot = hoverXs = hoverCircle = null;
    var coords = D.lon.map(function (lo, i) { return ol.proj.fromLonLat([lo, D.lat[i]]); });
    mapSrc.addFeature(ourFeature('river', new ol.geom.LineString(coords)));
  }
  function fitMap() {
    if (!mapSrc || typeof map === 'undefined') return;
    var a = nearestIdx(view[0]), b = nearestIdx(view[1]);
    var coords = []; for (var i = a; i <= b; i++) coords.push(ol.proj.fromLonLat([D.lon[i], D.lat[i]]));
    var ext = ol.extent.boundingExtent(coords);
    map.getView().fit(ext, { padding: [90, 320, root.clientHeight + 30, 60], duration: 400, maxZoom: 13,
                             callback: function () { requestAnimationFrame(keepPopupAboveDrawer); } });
  }
  var hoverDot = null, hoverXs = null;
  function mapHover(i, row) {
    if (!mapSrc) return;
    if (!hoverDot) { hoverDot = ourFeature('dot'); hoverXs = ourFeature('xs'); mapSrc.addFeature(hoverXs); mapSrc.addFeature(hoverDot); }
    hoverDot.setGeometry(new ol.geom.Point(ol.proj.fromLonLat([D.lon[i], D.lat[i]])));
    if (row) hoverXs.setGeometry(new ol.geom.LineString([ol.proj.fromLonLat(row.tip_l), ol.proj.fromLonLat(row.tip_r)]));
  }

  // ------------------------------------------------------------ drawing
  function drawAll() { applyAlgo(); drawProfile(); drawXs(D.pp.i); legend(); }

  function applyAlgo() {
    var v2 = algo === 'v2' && D && D.cpb;
    document.getElementById('wgp-tools-v1').classList.toggle('hide', !!v2);
    document.getElementById('wgp-tools-v2').classList.toggle('hide', !v2);
    document.getElementById('wgp-strip-v1').classList.toggle('hide', !!v2);
    document.getElementById('wgp-strip-v2').classList.toggle('hide', !v2);
    document.getElementById('wgp-method').classList.toggle('hide', !!v2);
    document.querySelectorAll('#wgp-algo button').forEach(function (b) { b.classList.toggle('on', b.dataset.v === (v2 ? 'v2' : 'v1')); });
  }

  function legend() {
    if (algo === 'v2' && D.cpb) {
      var it2 = [['--river', 'River bed'], ['--land', V2.half === 'lower' ? 'Mean ground in the lower half-circle' : 'Mean ground in the circle']];
      if (sides) it2.push(['--left', 'Left half-circle mean', 1], ['--right', 'Right half-circle mean', 1]);
      it2.push(['--rise', 'Flagged by the filter (TD candidate)']);
      document.getElementById('wgp-legend').innerHTML = it2.map(function (it) {
        return '<span><i class="' + (it[2] ? 'ln' : '') + '" style="background:' + V(it[0]) + '"></i>' + it[1] + '</span>';
      }).join('') + '<span><svg width="12" height="12" style="display:inline;width:12px;vertical-align:-2px"><circle cx="6" cy="6" r="4.5" fill="#fff" stroke="#191919" stroke-width="2"/></svg> Pour point</span>';
      return;
    }
    var items = [['--river', 'River bed'], ['--land', 'Land on the lower side']];
    if (sides) items.push(['--left', 'Left side (looking downstream)', 1], ['--right', 'Right side', 1]);
    items.push(['--rise', 'Lower side rising downstream: apparently uphill']);
    document.getElementById('wgp-legend').innerHTML = items.map(function (it) {
      return '<span><i class="' + (it[2] ? 'ln' : '') + '" style="background:' + V(it[0]) + '"></i>' + it[1] + '</span>';
    }).join('') + '<span><svg width="12" height="12" style="display:inline;width:12px;vertical-align:-2px"><circle cx="6" cy="6" r="4.5" fill="#fff" stroke="#191919" stroke-width="2"/></svg> Pour point</span>';
  }

  var X, Y, M = { l: 52, r: 44, t: 12, b: 20 }, W, H, i0, i1;
  function drawProfile() {
    if (algo === 'v2' && D.cpb) return drawProfileV2();
    var svg = document.getElementById('wgp-prof'); svg.innerHTML = '';
    W = svg.clientWidth; H = svg.clientHeight; if (W < 50 || H < 50) return;
    var S = D.s_km, BED = D.bed, MD = D.methods[method], L = MD.left, R = MD.right, E = MD.envelope, G = D._g[method];
    i0 = Math.max(0, nearestIdx(view[0]) - 1); i1 = Math.min(S.length - 1, nearestIdx(view[1]) + 1);
    var lo = Infinity, hi = -Infinity;
    for (var i = i0; i <= i1; i++) (sides ? [BED[i], L[i], R[i]] : [BED[i], E[i]]).forEach(function (v) { if (v != null) { lo = Math.min(lo, v); hi = Math.max(hi, v); } });
    var pad = (hi - lo) * 0.07 || 10; lo -= pad; hi += pad;
    X = function (s) { return M.l + (s - view[0]) / (view[1] - view[0]) * (W - M.l - M.r); };
    Y = function (v) { return M.t + (1 - (v - lo) / (hi - lo)) * (H - M.t - M.b); };
    var base = H - M.b;
    var g = el('g', { class: 'grid' }, svg);
    niceTicks(conv(lo), conv(hi), 5).forEach(function (t) {
      var yy = Y(ft ? t / 3.28084 : t);
      el('line', { x1: M.l, x2: W - M.r, y1: yy, y2: yy }, g);
      el('text', { x: M.l - 6, y: yy + 4, 'text-anchor': 'end' }, svg).textContent = t.toLocaleString();
    });
    el('text', { x: M.l - 6, y: M.t - 2, 'text-anchor': 'end' }, svg).textContent = ft ? 'ft' : 'm';
    niceTicks(view[0], view[1], 8).forEach(function (t) {
      el('text', { x: X(t), y: H - 5, 'text-anchor': 'middle' }, svg).textContent = t + ' km';
    });
    // Data is clipped to the plot area: when zoomed, the first/last point sits outside it.
    var defs = el('defs', {}, svg), cp = el('clipPath', { id: 'wgp-clip' }, defs);
    el('rect', { x: M.l, y: 0, width: Math.max(0, W - M.l - M.r), height: H }, cp);
    var plot = el('g', { 'clip-path': 'url(#wgp-clip)' }, svg);
    function line(arr) { var d = ''; for (var i = i0; i <= i1; i++) if (arr[i] != null) d += (d ? 'L' : 'M') + X(S[i]).toFixed(1) + ',' + Y(arr[i]).toFixed(1); return d; }
    function area(arr, fill) { el('path', { d: line(arr) + 'L' + X(S[i1]).toFixed(1) + ',' + base + 'L' + X(S[i0]).toFixed(1) + ',' + base + 'Z', fill: fill }, plot); }
    area(E, V('--land'));
    // rising stretches: band between the envelope and the river bed
    var run = null;
    function flush(end) {
      if (run == null) return; var d = '';
      for (var i = run; i <= end; i++) d += (d ? 'L' : 'M') + X(S[i]).toFixed(1) + ',' + Y(E[i]).toFixed(1);
      for (i = end; i >= run; i--) d += 'L' + X(S[i]).toFixed(1) + ',' + Y(Math.max(BED[i], lo)).toFixed(1);
      el('path', { d: d + 'Z', fill: V('--rise'), 'fill-opacity': 0.75 }, plot); run = null;
    }
    var nRuns = 0;
    for (i = i0; i <= i1; i++) {
      var rising = G[i] > thr && E[i] != null && BED[i] != null && E[i] > BED[i];
      if (rising && run == null) nRuns++;
      if (rising && run == null) run = i;
      if (!rising && run != null) flush(i - 1);
    }
    flush(i1);
    document.getElementById('wgp-runs').textContent = '· ' + nRuns + ' stretch' + (nRuns === 1 ? '' : 'es') + ' in view';
    var full = view[0] <= S[0] + 1e-6 && view[1] >= S[S.length - 1] - 1e-6;
    setZoomOut(full);
    area(BED, V('--river'));
    if (sides) {
      [[L, '--left', 'left'], [R, '--right', 'right']].forEach(function (s) {
        el('path', { d: line(s[0]), fill: 'none', stroke: V(s[1]), 'stroke-width': 1.5, 'stroke-linejoin': 'round' }, plot);
      });
      var yl = Y(L[i1]) + 4, yr = Y(R[i1]) + 4;
      if (Math.abs(yl - yr) < 12) { var mid = (yl + yr) / 2, up = L[i1] >= R[i1]; yl = mid + (up ? -6 : 6); yr = mid + (up ? 6 : -6); }
      el('text', { x: W - M.r + 4, y: yl, style: 'fill:#191919' }, svg).textContent = 'left';
      el('text', { x: W - M.r + 4, y: yr, style: 'fill:#191919' }, svg).textContent = 'right';
    }
    // watergaps.com checkpoints and the pour point
    D.checkpoints.forEach(function (c) {
      if (c.s_km < view[0] || c.s_km > view[1] || c.rel === 'PP') return;
      var k = nearestIdx(c.s_km);
      el('circle', { cx: X(c.s_km), cy: Y(BED[k]), r: 2.5, fill: '#191919' }, svg);
    });
    var p = D.pp;
    if (p.s_km >= view[0] && p.s_km <= view[1]) {
      var px = X(p.s_km);
      el('line', { x1: px, x2: px, y1: M.t, y2: base, stroke: '#666', 'stroke-dasharray': '3 3' }, svg);
      el('circle', { cx: px, cy: Y(BED[p.i]), r: 5.5, fill: '#fff', stroke: '#191919', 'stroke-width': 2 }, svg);
      var right = px < W - 120;
      el('text', { x: px + (right ? 6 : -6), y: M.t + 10, 'text-anchor': right ? 'start' : 'end', style: 'fill:#191919;font-weight:600' }, svg).textContent = 'Pour point';
    }
    drawWidth();
    hoverLayer(svg, base);
  }

  function drawWidth() {
    var vs = document.getElementById('wgp-vw'); vs.innerHTML = '';
    var h = vs.clientHeight, m = { t: 4, b: 4 }, base = h - m.b, VW = D.valley_width_m, hi = 0;
    for (var i = i0; i <= i1; i++) hi = Math.max(hi, VW[i] || 0);
    hi = Math.max(1000, Math.ceil(hi / 1000) * 1000);
    var fy = function (v) { return m.t + (1 - v / hi) * (base - m.t); };
    el('line', { x1: M.l, x2: W - M.r, y1: base, y2: base, stroke: V('--grid') }, vs);
    el('text', { x: M.l - 6, y: m.t + 9, 'text-anchor': 'end' }, vs).textContent = (hi / 1000) + ' km';
    el('text', { x: M.l - 6, y: base, 'text-anchor': 'end' }, vs).textContent = '0';
    var d = ''; for (i = i0; i <= i1; i++) if (VW[i] != null) d += (d ? 'L' : 'M') + X(D.s_km[i]).toFixed(1) + ',' + fy(VW[i]).toFixed(1);
    var cpv = el('clipPath', { id: 'wgp-clip-vw' }, el('defs', {}, vs));
    el('rect', { x: M.l, y: 0, width: Math.max(0, W - M.l - M.r), height: h }, cpv);
    var pv = el('g', { 'clip-path': 'url(#wgp-clip-vw)' }, vs);
    el('path', { d: d + 'L' + X(D.s_km[i1]) + ',' + base + 'L' + X(D.s_km[i0]) + ',' + base + 'Z', fill: V('--land') }, pv);
    el('path', { d: d, fill: 'none', stroke: V('--t2'), 'stroke-width': 1.2 }, pv);
    if (D.pp.s_km >= view[0] && D.pp.s_km <= view[1]) el('line', { x1: X(D.pp.s_km), x2: X(D.pp.s_km), y1: m.t, y2: base, stroke: '#666', 'stroke-dasharray': '3 3' }, vs);
    trackCross = [el('line', { y1: m.t, y2: base, stroke: '#191919', visibility: 'hidden' }, vs)];
  }

  function hoverLayer(svg, base) {
    var S = D.s_km, BED = D.bed, MD = D.methods[method], G = D._g[method], tip = document.getElementById('wgp-tip');
    var cross = el('line', { y1: M.t, y2: base, stroke: '#191919', visibility: 'hidden' }, svg);
    var dot = el('circle', { r: 4, fill: V('--river'), stroke: '#fff', 'stroke-width': 2, visibility: 'hidden' }, svg);
    var sel = el('rect', { y: M.t, height: base - M.t, fill: '#666', 'fill-opacity': 0.12, visibility: 'hidden' }, svg);
    var hit = el('rect', { x: M.l, y: M.t, width: Math.max(0, W - M.l - M.r), height: Math.max(0, base - M.t), fill: 'transparent', style: 'cursor:crosshair' }, svg);
    var drag = null;
    function sAt(px) { return view[0] + (px - M.l) / (W - M.l - M.r) * (view[1] - view[0]); }
    hit.addEventListener('mousemove', function (ev) {
      var r = svg.getBoundingClientRect(), px = ev.clientX - r.left, i = nearestIdx(sAt(px)), xx = X(S[i]);
      [cross].forEach(function (c) { c.setAttribute('x1', xx); c.setAttribute('x2', xx); c.setAttribute('visibility', 'visible'); });
      trackCross.forEach(function (c) { c.setAttribute('x1', xx); c.setAttribute('x2', xx); c.setAttribute('visibility', 'visible'); });
      dot.setAttribute('cx', xx); dot.setAttribute('cy', Y(BED[i])); dot.setAttribute('visibility', 'visible');
      var E = MD.envelope[i];
      tip.innerHTML = (algo === 'v2' && D.cpb) ? tipV2(i) : '<b>km ' + S[i].toFixed(1) + '</b>' + (Math.abs(S[i] - D.pp.s_km) < 0.15 ? ' · pour point' : '') + '<br>' +
        '<span class="k">River bed</span> ' + fmt(BED[i]) + '<br>' +
        '<span class="k">Left / right</span> ' + fmt(MD.left[i]) + ' / ' + fmt(MD.right[i]) + '<br>' +
        '<span class="k">Lower side above river</span> ' + fmt(E - BED[i]) + '<br>' +
        '<span class="k">Lower side trend</span> ' + (G[i] > 0 ? '+' : '') + G[i].toFixed(1) + ' m/km<br>' +
        '<span class="k">Valley width</span> ' + ((D.valley_width_m[i] || 0) / 1000).toFixed(2) + ' km';
      tip.style.display = 'block';
      var tx = px + 16 + 210 > W ? px - 216 : px + 16;
      tip.style.left = tx + 'px'; tip.style.top = (M.t + 24) + 'px';
      if (drag != null) { var a = Math.min(drag, px), b = Math.max(drag, px); sel.setAttribute('x', a); sel.setAttribute('width', b - a); sel.setAttribute('visibility', 'visible'); }
      var row = drawXs(i); mapHover(i, row);
      if (algo === 'v2' && D.cpb) mapCircle(cpbNearest(S[i]));
    });
    hit.addEventListener('mouseleave', function () { cross.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); tip.style.display = 'none'; trackCross.forEach(function (c) { c.setAttribute('visibility', 'hidden'); }); });
    hit.addEventListener('mousedown', function (ev) { drag = ev.clientX - svg.getBoundingClientRect().left; ev.preventDefault(); });
    hit.addEventListener('mouseup', function (ev) {
      var px = ev.clientX - svg.getBoundingClientRect().left;
      if (drag != null && Math.abs(px - drag) > 8) { view = [sAt(Math.min(drag, px)), sAt(Math.max(drag, px))]; drawProfile(); fitMap(); }
      drag = null;
    });
    hit.addEventListener('dblclick', zoomOut);
  }


  // ------------------------------------------------------------ v2: circular point buffers
  // The published method: around a point on the river, summarise the ground in a
  // circle. AE = mean height above the river, ME = most common height above the
  // river, ASP = mean slope (%). A point is a candidate when any enabled metric,
  // or its moving average, exceeds its threshold. "Lower half" uses the lower of
  // the left and right half-circles, so one high valley wall can't trigger it.
  function setZoomOut(full) {
    document.querySelectorAll('.wgp-zoomout').forEach(function (b) { b.style.display = full ? 'none' : ''; });
  }
  function cpbSeries() {
    var c = D.cpb, R0 = c.by_radius[V2.rad], n = c.i.length;
    function pick(k) {
      var a = R0[k].all, l = R0[k].l, r = R0[k].r, out = new Array(n);
      for (var j = 0; j < n; j++) {
        out[j] = V2.half === 'lower' ? (l[j] == null ? r[j] : r[j] == null ? l[j] : Math.min(l[j], r[j])) : a[j];
      }
      return out;
    }
    var S = c.i.map(function (i) { return D.s_km[i]; });
    var ser = { S: S, ae: pick('ae'), me: pick('me'), asp: pick('asp'),
                aeL: R0.ae.l, aeR: R0.ae.r };
    var w = Math.round(V2.maKm * 1000 / c.step_m);
    function ma(a) {
      if (!w) return a.slice();
      return a.map(function (_, j) { var s = 0, k = 0; for (var q = j - w; q <= j + w; q++) if (q >= 0 && q < n && a[q] != null) { s += a[q]; k++; } return k ? s / k : null; });
    }
    ser.maAe = ma(ser.ae); ser.maMe = ma(ser.me); ser.maAsp = ma(ser.asp);
    ser.flag = S.map(function (_, j) {
      function hit(k, mk) { var t = V2.th[k]; return V2.use[k] && ((ser[k][j] != null && ser[k][j] > t) || (ser[mk][j] != null && ser[mk][j] > t)); }
      return hit('ae', 'maAe') || hit('me', 'maMe') || hit('asp', 'maAsp');
    });
    return ser;
  }
  function cpbNearest(s) {
    var S = D.cpb.i, best = 0;
    for (var j = 1; j < S.length; j++) if (Math.abs(D.s_km[S[j]] - s) < Math.abs(D.s_km[S[best]] - s)) best = j;
    return best;
  }

  function drawProfileV2() {
    var svg = document.getElementById('wgp-prof'); svg.innerHTML = '';
    W = svg.clientWidth; H = svg.clientHeight; if (W < 50 || H < 50) return;
    var S = D.s_km, BED = D.bed, C = cpbSeries(), half = D.cpb.step_m / 2000;
    i0 = Math.max(0, nearestIdx(view[0]) - 1); i1 = Math.min(S.length - 1, nearestIdx(view[1]) + 1);
    var bedAt = function (s) { return BED[nearestIdx(s)]; };
    var lo = Infinity, hi = -Infinity;
    for (var i = i0; i <= i1; i++) if (BED[i] != null) { lo = Math.min(lo, BED[i]); hi = Math.max(hi, BED[i]); }
    C.S.forEach(function (s, j) {
      if (s < view[0] - 1 || s > view[1] + 1) return;
      var b = bedAt(s);
      [C.ae[j]].concat(sides ? [C.aeL[j], C.aeR[j]] : []).forEach(function (v) { if (v != null) hi = Math.max(hi, b + v); });
    });
    var pad = (hi - lo) * 0.07 || 10; lo -= pad; hi += pad;
    X = function (s) { return M.l + (s - view[0]) / (view[1] - view[0]) * (W - M.l - M.r); };
    Y = function (v) { return M.t + (1 - (v - lo) / (hi - lo)) * (H - M.t - M.b); };
    var base = H - M.b;
    var g = el('g', { class: 'grid' }, svg);
    niceTicks(conv(lo), conv(hi), 5).forEach(function (t) {
      var yy = Y(ft ? t / 3.28084 : t);
      el('line', { x1: M.l, x2: W - M.r, y1: yy, y2: yy }, g);
      el('text', { x: M.l - 6, y: yy + 4, 'text-anchor': 'end' }, svg).textContent = t.toLocaleString();
    });
    el('text', { x: M.l - 6, y: M.t - 2, 'text-anchor': 'end' }, svg).textContent = ft ? 'ft' : 'm';
    niceTicks(view[0], view[1], 8).forEach(function (t) { el('text', { x: X(t), y: H - 5, 'text-anchor': 'middle' }, svg).textContent = t + ' km'; });
    var defs = el('defs', {}, svg), cp = el('clipPath', { id: 'wgp-clip' }, defs);
    el('rect', { x: M.l, y: 0, width: Math.max(0, W - M.l - M.r), height: H }, cp);
    var plot = el('g', { 'clip-path': 'url(#wgp-clip)' }, svg);
    function cline(arr) { var d = ''; C.S.forEach(function (s, j) { if (arr[j] != null) d += (d ? 'L' : 'M') + X(s).toFixed(1) + ',' + Y(bedAt(s) + arr[j]).toFixed(1); }); return d; }
    // mean ground in the circle, filled down to the axis
    var land = cline(C.ae);
    el('path', { d: land + 'L' + X(C.S[C.S.length - 1]).toFixed(1) + ',' + base + 'L' + X(C.S[0]).toFixed(1) + ',' + base + 'Z', fill: V('--land') }, plot);
    // flagged points: a band from the river bed up to the mean ground, 1 step wide
    var nRuns = 0, km = 0, prev = false;
    C.S.forEach(function (s, j) {
      if (C.flag[j]) {
        if (!prev) nRuns++;
        km += D.cpb.step_m / 1000;
        var b = bedAt(s), top = C.ae[j] == null ? b : b + Math.max(0, C.ae[j]);
        el('rect', { x: X(s - half), width: Math.max(1, X(s + half) - X(s - half)), y: Y(top), height: Math.max(0, Y(Math.max(b, lo)) - Y(top)), fill: V('--rise'), 'fill-opacity': 0.75 }, plot);
      }
      prev = C.flag[j];
    });
    document.getElementById('wgp-flags').textContent = '· ' + nRuns + ' flagged stretch' + (nRuns === 1 ? '' : 'es') + ', ' + Math.round(km) + ' km';
    var full = view[0] <= S[0] + 1e-6 && view[1] >= S[S.length - 1] - 1e-6;
    setZoomOut(full);
    var bedD = ''; for (i = i0; i <= i1; i++) if (BED[i] != null) bedD += (bedD ? 'L' : 'M') + X(S[i]).toFixed(1) + ',' + Y(BED[i]).toFixed(1);
    el('path', { d: bedD + 'L' + X(S[i1]).toFixed(1) + ',' + base + 'L' + X(S[i0]).toFixed(1) + ',' + base + 'Z', fill: V('--river') }, plot);
    if (sides) {
      [[C.aeL, '--left'], [C.aeR, '--right']].forEach(function (q) {
        el('path', { d: cline(q[0]), fill: 'none', stroke: V(q[1]), 'stroke-width': 1.5, 'stroke-linejoin': 'round' }, plot);
      });
    }
    D.checkpoints.forEach(function (c) {
      if (c.s_km < view[0] || c.s_km > view[1] || c.rel === 'PP') return;
      el('circle', { cx: X(c.s_km), cy: Y(bedAt(c.s_km)), r: 2.5, fill: '#191919' }, svg);
    });
    var p = D.pp;
    if (p.s_km >= view[0] && p.s_km <= view[1]) {
      var px = X(p.s_km);
      el('line', { x1: px, x2: px, y1: M.t, y2: base, stroke: '#666', 'stroke-dasharray': '3 3' }, svg);
      el('circle', { cx: px, cy: Y(BED[p.i]), r: 5.5, fill: '#fff', stroke: '#191919', 'stroke-width': 2 }, svg);
      var right = px < W - 120;
      el('text', { x: px + (right ? 6 : -6), y: M.t + 10, 'text-anchor': right ? 'start' : 'end', style: 'fill:#191919;font-weight:600' }, svg).textContent = 'Pour point';
    }
    drawTracks(C);
    hoverLayer(svg, base);
  }

  // Metric tracks under the profile: AE/ME (m) and ASP (%), thresholds, published values.
  function drawTracks(C) {
    trackCross = [];
    var pub = D.checkpoints.filter(function (c) { return c.paper; });
    function track(id, series, dashes, thrs, unitFmt, pubKey) {
      var svg = document.getElementById(id); svg.innerHTML = '';
      var h = svg.clientHeight, m = { t: 5, b: 5 }, base = h - m.b;
      var lo = 0, hi = 0;
      series.forEach(function (a) { C.S.forEach(function (s, j) { if (s >= view[0] - 1 && s <= view[1] + 1 && a[j] != null) { lo = Math.min(lo, a[j]); hi = Math.max(hi, a[j]); } }); });
      thrs.forEach(function (t) { hi = Math.max(hi, t * 1.15); });
      pub.forEach(function (c) { (pubKey || []).forEach(function (k) { if (c.paper[k] != null) { hi = Math.max(hi, c.paper[k]); lo = Math.min(lo, c.paper[k]); } }); });
      lo = Math.max(lo, -0.5 * hi);
      var fy = function (v) { return m.t + (1 - (v - lo) / ((hi - lo) || 1)) * (base - m.t); };
      var cpv = el('clipPath', { id: id + '-clip' }, el('defs', {}, svg));
      el('rect', { x: M.l, y: 0, width: Math.max(0, W - M.l - M.r), height: h }, cpv);
      var g = el('g', { 'clip-path': 'url(#' + id + '-clip)' }, svg);
      el('line', { x1: M.l, x2: W - M.r, y1: fy(0), y2: fy(0), stroke: V('--grid') }, svg);
      el('text', { x: M.l - 6, y: m.t + 9, 'text-anchor': 'end' }, svg).textContent = unitFmt(hi);
      el('text', { x: M.l - 6, y: fy(0) + 4, 'text-anchor': 'end' }, svg).textContent = '0';
      thrs.forEach(function (t) { el('line', { x1: M.l, x2: W - M.r, y1: fy(t), y2: fy(t), stroke: V('--rise'), 'stroke-dasharray': '4 3' }, g); });
      series.forEach(function (a, q) {
        var d = ''; C.S.forEach(function (s, j) { if (a[j] != null) d += (d ? 'L' : 'M') + X(s).toFixed(1) + ',' + fy(a[j]).toFixed(1); });
        el('path', { d: d, fill: 'none', stroke: '#191919', 'stroke-width': 1.3, 'stroke-dasharray': dashes[q] || '' }, g);
      });
      pub.forEach(function (c) {
        (pubKey || []).forEach(function (k, q) {
          if (c.paper[k] == null) return;
          el('circle', { cx: X(c.s_km), cy: fy(c.paper[k]), r: 3.2, fill: '#fff', stroke: q ? '#888' : '#191919', 'stroke-width': 1.5 }, g);
        });
      });
      if (D.pp.s_km >= view[0] && D.pp.s_km <= view[1]) el('line', { x1: X(D.pp.s_km), x2: X(D.pp.s_km), y1: m.t, y2: base, stroke: '#666', 'stroke-dasharray': '3 3' }, svg);
      trackCross.push(el('line', { y1: m.t, y2: base, stroke: '#191919', visibility: 'hidden' }, svg));
    }
    var mUnit = function (v) { return Math.round(conv(v)) + (ft ? ' ft' : ' m'); };
    track('wgp-ae', [C.ae, C.me], ['', '4 3'],
          [V2.use.ae ? V2.th.ae : null, V2.use.me ? V2.th.me : null].filter(function (t) { return t != null; }), mUnit,
          V2.half === 'all' && V2.rad === '10000' ? ['ae', 'me'] : []);
    track('wgp-asp', [C.asp], [''], V2.use.asp ? [V2.th.asp] : [], function (v) { return Math.round(v) + '%'; },
          V2.half === 'all' && V2.rad === '10000' ? ['asp'] : []);
  }

  function tipV2(i) {
    var C = cpbSeries(), j = cpbNearest(D.s_km[i]), R0 = D.cpb.by_radius[V2.rad], s = C.S[j];
    var near = D.checkpoints.filter(function (c) { return c.paper && Math.abs(c.s_km - s) < 0.6; })[0];
    var lr = function (k, u) { return (R0[k].l[j] == null ? '–' : R0[k].l[j] + u) + ' / ' + (R0[k].r[j] == null ? '–' : R0[k].r[j] + u); };
    return '<b>km ' + s.toFixed(1) + '</b> · circle ' + (V2.rad / 1000) + ' km' + (C.flag[j] ? ' · <span style="color:#c4501a">flagged</span>' : '') + '<br>' +
      '<span class="k">River bed</span> ' + fmt(D.bed[D.cpb.i[j]]) + '<br>' +
      '<span class="k">AE</span> ' + fmt(C.ae[j]) + (V2.maKm ? ' <span class="k">(avg ' + fmt(C.maAe[j]) + ')</span>' : '') + '<br>' +
      '<span class="k">ME</span> ' + fmt(C.me[j]) + '<br>' +
      '<span class="k">ASP</span> ' + (C.asp[j] == null ? '–' : C.asp[j] + '%') + '<br>' +
      '<span class="k">Left / right half AE</span> ' + lr('ae', ' m') + '<br>' +
      '<span class="k">Left / right half ASP</span> ' + lr('asp', '%') +
      (near ? '<br><span class="k">Published (10 km circle)</span> AE ' + near.paper.ae + ' m · ME ' + near.paper.me + ' m · ASP ' + near.paper.asp + '%' : '');
  }

  var hoverCircle = null;
  function mapCircle(j) {
    if (!mapSrc) return;
    var i = D.cpb.i[j];
    var poly = ol.geom.Polygon.circular([D.lon[i], D.lat[i]], +V2.rad, 72).transform('EPSG:4326', 'EPSG:3857');
    if (!hoverCircle || !mapSrc.hasFeature(hoverCircle)) { hoverCircle = ourFeature('circle'); mapSrc.addFeature(hoverCircle); }
    hoverCircle.setGeometry(poly);
  }

  // [lo, hi] of ground height above the local river bed over every cross-section
  // of this TD (cached per profile). Deep dips into a neighbouring valley are
  // capped so they don't squash the scale.
  function xsRange() {
    if (D._xsRange) return D._xsRange;
    var lo = 0, hi = 0;
    D.xsec.rows.forEach(function (r) {
      var b = D.bed[r.i]; if (b == null) return;
      r.l.concat(r.r).forEach(function (v) { if (v != null) { lo = Math.min(lo, v - b); hi = Math.max(hi, v - b); } });
    });
    hi = Math.max(hi, 20);
    lo = Math.max(lo, -0.1 * hi);
    var pad = (hi - lo) * 0.05;
    return (D._xsRange = [lo - pad, hi + pad]);
  }

  function drawXs(i) {
    var rows = D.xsec.rows, row = rows[0];
    rows.forEach(function (r) { if (Math.abs(r.i - i) < Math.abs(row.i - i)) row = r; });
    var k = row.i, OFF = D.xsec.offsets_m, svg = document.getElementById('wgp-xs'); svg.innerHTML = '';
    var w = svg.clientWidth, h = svg.clientHeight, m = { l: 46, r: 10, t: 16, b: 22 };
    if (w < 50 || h < 50) return row;
    var MD = D.methods[method];
    var pts = [];
    for (var j = OFF.length - 1; j >= 0; j--) pts.push([-OFF[j], row.l[j]]);
    pts.push([0, D.bed[k]]);
    for (j = 0; j < OFF.length; j++) pts.push([OFF[j], row.r[j]]);
    // Fixed scale for the whole TD: height above the river bed at that cross-section,
    // from the lowest to the highest point of any cross-section on this TD.
    var bedK = D.bed[k], rng = xsRange(), lo = rng[0], hi = rng[1];
    var W2 = OFF[OFF.length - 1];
    var fx = function (o) { return m.l + (o + W2) / (2 * W2) * (w - m.l - m.r); };
    var fy = function (v) { return m.t + (1 - (v - bedK - lo) / (hi - lo)) * (h - m.t - m.b); };  // v absolute
    niceTicks(conv(lo), conv(hi), 4).forEach(function (t) {
      var yy = fy(bedK + (ft ? t / 3.28084 : t));
      el('line', { x1: m.l, x2: w - m.r, y1: yy, y2: yy, stroke: t === 0 ? V('--t2') : V('--grid') }, svg);
      el('text', { x: m.l - 5, y: yy + 4, 'text-anchor': 'end' }, svg).textContent = (t > 0 ? '+' : '') + t.toLocaleString();
    });
    el('text', { x: m.l - 5, y: m.t - 4, 'text-anchor': 'end' }, svg).textContent = ft ? 'ft' : 'm';
    var cpx = el('clipPath', { id: 'wgp-clip-xs' }, el('defs', {}, svg));
    el('rect', { x: m.l, y: m.t, width: Math.max(0, w - m.l - m.r), height: Math.max(0, h - m.t - m.b) }, cpx);
    var plot = el('g', { 'clip-path': 'url(#wgp-clip-xs)' }, svg);
    [-W2, 0, W2].forEach(function (t, q) { el('text', { x: fx(t), y: h - 6, 'text-anchor': ['start', 'middle', 'end'][q] }, svg).textContent = (t / 1000) + ' km'; });
    var d = ''; pts.forEach(function (p) { if (p[1] != null) d += (d ? 'L' : 'M') + fx(p[0]).toFixed(1) + ',' + fy(p[1]).toFixed(1); });
    el('path', { d: d + 'L' + fx(W2) + ',' + (h - m.b) + 'L' + fx(-W2) + ',' + (h - m.b) + 'Z', fill: V('--land') }, plot);
    el('path', { d: d, fill: 'none', stroke: V('--t2'), 'stroke-width': 1.2 }, plot);
    [[MD.left[k], -W2, 0, '--left'], [MD.right[k], 0, W2, '--right']].forEach(function (s) {
      if (s[0] != null) el('line', { x1: fx(s[1]), x2: fx(s[2]), y1: fy(s[0]), y2: fy(s[0]), stroke: V(s[3]), 'stroke-width': 2, 'stroke-dasharray': '5 3' }, plot);
    });
    el('circle', { cx: fx(0), cy: fy(D.bed[k]), r: 4, fill: V('--river') }, svg);
    el('text', { x: m.l + 2, y: m.t - 4, style: 'fill:#191919' }, svg).textContent = 'left';
    el('text', { x: w - m.r, y: m.t - 4, 'text-anchor': 'end', style: 'fill:#191919' }, svg).textContent = 'right';
    document.getElementById('wgp-xs-title').textContent = 'Cross-section, km ' + D.s_km[k].toFixed(1) +
      ' · height above the river (at ' + fmt(bedK) + ')';
    return row;
  }

  // ------------------------------------------------------------ controls
  function seg(id, fn) {
    var s = document.getElementById(id);
    s.addEventListener('click', function (ev) {
      var b = ev.target.closest('button'); if (!b) return;
      s.querySelectorAll('button').forEach(function (x) { x.classList.toggle('on', x === b); });
      fn(b.dataset.v); if (D) drawAll();
    });
  }
  seg('wgp-method', function (v) { method = v; });
  seg('wgp-sides', function (v) { sides = v === '1'; });
  seg('wgp-units', function (v) { ft = v === 'ft'; });
  seg('wgp-algo', function (v) { algo = v; try { localStorage.setItem('wgp-algo', v); } catch (e) {} if (hoverCircle && mapSrc) { mapSrc.removeFeature(hoverCircle); hoverCircle = null; } });
  seg('wgp-half', function (v) { V2.half = v; });
  document.getElementById('wgp-rad').addEventListener('change', function (e) { V2.rad = e.target.value; if (D) drawAll(); });
  document.getElementById('wgp-ma').addEventListener('change', function (e) { V2.maKm = +e.target.value; if (D) drawProfile(); });
  [['ae', ' m'], ['me', ' m'], ['asp', '%']].forEach(function (q) {
    var k = q[0];
    document.getElementById('wgp-th-' + k).addEventListener('input', function (e) {
      V2.th[k] = +e.target.value; document.getElementById('wgp-th-' + k + '-v').textContent = V2.th[k] + q[1]; if (D) drawProfile();
    });
    document.getElementById('wgp-use-' + k).addEventListener('change', function (e) { V2.use[k] = e.target.checked; if (D) drawProfile(); });
  });
  document.getElementById('wgp-close').onclick = close;
  function zoomOut() { if (!D) return; view = [D.s_km[0], D.s_km[D.s_km.length - 1]]; drawProfile(); fitMap(); }
  document.querySelectorAll('.wgp-zoomout').forEach(function (b) { b.onclick = zoomOut; });
  document.getElementById('wgp-thr').addEventListener('input', function (e) {
    thr = +e.target.value;
    document.getElementById('wgp-thr-val').textContent = thr + ' m/km';
    if (D) drawProfile();
  });
  // Redraw whenever the drawer's size settles or changes (first open, window resize).
  var rafId = 0;
  new ResizeObserver(function () {
    cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(function () { if (D) drawAll(); });
  }).observe(document.getElementById('wgp-prof'));
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && D) close(); });

  // ------------------------------------------------------------ deep links
  // ?td=<TD_INDEX_NO> centres the map on that TD's pour point, opens its popup,
  // and opens its profile when there is one. Works for every TD, profile or not.
  function tdLink(id) {
    var q = new URLSearchParams(location.search);
    q.set('td', id);
    return location.origin + location.pathname + '?' + q.toString().replace(/\+/g, '%20');
  }

  // The pour point feature for a TD, once the layers have loaded (null until then).
  function findPourPoint(id) {
    if (typeof overlayGroup === 'undefined') return null;
    var hit = null;
    overlayGroup.getLayers().forEach(function (lyr) {
      if (hit || !lyr.getSource || !(lyr.getSource() instanceof ol.source.Vector)) return;
      lyr.getSource().getFeatures().some(function (f) {
        if (f.get('TD_INDEX_NO') === id && f.getGeometry() && f.getGeometry().getType() === 'Point' &&
            (f.get('PP_RELAT') === 'PP' || f.get('PP_RELAT') == null)) { hit = f; return true; }
        return false;
      });
    });
    return hit;
  }

  var tdParam = new URLSearchParams(location.search).get('td');
  if (tdParam) {
    // Profile first (opening it closes any popup), then the popup once the layers are in.
    manifestReady.then(function () {
      if (manifest[tdParam]) open(tdParam);
      var tries = 0, timer = setInterval(function () {
      var f = findPourPoint(tdParam);
      if (f || ++tries > 120) clearInterval(timer);  // layers can take ~a minute on a slow link
      if (!f) { if (tries > 120) console.warn('[profile] TD not found: ' + tdParam); return; }
      var c = f.getGeometry().getCoordinates();
      if (!manifest || !manifest[tdParam]) map.getView().animate({ center: c, zoom: 11, duration: 600 });
      if (typeof renderFeaturePopup === 'function') renderFeaturePopup(f, c);
      }, 500);
    });
  }

  function copyLink(btn, id) {
    var url = tdLink(id);
    var done = function () { btn.textContent = '✓ Link copied'; setTimeout(function () { btn.textContent = '🔗 Copy link'; }, 1800); };
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(url).then(done, function () { showLink(btn, url); });
    } else {
      showLink(btn, url);
    }
  }
  function showLink(btn, url) {  // no clipboard access: show the link, selected, to copy by hand
    var inp = document.createElement('input');
    inp.value = url; inp.readOnly = true; inp.className = 'popup-link-input';
    btn.parentNode.insertAdjacentElement('afterend', inp);
    inp.select();
  }

  // ------------------------------------------------------------ public API
  window.WGProfile = {
    /** Add "Copy link" (every TD) and "Elevation profile" (TDs with one) to a popup. */
    decoratePopup: function (props, contentEl) {
      var id = props && props.TD_INDEX_NO;
      if (!id || contentEl.querySelector('.popup-actions')) return;
      var row = document.createElement('div');
      row.className = 'popup-actions';
      var link = document.createElement('button');
      link.className = 'popup-link-btn'; link.textContent = '🔗 Copy link';
      link.title = 'Copy a link that opens the map on this TD';
      link.onclick = function (e) { e.preventDefault(); copyLink(link, id); };
      row.appendChild(link);
      contentEl.insertBefore(row, contentEl.firstChild);
      requestAnimationFrame(keepPopupAboveDrawer);
      manifestReady.then(function () {
        // Drawer open on another TD: follow the selection.
        if (currentId && currentId !== id) { if (manifest[id]) open(id); else close(); }
        if (!manifest[id]) return;
        var b = document.createElement('button');
        b.className = 'popup-profile-btn'; b.textContent = '📈 Elevation profile';
        b.onclick = function (e) { e.preventDefault(); open(id); };
        row.insertBefore(b, link);
      });
    },
    link: tdLink,
    open: open,
    close: close,
  };
})();
