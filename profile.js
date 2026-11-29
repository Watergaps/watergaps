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
  #wgp-outlets { padding:6px 10px 4px; border-bottom:1px solid #eee; font-size:11px; color:#333; }
  #wgp-outlets table { border-collapse:collapse; width:100%; margin:3px 0; }
  #wgp-outlets td { padding:2px 4px; border-bottom:1px solid #f2f2f2; white-space:nowrap; }
  #wgp-outlets td.n { text-align:right; font-variant-numeric:tabular-nums; }
  #wgp-outlets tr.picked td { background:#eaf6ec; }
  #wgp-outlets button { border:1px solid #ccc; background:#fff; border-radius:3px; padding:1px 6px; font-size:10.5px; cursor:pointer; }
  #wgp-outlets button:hover { background:#f2f2f2; }
  #wgp-outlets button.pick { border-color:#2e8b57; color:#1e6b40; font-weight:600; }
  #wgp-outlets .row2 { display:flex; gap:6px; align-items:center; flex-wrap:wrap; margin-top:2px; }
  #wgp-outlets .k { color:#666; }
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
        <button data-v="v1">v1 Cross-lines</button><button data-v="v2">v2 Circular buffers</button><button data-v="v3">v3 Flood</button></span>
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
        <div class="tools v2 hide" id="wgp-tools-v3">
          <span class="seg" id="wgp-detect" title="Basin outlet: where a wide, shallow lake would back up behind the plug (a basin draining through a gap). High spill: anywhere water would have to rise a lot to get around the plug (also true of canyons)">
            <button data-v="basin" class="on">Basin outlet</button><button data-v="spill">High spill</button></span>
          <label title="Radius of the disc that plugs the valley at each test point">Plug radius
            <input type="range" id="wgp-plug" min="0" max="4" step="1" value="0"></label><b id="wgp-plug-v">0.5 km</b>
          <span id="wgp-basin-ctl" style="display:contents">
          <label title="Water must rise at least this much behind the plug before it gets around">Spill &ge;
            <input type="range" id="wgp-b-smin" min="0" max="100" step="5" value="20"></label><b id="wgp-b-smin-v">20 m</b>
          <label title="Lake area per metre of spill: wide shallow lakes (basins) score high, narrow deep ones (canyons) low">Lake &ge;
            <input type="range" id="wgp-b-ratio" min="0" max="0.5" step="0.01" value="0.1"></label><b id="wgp-b-ratio-v">0.10 km²/m</b>
          <label title="Ignore small lakes">and &ge;
            <input type="range" id="wgp-b-amin" min="0" max="20" step="0.5" value="3"></label><b id="wgp-b-amin-v">3 km²</b>
          <span class="seg" id="wgp-b-pick" title="Which outlet is the predicted pour point"><button data-v="first" class="on">First outlet</button><button data-v="largest">Largest lake</button></span>
          </span>
          <span id="wgp-spill-ctl" style="display:none">
          <label title="A stretch is 'high spill' where water would have to rise at least this much to get around the plug">Spill &gt;
            <input type="range" id="wgp-th-sd" min="0" max="300" step="10" value="50"></label><b id="wgp-th-sd-v">50 m</b>
          <label title="Ignore high-spill stretches shorter than this">for at least
            <select id="wgp-minrun"><option value="1">1 km</option><option value="3" selected>3 km</option><option value="5">5 km</option></select></label>
          <span class="seg" id="wgp-rule" title="Where in each high-spill stretch to put the predicted pour point">
            <button data-v="start">Start</button><button data-v="end" class="on">End</button><button data-v="max">Deepest</button></span>
          </span>
          <label title="How close a predicted pour point must be to the dataset's pour point to count as detected">Match within
            <select id="wgp-tol3"><option value="5">5 km</option><option value="10" selected>10 km</option></select></label>
          <span id="wgp-flags3" style="color:#666"></span>
          <span id="wgp-ppstatus3" style="font-weight:600"></span>
          <span class="sp"></span>
          <button class="wgp-zoomout" title="Show the whole profile (or double-click the chart)" style="display:none">Zoom out</button>
        </div>
        <div class="tools v2 hide" id="wgp-lake-row" style="border-top:1px dashed #eee;padding-top:2px">
          <span id="wgp-lake-info" style="color:#333">Click the chart to plug the river there and see the lake that backs up behind it.</span>
          <label title="Water level above the river at the plug. Starts at the spill level (where the lake overflows around the plug)">Water level
            <input type="range" id="wgp-level" min="0" max="600" step="5" value="0" style="width:160px"></label><b id="wgp-level-v"></b>
          <button id="wgp-lake-spill" title="Set the water level to the spill level">Spill level</button>
          <button id="wgp-lake-hide">Hide lake</button>
          <button id="wgp-lake-pick" title="Record the plugged point as this TD's pour point" style="border-color:#2e8b57;color:#1e6b40;font-weight:600">Pick plugged point</button>
        </div>
        <div class="tools v2 hide" id="wgp-tools-v2">
          <span class="seg" id="wgp-preset" title="Set every control below at once">
            <button data-v="published" title="The published method: 10 km circle, AE > 100 m or ME > 50 m or slope > 12%, moving average ±10 km">Published</button><button data-v="ppfinder" title="Tuned on the 13 California pilot TDs to locate pour points: 1.5 km circle, AE > 50 m only, no moving average">Pour-point finder</button></span>
          <label title="Radius of the circle around each point (the published method uses 10 km, plus 5 km half-segments)">Circle radius
            <input type="range" id="wgp-rad" min="500" max="10000" step="500" value="10000"></label><b id="wgp-rad-v">10 km</b>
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
          <label title="How close a predicted pour point must be to the dataset's pour point to count as detected">Match within
            <select id="wgp-tol"><option value="2">2 km</option><option value="5" selected>5 km</option><option value="10">10 km</option></select></label>
          <span id="wgp-ppstatus" style="font-weight:600"></span>
          <span class="sp"></span>
          <button class="wgp-zoomout" title="Show the whole profile (or double-click the chart)" style="display:none">Zoom out</button>
        </div>
        <svg id="wgp-prof" style="flex:1"></svg>
        <div id="wgp-strip-v1" style="display:contents">
          <div class="cap">Valley width (wall to wall, where the ground is 30 m above the river)</div>
          <svg id="wgp-vw" style="height:44px;flex:none"></svg>
        </div>
        <div id="wgp-strip-v3" class="hide" style="display:contents">
          <div class="cap">Spill depth: how high water would rise behind a plug at that point before it found a way around (top of the scale = more than shown; ∞ = not within 30 km)</div>
          <svg id="wgp-sd" style="height:54px;flex:none"></svg>
          <div class="cap">Lake area just below the spill level (km²); orange = qualifies as a basin outlet</div>
          <svg id="wgp-la" style="height:44px;flex:none"></svg>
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
        <div id="wgp-outlets" class="hide"></div>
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
        if (k === 'plug') return new ol.style.Style({ stroke: new ol.style.Stroke({ color: '#257de0', width: 2.5 }), fill: new ol.style.Fill({ color: 'rgba(25,25,25,0.15)' }) });
        if (k === 'circle') return new ol.style.Style({ stroke: new ol.style.Stroke({ color: '#c4501a', width: 2 }), fill: new ol.style.Fill({ color: 'rgba(244,114,48,0.08)' }) });
        return new ol.style.Style({ image: new ol.style.Circle({ radius: 6, fill: new ol.style.Fill({ color: '#257de0' }), stroke: new ol.style.Stroke({ color: '#fff', width: 2 }) }) });
      }
    });
    map.addLayer(mapLayer);
    // Pour point, candidate outlets and the expert's pick: a layer of their own,
    // above our river line (99990) and lake (99980), which would otherwise cover
    // the site's pour-point dot. Point symbols are in pixels, so they stay the
    // same size at every zoom.
    markSrc = new ol.source.Vector();
    markLayer = new ol.layer.Vector({ source: markSrc, zIndex: 99995, style: markStyle });
    map.addLayer(markLayer);
  }
  var markLayer = null, markSrc = null, INK = '#191919', PICK = '#2e8b57';
  function markText(t, dy, color) {
    return new ol.style.Text({ text: t, offsetY: dy, font: '600 12px system-ui, sans-serif',
      fill: new ol.style.Fill({ color: color || INK }), stroke: new ol.style.Stroke({ color: '#fff', width: 4 }) });
  }
  function markStyle(f) {
    var k = f.wgpKind;
    if (k === 'pp') return [
      // wide halo ring: findable when zoomed out
      new ol.style.Style({ image: new ol.style.Circle({ radius: 13, stroke: new ol.style.Stroke({ color: '#fff', width: 5 }) }) }),
      new ol.style.Style({ image: new ol.style.Circle({ radius: 13, stroke: new ol.style.Stroke({ color: INK, width: 2 }) }) }),
      // the chart's "Pour point (dataset)" symbol
      new ol.style.Style({ image: new ol.style.Circle({ radius: 5, fill: new ol.style.Fill({ color: '#fff' }), stroke: new ol.style.Stroke({ color: INK, width: 2.5 }) }),
                           text: markText('Pour point', -24) })];
    if (k === 'cand') {
      var big = f.wgpPredicted, picked = f.wgpPicked;
      var st = [new ol.style.Style({
        image: new ol.style.RegularShape({ points: 4, radius: big ? 12 : 10, angle: 0,
          fill: new ol.style.Fill({ color: picked ? PICK : INK }), stroke: new ol.style.Stroke({ color: '#fff', width: 2 }) }),
        text: new ol.style.Text({ text: String(f.wgpRank), font: '700 11px system-ui, sans-serif', fill: new ol.style.Fill({ color: '#fff' }) }) })];
      if (picked) st.push(new ol.style.Style({ text: markText('your pick', 22, '#1e6b40') }));
      return st;
    }
    if (k === 'pick') return [
      new ol.style.Style({ image: new ol.style.Circle({ radius: 9, fill: new ol.style.Fill({ color: PICK }), stroke: new ol.style.Stroke({ color: '#fff', width: 2.5 }) }),
                           text: markText('your pick', 20, '#1e6b40') })];
    return null;
  }
  // tops: the candidate outlets to show ([{k, s, rank, predicted}]), or null for none.
  function setMarks(tops) {
    if (!markSrc || !D) return;
    markSrc.clear();
    var pt = function (lo, la) { return new ol.geom.Point(ol.proj.fromLonLat([lo, la])); };
    var pk = getPicks()[D.id], onCand = false;
    (tops || []).slice().reverse().forEach(function (o) {   // #1 drawn last, on top
      var st = D.spill.i[o.k], f = ourFeature('cand', pt(D.lon[st], D.lat[st]));
      f.wgpRank = o.rank; f.wgpPredicted = o.predicted;
      // a pick on a candidate turns that diamond green (same 0.6 km test as the panel)
      if (pk && Math.abs(pk.s_km - o.s) < 0.6) { f.wgpPicked = true; onCand = true; }
      markSrc.addFeature(f);
    });
    markSrc.addFeature(ourFeature('pp', pt(D.pp.lon, D.pp.lat)));
    if (pk && !onCand) markSrc.addFeature(ourFeature('pick', pt(pk.lon, pk.lat)));
  }

  // ------------------------------------------------------------ state
  var D = null, method = 'pct', sides = true, ft = false, view = null, thr = 1;
  // v2 (circular buffers) parameters. Defaults = the published method.
  var qAlgo = new URLSearchParams(location.search).get('algo');
  var algo = (qAlgo === 'v1' || qAlgo === 'v2' || qAlgo === 'v3') ? qAlgo : (localStorage.getItem('wgp-algo') || 'v1');
  var V2 = { rad: 10000, half: 'all', use: { ae: true, me: true, asp: true }, th: { ae: 100, me: 50, asp: 12 }, maKm: 10, tolKm: 5 };
  var trackCross = [];
  var V3 = { r: 0, th: 50, minRun: 3, rule: 'end', tolKm: 10,
             detect: 'basin', bSmin: 20, bRatio: 0.1, bAmin: 3, bPick: 'first' };   // r = index into spill.radii_m
  var lake = { k: null, level: null, layer: null, grid: null, loading: null };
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
      clearLake(); lake.grid = null; lake.autoFor = null;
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
    root.classList.remove('open'); if (mapSrc) mapSrc.clear(); if (markSrc) markSrc.clear(); hoverDot = hoverXs = null; D = null;
    clearLake();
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
  function clearSvgs() { ['wgp-prof', 'wgp-vw', 'wgp-xs', 'wgp-ae', 'wgp-asp', 'wgp-sd', 'wgp-la'].forEach(function (k) { document.getElementById(k).innerHTML = ''; }); var m = root.querySelector('.msg'); if (m) m.remove(); }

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
    mapSrc.clear(); hoverDot = hoverXs = hoverCircle = null; lake.plugF = null;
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

  // Which algorithm the drawer shows: falls back to v1 for profiles without the data.
  function mode() {
    if (!D) return 'v1';
    if (algo === 'v3' && D.spill) return 'v3';
    if (algo === 'v2' && D.cpb) return 'v2';
    return 'v1';
  }
  function applyAlgo() {
    var m = mode(), q = function (id) { return document.getElementById(id); };
    q('wgp-tools-v1').classList.toggle('hide', m !== 'v1');
    q('wgp-strip-v1').classList.toggle('hide', m !== 'v1');
    q('wgp-tools-v2').classList.toggle('hide', m !== 'v2');
    q('wgp-strip-v2').classList.toggle('hide', m !== 'v2');
    q('wgp-tools-v3').classList.toggle('hide', m !== 'v3');
    q('wgp-lake-row').classList.toggle('hide', m !== 'v3');
    q('wgp-strip-v3').classList.toggle('hide', m !== 'v3');
    q('wgp-method').classList.toggle('hide', m !== 'v1');
    if (m !== 'v3') q('wgp-outlets').classList.add('hide');
    document.querySelectorAll('#wgp-algo button').forEach(function (b) { b.classList.toggle('on', b.dataset.v === m); });
    if (m !== 'v3') clearLake();
  }

  function legend() {
    if (mode() === 'v3') {
      document.getElementById('wgp-legend').innerHTML =
        '<span><i style="background:' + V('--river') + '"></i>River bed</span>' +
        '<span><i style="background:' + V('--land') + '"></i>Spill level (river + spill depth)</span>' +
        '<span><i style="background:' + V('--rise') + '"></i>' + (V3.detect === 'basin' ? 'Basin outlet (wide, shallow lake behind the plug)' : 'High-spill stretch') + '</span>' +
        '<span><svg width="12" height="14" style="display:inline;width:12px;vertical-align:-3px"><path d="M6,1l5,6l-5,6l-5,-6z" fill="#191919"/></svg> Predicted pour point</span>' +
        (V3.detect === 'basin' ? '<span><svg width="12" height="14" style="display:inline;width:12px;vertical-align:-3px"><path d="M6,1l5,6l-5,6l-5,-6z" fill="#fff" stroke="#191919" stroke-width="1.5"/></svg> Other outlets</span>' : '') +
        '<span><i style="background:rgba(37,125,224,.55)"></i>Lake behind the plug (map)</span>' +
        '<span><svg width="12" height="12" style="display:inline;width:12px;vertical-align:-2px"><circle cx="6" cy="6" r="4.5" fill="#fff" stroke="#191919" stroke-width="2"/></svg> Pour point (dataset)</span>';
      return;
    }
    if (algo === 'v2' && D.cpb) {
      var it2 = [['--river', 'River bed'], ['--land', V2.half === 'lower' ? 'Mean ground in the lower half-circle' : 'Mean ground in the circle']];
      if (sides) it2.push(['--left', 'Left half-circle mean', 1], ['--right', 'Right half-circle mean', 1]);
      it2.push(['--rise', 'Flagged by the filter (TD candidate)']);
      var extra = '<span><svg width="12" height="14" style="display:inline;width:12px;vertical-align:-3px"><path d="M6,1l5,6l-5,6l-5,-6z" fill="#191919"/></svg> Predicted pour point (start of a flagged stretch)</span>';
      document.getElementById('wgp-legend').innerHTML = it2.map(function (it) {
        return '<span><i class="' + (it[2] ? 'ln' : '') + '" style="background:' + V(it[0]) + '"></i>' + it[1] + '</span>';
      }).join('') + extra + '<span><svg width="12" height="12" style="display:inline;width:12px;vertical-align:-2px"><circle cx="6" cy="6" r="4.5" fill="#fff" stroke="#191919" stroke-width="2"/></svg> Pour point (dataset)</span>';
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
    setMarks(null);
    if (mode() === 'v3') return drawProfileV3();
    if (mode() === 'v2') return drawProfileV2();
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
      tip.innerHTML = mode() === 'v3' ? tipV3(i) : mode() === 'v2' ? tipV2(i) : '<b>km ' + S[i].toFixed(1) + '</b>' + (Math.abs(S[i] - D.pp.s_km) < 0.15 ? ' · pour point' : '') + '<br>' +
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
      if (mode() === 'v2') mapCircle(cpbNearest(S[i]));
    });
    hit.addEventListener('mouseleave', function () { cross.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); tip.style.display = 'none'; trackCross.forEach(function (c) { c.setAttribute('visibility', 'hidden'); }); });
    hit.addEventListener('mousedown', function (ev) { drag = ev.clientX - svg.getBoundingClientRect().left; ev.preventDefault(); });
    hit.addEventListener('mouseup', function (ev) {
      var px = ev.clientX - svg.getBoundingClientRect().left;
      if (drag != null && Math.abs(px - drag) > 8) { view = [sAt(Math.min(drag, px)), sAt(Math.max(drag, px))]; drawProfile(); fitMap(); }
      else if (drag != null && mode() === 'v3') setPlug(spillNearest(sAt(px)), null);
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
    var c = D.cpb, R0 = c.by_radius[radKey()], n = c.i.length;
    function pick(k) {
      var a = R0[k].all, l = R0[k].l || a, r = R0[k].r || a, out = new Array(n);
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
  function ppStatus(preds, ppS, elId, tolKm) {
    var st = document.getElementById(elId || 'wgp-ppstatus'), tol = tolKm || V2.tolKm;
    var real = preds.filter(function (q) { return !q.edge; });
    var best = null;
    real.forEach(function (q) { if (!best || Math.abs(q.s - ppS) < Math.abs(best.s - ppS)) best = q; });
    var d = function (q) { var v = q.s - ppS; return (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(1) + ' km'; };
    var covering = preds.filter(function (q) { return q.edge && ppS >= q.s && ppS <= q.end; })[0];
    if (best && Math.abs(best.s - ppS) <= tol) {
      st.textContent = '✓ Pour point detected: predicted at km ' + best.s.toFixed(1) + ' (' + d(best) + ' from the dataset)';
    } else if (covering) {
      st.textContent = '✗ Not detected: the pour point is inside a stretch flagged from the window start (no start found)';
    } else if (best) {
      st.textContent = '✗ Missed: nearest prediction km ' + best.s.toFixed(1) + ' (' + d(best) + ')';
    } else {
      st.textContent = '✗ Missed: no flagged stretch starts in this window';
    }
    st.textContent += ' · ' + real.length + ' predicted';
  }
  // The precomputed radius closest to the slider (older profiles have fewer radii).
  function radKey() {
    var best = null;
    D.cpb.radii_m.forEach(function (r) { if (best == null || Math.abs(r - V2.rad) < Math.abs(best - V2.rad)) best = r; });
    return String(best);
  }
  // Presets set every v2 control. The pour-point finder was tuned on the 13
  // California pilot TDs (leave-one-out: 8 of 13 within 5 km, ~2 guesses each).
  var PRESETS = {
    published: { rad: 10000, half: 'all', use: { ae: true, me: true, asp: true }, th: { ae: 100, me: 50, asp: 12 }, maKm: 10 },
    ppfinder:  { rad: 1500,  half: 'all', use: { ae: true, me: false, asp: false }, th: { ae: 50, me: 50, asp: 12 }, maKm: 0 },
  };
  function applyPreset(name) {
    var pr = PRESETS[name]; if (!pr) return;
    V2.rad = pr.rad; V2.half = pr.half; V2.maKm = pr.maKm;
    V2.use = { ae: pr.use.ae, me: pr.use.me, asp: pr.use.asp }; V2.th = { ae: pr.th.ae, me: pr.th.me, asp: pr.th.asp };
    var q = function (id) { return document.getElementById(id); };
    q('wgp-rad').value = V2.rad; q('wgp-rad-v').textContent = (V2.rad / 1000) + ' km';
    q('wgp-ma').value = String(V2.maKm);
    document.querySelectorAll('#wgp-half button').forEach(function (b) { b.classList.toggle('on', b.dataset.v === V2.half); });
    [['ae', ' m'], ['me', ' m'], ['asp', '%']].forEach(function (u) {
      q('wgp-use-' + u[0]).checked = V2.use[u[0]];
      q('wgp-th-' + u[0]).value = V2.th[u[0]]; q('wgp-th-' + u[0] + '-v').textContent = V2.th[u[0]] + u[1];
    });
    markPreset();
  }
  // Highlight the preset that matches the current settings (none if edited by hand).
  function markPreset() {
    var match = null;
    Object.keys(PRESETS).forEach(function (k) {
      var pr = PRESETS[k];
      var same = pr.rad === V2.rad && pr.half === V2.half && pr.maKm === V2.maKm &&
        ['ae', 'me', 'asp'].every(function (m) { return pr.use[m] === V2.use[m] && (!pr.use[m] || pr.th[m] === V2.th[m]); });
      if (same) match = k;
    });
    document.querySelectorAll('#wgp-preset button').forEach(function (b) { b.classList.toggle('on', b.dataset.v === match); });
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
    var nRuns = 0, km = 0, prev = false, runs = [];
    C.flag.forEach(function (f, j) {
      if (f && (j === 0 || !C.flag[j - 1])) runs.push({ a: j, b: j });
      if (f) runs[runs.length - 1].b = j;
    });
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
    // Predicted pour points: where each flagged stretch begins (going downstream).
    // A stretch that starts at the first point may really start further upstream,
    // outside the window, so its start is not a usable prediction.
    var preds = runs.map(function (r) { return { s: C.S[r.a], end: C.S[r.b], edge: r.a === 0 }; });
    // A stretch flagged from the first point is not a prediction (its start lies
    // upstream of the window), so only real starts get a diamond.
    preds.forEach(function (q) {
      if (q.edge || q.s < view[0] || q.s > view[1]) return;
      var qx = X(q.s), qy = Y(bedAt(q.s));
      el('path', { d: 'M' + qx + ',' + (qy - 9) + 'l7,9l-7,9l-7,-9z', fill: '#191919', stroke: '#fff', 'stroke-width': 1.5 }, svg);
    });
    var p = D.pp;
    if (p.s_km >= view[0] && p.s_km <= view[1]) {
      var px = X(p.s_km);
      el('line', { x1: px, x2: px, y1: M.t, y2: base, stroke: '#666', 'stroke-dasharray': '3 3' }, svg);
      el('circle', { cx: px, cy: Y(BED[p.i]), r: 5.5, fill: '#fff', stroke: '#191919', 'stroke-width': 2 }, svg);
      var right = px < W - 160;
      el('text', { x: px + (right ? 6 : -6), y: M.t + 10, 'text-anchor': right ? 'start' : 'end', style: 'fill:#191919;font-weight:600' }, svg).textContent = 'Pour point (dataset)';
    }
    ppStatus(preds, p.s_km);
    markPreset();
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
          V2.half === 'all' && radKey() === '10000' ? ['ae', 'me'] : []);
    track('wgp-asp', [C.asp], [''], V2.use.asp ? [V2.th.asp] : [], function (v) { return Math.round(v) + '%'; },
          V2.half === 'all' && radKey() === '10000' ? ['asp'] : []);
  }

  function tipV2(i) {
    var C = cpbSeries(), j = cpbNearest(D.s_km[i]), R0 = D.cpb.by_radius[radKey()], s = C.S[j];
    var near = D.checkpoints.filter(function (c) { return c.paper && Math.abs(c.s_km - s) < 0.6; })[0];
    var lr = function (k, u) { if (!R0[k].l) return '–'; return (R0[k].l[j] == null ? '–' : R0[k].l[j] + u) + ' / ' + (R0[k].r[j] == null ? '–' : R0[k].r[j] + u); };
    return '<b>km ' + s.toFixed(1) + '</b> · circle ' + (+radKey() / 1000) + ' km' + (C.flag[j] ? ' · <span style="color:#c4501a">flagged</span>' : '') + '<br>' +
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
    var poly = ol.geom.Polygon.circular([D.lon[i], D.lat[i]], +radKey(), 72).transform('EPSG:4326', 'EPSG:3857');
    if (!hoverCircle || !mapSrc.hasFeature(hoverCircle)) { hoverCircle = ourFeature('circle'); mapSrc.addFeature(hoverCircle); }
    hoverCircle.setGeometry(poly);
  }


  // ------------------------------------------------------------ v3: flood test (spill depth)
  // At each test point the valley is plugged with a disc; spill depth is how high
  // water upstream must rise before it gets around the plug. High-spill stretches
  // are where the river runs through high ground; the predicted pour point is the
  // start, end or deepest point of each stretch. Clicking the chart plugs the river
  // there and the map shows the lake that backs up behind the plug.
  function spillKey() { return String(D.spill.radii_m[Math.min(V3.r, D.spill.radii_m.length - 1)]); }
  function spillSeries() {
    var sp = D.spill, sd = sp.depth[spillKey()], NO = sp.no_escape, n = sd.length;
    var S = sp.i.map(function (i) { return D.s_km[i]; });
    var la = (sp.lake_km2 || {})[spillKey()] || sd.map(function () { return null; });
    if (V3.detect === 'basin') {
      // Basin outlet: water rises enough to pond, and the pond is wide and shallow.
      var ok = sd.map(function (v, j) {
        var a = la[j];
        return v != null && v !== NO && a != null && v >= V3.bSmin && a >= V3.bAmin && a / Math.max(v, 1) >= V3.bRatio;
      });
      var bruns = [];
      ok.forEach(function (f, j) {
        if (f && (j === 0 || !ok[j - 1])) bruns.push({ a: j, b: j });
        if (f) bruns[bruns.length - 1].b = j;
      });
      var outs = bruns.map(function (r) {
        var best = r.a; for (var j = r.a; j <= r.b; j++) if ((la[j] || 0) > (la[best] || 0)) best = j;
        return { s: S[best], end: S[best], k: best, edge: false, area: la[best] };
      });
      var chosen = null;
      if (outs.length) chosen = V3.bPick === 'largest' ? outs.reduce(function (m, o) { return o.area > m.area ? o : m; }) : outs[0];
      return { S: S, sd: sd, la: la, NO: NO, runs: bruns, preds: chosen ? [chosen] : [], others: outs.filter(function (o) { return o !== chosen; }), hi: ok };
    }
    var hi = sd.map(function (v) { return v != null && v >= V3.th; });
    var runs = [];
    hi.forEach(function (f, j) {
      if (f && (j === 0 || !hi[j - 1])) runs.push({ a: j, b: j });
      if (f) runs[runs.length - 1].b = j;
    });
    var minN = Math.max(1, Math.round(V3.minRun * 1000 / sp.step_m));
    runs = runs.filter(function (r) { return r.b - r.a + 1 >= minN; });
    var half = sp.step_m / 2000;
    var preds = runs.map(function (r) {
      if (V3.rule === 'start') return { s: S[r.a] - half, end: S[r.b], k: r.a, edge: r.a === 0 };
      if (V3.rule === 'end') return { s: S[r.b] + half, end: S[r.b] + half, k: r.b, edge: r.b === n - 1 };
      var best = r.a; for (var j = r.a; j <= r.b; j++) if ((sd[j] || 0) > (sd[best] || 0)) best = j;
      return { s: S[best], end: S[best], k: best, edge: false };
    });
    // For a run cut by the window edge the predicted point is unknown; keep its
    // span so the status line can say the pour point is inside it.
    preds.forEach(function (q, idx) { if (q.edge) { q.s = S[runs[idx].a]; q.end = S[runs[idx].b]; } });
    return { S: S, sd: sd, la: la, NO: NO, runs: runs, preds: preds, others: [], hi: hi };
  }
  function spillNearest(s) {
    var I = D.spill.i, best = 0;
    for (var j = 1; j < I.length; j++) if (Math.abs(D.s_km[I[j]] - s) < Math.abs(D.s_km[I[best]] - s)) best = j;
    return best;
  }

  function drawProfileV3() {
    var svg = document.getElementById('wgp-prof'); svg.innerHTML = '';
    W = svg.clientWidth; H = svg.clientHeight; if (W < 50 || H < 50) return;
    var S = D.s_km, BED = D.bed, Q = spillSeries(), stepHalf = D.spill.step_m / 2000;
    i0 = Math.max(0, nearestIdx(view[0]) - 1); i1 = Math.min(S.length - 1, nearestIdx(view[1]) + 1);
    var bedAt = function (s) { return BED[nearestIdx(s)]; };
    var finite = Q.sd.filter(function (v, j) { return v != null && v !== Q.NO && Q.S[j] >= view[0] - 1 && Q.S[j] <= view[1] + 1; });
    var cap = Math.max(V3.th * 2, 100, Math.min(1000, finite.length ? Math.max.apply(null, finite) : 100));
    var shown = function (v) { return v == null ? null : (v === Q.NO ? cap : Math.min(v, cap)); };
    var lo = Infinity, hi = -Infinity;
    for (var i = i0; i <= i1; i++) if (BED[i] != null) { lo = Math.min(lo, BED[i]); hi = Math.max(hi, BED[i]); }
    Q.S.forEach(function (s, j) { var v = shown(Q.sd[j]); if (v != null && s >= view[0] - 1 && s <= view[1] + 1) hi = Math.max(hi, bedAt(s) + v); });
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
    // spill level, as a step per test point
    var d = '';
    Q.S.forEach(function (s, j) {
      var v = shown(Q.sd[j]); if (v == null) return;
      var y = Y(bedAt(s) + v).toFixed(1);
      d += (d ? 'L' : 'M') + X(s - stepHalf).toFixed(1) + ',' + y + 'L' + X(s + stepHalf).toFixed(1) + ',' + y;
    });
    if (d) el('path', { d: d + 'L' + X(Q.S[Q.S.length - 1] + stepHalf).toFixed(1) + ',' + base + 'L' + X(Q.S[0] - stepHalf).toFixed(1) + ',' + base + 'Z', fill: V('--land') }, plot);
    var km = 0;
    Q.runs.forEach(function (r) {
      for (var j = r.a; j <= r.b; j++) {
        var s = Q.S[j], b = bedAt(s), top = b + (shown(Q.sd[j]) || 0);
        km += D.spill.step_m / 1000;
        el('rect', { x: X(s - stepHalf), width: Math.max(1, X(s + stepHalf) - X(s - stepHalf)), y: Y(top), height: Math.max(0, Y(Math.max(b, lo)) - Y(top)), fill: V('--rise'), 'fill-opacity': 0.75 }, plot);
      }
    });
    // no-escape points: a dashed cap marker
    Q.S.forEach(function (s, j) { if (Q.sd[j] === Q.NO) el('line', { x1: X(s - stepHalf), x2: X(s + stepHalf), y1: Y(bedAt(s) + cap), y2: Y(bedAt(s) + cap), stroke: '#191919', 'stroke-dasharray': '3 2' }, plot); });
    var bedD = ''; for (i = i0; i <= i1; i++) if (BED[i] != null) bedD += (bedD ? 'L' : 'M') + X(S[i]).toFixed(1) + ',' + Y(BED[i]).toFixed(1);
    el('path', { d: bedD + 'L' + X(S[i1]).toFixed(1) + ',' + base + 'L' + X(S[i0]).toFixed(1) + ',' + base + 'Z', fill: V('--river') }, plot);
    document.getElementById('wgp-flags3').textContent = '· ' + Q.runs.length + ' high-spill stretch' + (Q.runs.length === 1 ? '' : 'es') + ', ' + Math.round(km) + ' km';
    setZoomOut(view[0] <= S[0] + 1e-6 && view[1] >= S[S.length - 1] - 1e-6);
    // plug marker
    if (lake.k != null) {
      var ps = Q.S[lake.k];
      if (ps >= view[0] && ps <= view[1]) {
        el('line', { x1: X(ps), x2: X(ps), y1: M.t, y2: base, stroke: V('--river'), 'stroke-width': 2 }, svg);
        el('text', { x: X(ps) + 4, y: base - 6, style: 'fill:' + V('--river') + ';font-weight:600' }, svg).textContent = 'plug';
      }
    }
    (Q.others || []).forEach(function (q) {
      if (q.s < view[0] || q.s > view[1]) return;
      var qx = X(q.s), qy = Y(bedAt(q.s));
      el('path', { d: 'M' + qx + ',' + (qy - 8) + 'l6,8l-6,8l-6,-8z', fill: '#fff', stroke: '#191919', 'stroke-width': 1.5 }, svg);
    });
    Q.preds.forEach(function (q) {
      if (q.edge || q.s < view[0] || q.s > view[1]) return;
      var qx = X(q.s), qy = Y(bedAt(q.s));
      el('path', { d: 'M' + qx + ',' + (qy - 9) + 'l7,9l-7,9l-7,-9z', fill: '#191919', stroke: '#fff', 'stroke-width': 1.5 }, svg);
    });
    D.checkpoints.forEach(function (c) {
      if (c.s_km < view[0] || c.s_km > view[1] || c.rel === 'PP') return;
      el('circle', { cx: X(c.s_km), cy: Y(bedAt(c.s_km)), r: 2.5, fill: '#191919' }, svg);
    });
    var p = D.pp;
    if (p.s_km >= view[0] && p.s_km <= view[1]) {
      var px = X(p.s_km);
      el('line', { x1: px, x2: px, y1: M.t, y2: base, stroke: '#666', 'stroke-dasharray': '3 3' }, svg);
      el('circle', { cx: px, cy: Y(BED[p.i]), r: 5.5, fill: '#fff', stroke: '#191919', 'stroke-width': 2 }, svg);
      var right = px < W - 160;
      el('text', { x: px + (right ? 6 : -6), y: M.t + 10, 'text-anchor': right ? 'start' : 'end', style: 'fill:#191919;font-weight:600' }, svg).textContent = 'Pour point (dataset)';
    }
    ppStatus(Q.preds, p.s_km, 'wgp-ppstatus3', V3.tolKm);
    if (V3.detect === 'basin') {
      var nOut = Q.preds.length + (Q.others || []).length;
      document.getElementById('wgp-flags3').textContent = '· ' + nOut + ' basin outlet' + (nOut === 1 ? '' : 's');
    }
    // the expert's pick, if any
    var pk = getPicks()[D.id];
    if (pk && pk.s_km >= view[0] && pk.s_km <= view[1]) {
      var kx = X(pk.s_km), ky = Y(bedAt(pk.s_km));
      el('path', { d: 'M' + kx + ',' + (ky - 22) + 'l6,-10h-12z', fill: '#2e8b57' }, svg);
      el('line', { x1: kx, x2: kx, y1: ky - 22, y2: ky - 4, stroke: '#2e8b57', 'stroke-width': 2 }, svg);
      el('text', { x: kx + 8, y: ky - 26, style: 'fill:#1e6b40;font-weight:600' }, svg).textContent = 'your pick';
    }
    renderOutlets(Q);
    drawSpillTrack(Q, cap);
    drawLakeTrack(Q);
    hoverLayer(svg, base);
    // First time v3 shows this TD: plug at the predicted pour point closest to the dataset's.
    if (lake.autoFor !== D.id) {
      lake.autoFor = D.id;
      var cand = Q.preds.filter(function (q) { return !q.edge; });
      if (V3.detect !== 'basin') cand.sort(function (a, b) { return Math.abs(a.s - p.s_km) - Math.abs(b.s - p.s_km); });
      // The automatic plug doesn't move the map (the river view already shows it);
      // plugs the user clicks zoom to their lake.
      if (cand.length) setPlug(cand[0].k, null, true);
    }
  }

  function drawSpillTrack(Q, cap) {
    trackCross = [];
    var svg = document.getElementById('wgp-sd'); svg.innerHTML = '';
    var h = svg.clientHeight, m = { t: 6, b: 4 }, base = h - m.b, half = D.spill.step_m / 2000;
    var fy = function (v) { return m.t + (1 - Math.min(v, cap) / cap) * (base - m.t); };
    el('line', { x1: M.l, x2: W - M.r, y1: base, y2: base, stroke: V('--grid') }, svg);
    el('text', { x: M.l - 6, y: m.t + 8, 'text-anchor': 'end' }, svg).textContent = Math.round(conv(cap)) + (ft ? ' ft' : ' m');
    el('text', { x: M.l - 6, y: base, 'text-anchor': 'end' }, svg).textContent = '0';
    var cpv = el('clipPath', { id: 'wgp-sd-clip' }, el('defs', {}, svg));
    el('rect', { x: M.l, y: 0, width: Math.max(0, W - M.l - M.r), height: h }, cpv);
    var gg = el('g', { 'clip-path': 'url(#wgp-sd-clip)' }, svg);
    Q.S.forEach(function (s, j) {
      var v = Q.sd[j]; if (v == null) return;
      var top = fy(v === Q.NO ? cap : v);
      el('rect', { x: X(s - half) + 0.5, width: Math.max(1, X(s + half) - X(s - half) - 1), y: top, height: Math.max(0, base - top),
                   fill: Q.hi[j] ? V('--rise') : V('--land'), 'fill-opacity': v === Q.NO ? 0.45 : 1 }, gg);
    });
    var thr = V3.detect === 'basin' ? V3.bSmin : V3.th;
    el('line', { x1: M.l, x2: W - M.r, y1: fy(thr), y2: fy(thr), stroke: V('--rise'), 'stroke-dasharray': '4 3' }, svg);
    if (D.pp.s_km >= view[0] && D.pp.s_km <= view[1]) el('line', { x1: X(D.pp.s_km), x2: X(D.pp.s_km), y1: m.t, y2: base, stroke: '#666', 'stroke-dasharray': '3 3' }, svg);
    trackCross.push(el('line', { y1: m.t, y2: base, stroke: '#191919', visibility: 'hidden' }, svg));
  }

  // ---- expert picks: which point is the real pour point (saved in this browser)
  function getPicks() { try { return JSON.parse(localStorage.getItem('wgp-picks') || '{}'); } catch (e) { return {}; } }
  function savePick(pick) {
    var all = getPicks(); all[pick.td] = pick;
    try { localStorage.setItem('wgp-picks', JSON.stringify(all)); } catch (e) {}
    drawProfile();
  }
  function clearPick(id) { var all = getPicks(); delete all[id]; try { localStorage.setItem('wgp-picks', JSON.stringify(all)); } catch (e) {} drawProfile(); }
  function makePick(source, k) {
    // k: index into spill test points (null = the dataset's pour point)
    var sp = D.spill, key = spillKey();
    var station = k == null ? D.pp.i : sp.i[k];
    return {
      td: D.id, river: document.getElementById('wgp-title').textContent.replace(' — elevation profile', ''),
      source: source, s_km: k == null ? D.pp.s_km : D.s_km[station],
      lon: k == null ? D.pp.lon : D.lon[station], lat: k == null ? D.pp.lat : D.lat[station],
      spill_m: k == null ? null : sp.depth[key][k], lake_km2: k == null ? null : (sp.lake_km2 || {})[key] ? sp.lake_km2[key][k] : null,
      plug_r_m: +key, dataset_pp_s_km: D.pp.s_km, dataset_pp: [D.pp.lon, D.pp.lat],
      settings: { detect: V3.detect, bSmin: V3.bSmin, bRatio: V3.bRatio, bAmin: V3.bAmin, bPick: V3.bPick },
      picked_at: new Date().toISOString(),
    };
  }
  function downloadPicks() {
    var all = getPicks(), list = Object.keys(all).map(function (k) { return all[k]; });
    var blob = new Blob([JSON.stringify({ format: 1, picks: list }, null, 2)], { type: 'application/json' });
    var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'watergap-pour-point-picks.json';
    document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 0);
  }
  function renderOutlets(Q) {
    var box = document.getElementById('wgp-outlets');
    if (mode() !== 'v3' || V3.detect !== 'basin') { box.classList.add('hide'); return; }
    box.classList.remove('hide');
    var key = spillKey(), sd = D.spill.depth[key];
    var all = Q.preds.concat(Q.others || []).map(function (o) {
      var v = sd[o.k]; return { k: o.k, s: o.s, spill: v, area: o.area, vol: (v || 0) * (o.area || 0), predicted: Q.preds.indexOf(o) >= 0 };
    });
    all.sort(function (a, b) { return b.vol - a.vol; });
    var top = all.slice(0, 3), pick = getPicks()[D.id], nAll = all.length;
    setMarks(top.map(function (o, r) { return { k: o.k, s: o.s, rank: r + 1, predicted: o.predicted }; }));
    var near = function (s) { return pick && Math.abs(pick.s_km - s) < 0.6; };
    var rows = top.map(function (o, r) {
      return '<tr class="' + (near(o.s) ? 'picked' : '') + '"><td>#' + (r + 1) + '</td><td class="n">km ' + o.s.toFixed(1) + '</td>' +
        '<td class="n">' + fmt(o.spill) + '</td><td class="n">' + (o.area == null ? '–' : o.area.toFixed(o.area < 10 ? 1 : 0)) + ' km²</td>' +
        '<td>' + (o.predicted ? '◆ predicted' : '') + '</td>' +
        '<td><button data-act="lake" data-k="' + o.k + '">Lake</button> <button class="pick" data-act="pick" data-k="' + o.k + '" data-rank="' + (r + 1) + '">Pick</button></td></tr>';
    }).join('');
    box.innerHTML = '<b>Candidate pour points</b> <span class="k">top ' + top.length + ' of ' + nAll + ' outlets, by spill × lake area</span>' +
      (top.length ? '<table><tr class="k"><td></td><td class="n">where</td><td class="n">spill</td><td class="n">lake</td><td></td><td></td></tr>' + rows + '</table>'
                  : '<div class="k" style="margin:4px 0">No basin outlets with these settings.</div>') +
      '<div class="row2"><button class="pick" data-act="dataset">Dataset pour point is right</button>' +
      (pick ? '<span>✓ Your pick: <b>km ' + pick.s_km.toFixed(1) + '</b> <span class="k">(' + pick.source + ')</span></span> <button data-act="clear">Clear</button>'
            : '<span class="k">No pick yet. Or click the chart, then “Pick plugged point”.</span>') +
      '<span style="flex:1"></span><button data-act="download" title="Save every pick made in this browser as a JSON file">Download picks (' + Object.keys(getPicks()).length + ')</button></div>';
  }

  function drawLakeTrack(Q) {
    var svg = document.getElementById('wgp-la'); svg.innerHTML = '';
    var h = svg.clientHeight, m = { t: 6, b: 4 }, base = h - m.b, half = D.spill.step_m / 2000;
    var vals = Q.la.filter(function (v, j) { return v != null && Q.S[j] >= view[0] - 1 && Q.S[j] <= view[1] + 1; });
    var cap = Math.max(5, Math.min(50, vals.length ? Math.max.apply(null, vals) : 5));
    var fy = function (v) { return m.t + (1 - Math.min(v, cap) / cap) * (base - m.t); };
    el('line', { x1: M.l, x2: W - M.r, y1: base, y2: base, stroke: V('--grid') }, svg);
    el('text', { x: M.l - 6, y: m.t + 8, 'text-anchor': 'end' }, svg).textContent = Math.round(cap) + ' km²';
    el('text', { x: M.l - 6, y: base, 'text-anchor': 'end' }, svg).textContent = '0';
    var cpv = el('clipPath', { id: 'wgp-la-clip' }, el('defs', {}, svg));
    el('rect', { x: M.l, y: 0, width: Math.max(0, W - M.l - M.r), height: h }, cpv);
    var gg = el('g', { 'clip-path': 'url(#wgp-la-clip)' }, svg);
    var basinOk = V3.detect === 'basin' ? Q.hi : Q.S.map(function (s, j) {
      var v = Q.sd[j], a = Q.la[j];
      return v != null && v !== Q.NO && a != null && v >= V3.bSmin && a >= V3.bAmin && a / Math.max(v, 1) >= V3.bRatio;
    });
    Q.S.forEach(function (s, j) {
      var a = Q.la[j]; if (a == null) return;
      var top = fy(a);
      el('rect', { x: X(s - half) + 0.5, width: Math.max(1, X(s + half) - X(s - half) - 1), y: top, height: Math.max(0, base - top),
                   fill: basinOk[j] ? V('--rise') : V('--land') }, gg);
    });
    if (V3.detect === 'basin') el('line', { x1: M.l, x2: W - M.r, y1: fy(V3.bAmin), y2: fy(V3.bAmin), stroke: V('--rise'), 'stroke-dasharray': '4 3' }, svg);
    if (D.pp.s_km >= view[0] && D.pp.s_km <= view[1]) el('line', { x1: X(D.pp.s_km), x2: X(D.pp.s_km), y1: m.t, y2: base, stroke: '#666', 'stroke-dasharray': '3 3' }, svg);
    trackCross.push(el('line', { y1: m.t, y2: base, stroke: '#191919', visibility: 'hidden' }, svg));
  }

  function tipV3(i) {
    var j = spillNearest(D.s_km[i]), sp = D.spill, NO = sp.no_escape;
    var fmtSd = function (v) { return v == null ? '–' : v === NO ? '∞' : fmt(v); };
    var all = sp.radii_m.map(function (r) { return (r / 1000) + ' km: ' + fmtSd(sp.depth[String(r)][j]); }).join(' · ');
    return '<b>km ' + D.s_km[sp.i[j]].toFixed(1) + '</b><br>' +
      '<span class="k">River bed</span> ' + fmt(D.bed[sp.i[j]]) + '<br>' +
      '<span class="k">Spill depth (' + (+spillKey() / 1000) + ' km plug)</span> ' + fmtSd(sp.depth[spillKey()][j]) + '<br>' +
      (function () {
        var a = (sp.lake_km2 || {})[spillKey()], v = sp.depth[spillKey()][j];
        if (!a || a[j] == null) return '';
        return '<span class="k">Lake below spill</span> ' + a[j] + ' km²' + (v && v !== NO ? ' · ' + (a[j] / Math.max(v, 1)).toFixed(2) + ' km²/m' : '') + '<br>';
      })() +
      '<span class="k">Other plug sizes</span> ' + all + '<br>' +
      '<span class="k">Click to plug the river here</span>';
  }

  // ---- lake overlay
  function utmCode(epsg) {
    var code = 'EPSG:' + epsg;
    if (!proj4.defs(code)) {
      var zone = epsg % 100, south = epsg >= 32700;
      proj4.defs(code, '+proj=utm +zone=' + zone + (south ? ' +south' : '') + ' +datum=WGS84 +units=m +no_defs');
      ol.proj.proj4.register(proj4);
    }
    return code;
  }
  function loadGrid() {
    if (lake.grid && lake.grid.id === D.id) return Promise.resolve(lake.grid);
    if (lake.loading && lake.loading.id === D.id) return lake.loading.p;
    var g = D.spill.grid, id = D.id;
    var p = fetch(BASE + g.file + '?h=' + (manifest[id] ? manifest[id].h : '')).then(function (r) {
      if (!r.ok) throw new Error('terrain HTTP ' + r.status); return r.blob();
    }).then(function (b) {
      return createImageBitmap(b, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    }).then(function (bmp) {
      var c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
      var cx = c.getContext('2d'); cx.drawImage(bmp, 0, 0);
      var px = cx.getImageData(0, 0, bmp.width, bmp.height).data, n = bmp.width * bmp.height;
      var z = new Int32Array(n);
      for (var q = 0; q < n; q++) z[q] = (px[4 * q] << 8 | px[4 * q + 1]) - g.z_offset;
      var code = utmCode(g.epsg);
      var rc = D.lon.map(function (lo, i) {
        var xy = proj4('EPSG:4326', code, [lo, D.lat[i]]);
        return [Math.round((g.y1 - xy[1]) / g.res_m), Math.round((xy[0] - g.x0) / g.res_m)];
      });
      lake.grid = { id: id, z: z, w: bmp.width, h: bmp.height, rc: rc, code: code };
      return lake.grid;
    });
    lake.loading = { id: id, p: p };
    return p;
  }
  // Fill from just upstream of the plug through every cell below `level` (4-connected),
  // never entering the plug disc. Returns the mask and whether it reached downstream.
  function floodLake(G, k, level) {
    var sp = D.spill, r = +spillKey(), res = sp.grid.res_m, st = Math.round((r + 300) / D.station_m);
    var kStation = sp.i[k], ku = kStation - st, kd = kStation + st;
    if (ku < 0) ku = 0; if (kd >= D.s_km.length) kd = D.s_km.length - 1;
    var w = G.w, h = G.h, z = G.z, mask = new Uint8Array(w * h), stack = new Int32Array(w * h), top = 0;
    var r0 = G.rc[kStation][0], c0 = G.rc[kStation][1], rr = (r / res) * (r / res);
    var inPlug = function (row, col) { var a = row - r0, b = col - c0; return a * a + b * b <= rr; };
    var su = G.rc[ku], sdn = G.rc[kd];
    for (var dr = -1; dr <= 1; dr++) for (var dc = -1; dc <= 1; dc++) {
      var rr2 = su[0] + dr, cc2 = su[1] + dc;
      if (rr2 >= 0 && rr2 < h && cc2 >= 0 && cc2 < w && !inPlug(rr2, cc2)) { var q0 = rr2 * w + cc2; if (!mask[q0]) { mask[q0] = 1; stack[top++] = q0; } }
    }
    var cells = 0, minZ = Infinity, edge = false, rmin = h, rmax = -1, cmin = w, cmax = -1;
    while (top > 0) {
      var q = stack[--top], row = (q / w) | 0, col = q - row * w;
      cells++; if (z[q] < minZ) minZ = z[q];
      if (row < rmin) rmin = row; if (row > rmax) rmax = row; if (col < cmin) cmin = col; if (col > cmax) cmax = col;
      if (row === 0 || col === 0 || row === h - 1 || col === w - 1) edge = true;
      var nb = [q - w, q + w, col > 0 ? q - 1 : -1, col < w - 1 ? q + 1 : -1];
      for (var t = 0; t < 4; t++) {
        var n2 = nb[t]; if (n2 < 0 || n2 >= w * h || mask[n2]) continue;
        var nr = (n2 / w) | 0, nc = n2 - nr * w;
        if (z[n2] < level && !inPlug(nr, nc)) { mask[n2] = 1; stack[top++] = n2; }
      }
    }
    var reached = false;
    for (dr = -1; dr <= 1 && !reached; dr++) for (dc = -1; dc <= 1; dc++) {
      var rr3 = sdn[0] + dr, cc3 = sdn[1] + dc;
      if (rr3 >= 0 && rr3 < h && cc3 >= 0 && cc3 < w && mask[rr3 * w + cc3]) { reached = true; break; }
    }
    return { mask: mask, cells: cells, minZ: minZ, reached: reached, edge: edge, box: [rmin, rmax, cmin, cmax] };
  }
  function setPlug(k, levelAbove, noFit) {
    if (!D || !D.spill || k == null) return;
    lake.fitPending = !noFit && lake.k !== k; lake.k = k;
    var sd = D.spill.depth[spillKey()][k];
    var spillAbove = (sd == null || sd === D.spill.no_escape) ? null : sd;
    lake.spillAbove = spillAbove;
    // Default: just below the spill level = the fullest lake that still stays behind the plug.
    lake.level = levelAbove != null ? levelAbove : (spillAbove != null ? Math.max(0, spillAbove - 2) : 300);
    var sl = document.getElementById('wgp-level');
    sl.max = Math.max(600, (spillAbove || 0) + 200); sl.value = lake.level;
    drawProfile();
    renderLake();
  }
  var lakeRaf = 0;
  function renderLake() {
    cancelAnimationFrame(lakeRaf);
    lakeRaf = requestAnimationFrame(function () {
      if (!D || lake.k == null || mode() !== 'v3') return;
      var info = document.getElementById('wgp-lake-info');
      info.textContent = 'Loading terrain…';
      loadGrid().then(function (G) {
        if (!D || G.id !== D.id || lake.k == null) return;
        var kStation = D.spill.i[lake.k], bed = D.bed[kStation], level = bed + lake.level;
        var res = floodLake(G, lake.k, level), m = res.mask;
        var c = document.createElement('canvas'); c.width = G.w; c.height = G.h;
        var cx = c.getContext('2d'), img = cx.createImageData(G.w, G.h), a = img.data;
        for (var q = 0; q < m.length; q++) if (m[q]) { a[4 * q] = 37; a[4 * q + 1] = 125; a[4 * q + 2] = 224; a[4 * q + 3] = 150; }
        cx.putImageData(img, 0, 0);
        var g = D.spill.grid, ext = [g.x0, g.y1 - G.h * g.res_m, g.x0 + G.w * g.res_m, g.y1];
        var src = new ol.source.ImageStatic({ url: c.toDataURL(), imageExtent: ext, projection: G.code });
        if (!lake.layer) { lake.layer = new ol.layer.Image({ source: src, zIndex: 99980 }); map.addLayer(lake.layer); }
        else lake.layer.setSource(src);
        // plug disc on the map
        var poly = ol.geom.Polygon.circular([D.lon[kStation], D.lat[kStation]], +spillKey(), 72).transform('EPSG:4326', 'EPSG:3857');
        if (!lake.plugF || !mapSrc.hasFeature(lake.plugF)) { lake.plugF = ourFeature('plug'); mapSrc.addFeature(lake.plugF); }
        lake.plugF.setGeometry(poly);
        // A new plug: zoom the map to the plug and its lake (above the drawer).
        if (lake.fitPending) {
          lake.fitPending = false;
          var bx = res.box, pe = poly.getExtent();
          var ll = ol.proj.transform([g.x0 + bx[2] * g.res_m, g.y1 - (bx[1] + 1) * g.res_m], G.code, 'EPSG:3857');
          var ur = ol.proj.transform([g.x0 + (bx[3] + 1) * g.res_m, g.y1 - bx[0] * g.res_m], G.code, 'EPSG:3857');
          var e2 = ol.extent.extend(ol.extent.boundingExtent([ll, ur]), pe);
          map.getView().fit(e2, { padding: [90, 320, root.clientHeight + 30, 60], duration: 400, maxZoom: 14 });
        }
        var area = res.cells * g.res_m * g.res_m / 1e6, depth = level - res.minZ;
        document.getElementById('wgp-level-v').textContent = '+' + fmt(lake.level).replace(' ', ' ');
        info.textContent = 'Plug at km ' + D.s_km[kStation].toFixed(1) + ' (' + (+spillKey() / 1000) + ' km disc) · spill level ' +
          (lake.spillAbove == null ? 'not reached within 30 km' : '+' + fmt(lake.spillAbove)) + ' · lake ' + area.toFixed(area < 10 ? 1 : 0) + ' km², up to ' +
          fmt(depth) + ' deep · ' + (res.reached ? 'water gets around the plug' : 'water stays behind the plug') + (res.edge ? ' (reaches the edge of the terrain grid)' : '');
      }).catch(function (e) { info.textContent = 'Could not load terrain (' + e.message + ').'; });
    });
  }
  function clearLake() {
    if (lake.layer && typeof map !== 'undefined') { map.removeLayer(lake.layer); }
    lake.layer = null;
    if (lake.plugF && mapSrc && mapSrc.hasFeature(lake.plugF)) mapSrc.removeFeature(lake.plugF);
    lake.plugF = null; lake.k = null;
    var info = document.getElementById('wgp-lake-info');
    if (info) info.textContent = 'Click the chart to plug the river there and see the lake that backs up behind it.';
    var lv = document.getElementById('wgp-level-v'); if (lv) lv.textContent = '';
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
  document.getElementById('wgp-rad').addEventListener('input', function (e) {
    V2.rad = +e.target.value; document.getElementById('wgp-rad-v').textContent = (V2.rad / 1000) + ' km';
    if (D) { drawProfile(); if (hoverCircle && D.cpb) mapCircle(cpbNearest(D.s_km[D.pp.i])); }
  });
  document.getElementById('wgp-ma').addEventListener('change', function (e) { V2.maKm = +e.target.value; if (D) drawProfile(); });
  document.getElementById('wgp-preset').addEventListener('click', function (ev) {
    var b = ev.target.closest('button'); if (!b) return;
    applyPreset(b.dataset.v); if (D) { drawProfile(); legend(); }
  });
  (function () {
    var q = function (id) { return document.getElementById(id); };
    q('wgp-plug').addEventListener('input', function (e) {
      V3.r = +e.target.value;
      var r = D && D.spill ? D.spill.radii_m[Math.min(V3.r, D.spill.radii_m.length - 1)] : [500, 1000, 1500, 2000, 3000][V3.r];
      q('wgp-plug-v').textContent = (r / 1000) + ' km';
      if (D && mode() === 'v3') { drawProfile(); if (lake.k != null) setPlug(lake.k, null); }
    });
    var bRedraw = function () { if (D && mode() === 'v3') { drawProfile(); legend(); } };
    q('wgp-detect').addEventListener('click', function (ev) {
      var b = ev.target.closest('button'); if (!b) return;
      document.querySelectorAll('#wgp-detect button').forEach(function (x) { x.classList.toggle('on', x === b); });
      V3.detect = b.dataset.v;
      q('wgp-basin-ctl').style.display = V3.detect === 'basin' ? 'contents' : 'none';
      q('wgp-spill-ctl').style.display = V3.detect === 'basin' ? 'none' : 'contents';
      bRedraw();
    });
    q('wgp-b-pick').addEventListener('click', function (ev) {
      var b = ev.target.closest('button'); if (!b) return;
      document.querySelectorAll('#wgp-b-pick button').forEach(function (x) { x.classList.toggle('on', x === b); });
      V3.bPick = b.dataset.v; bRedraw();
    });
    q('wgp-b-smin').addEventListener('input', function (e) { V3.bSmin = +e.target.value; q('wgp-b-smin-v').textContent = V3.bSmin + ' m'; bRedraw(); });
    q('wgp-b-ratio').addEventListener('input', function (e) { V3.bRatio = +e.target.value; q('wgp-b-ratio-v').textContent = V3.bRatio.toFixed(2) + ' km²/m'; bRedraw(); });
    q('wgp-b-amin').addEventListener('input', function (e) { V3.bAmin = +e.target.value; q('wgp-b-amin-v').textContent = V3.bAmin + ' km²'; bRedraw(); });
    q('wgp-th-sd').addEventListener('input', function (e) { V3.th = +e.target.value; q('wgp-th-sd-v').textContent = V3.th + ' m'; if (D) drawProfile(); });
    q('wgp-minrun').addEventListener('change', function (e) { V3.minRun = +e.target.value; if (D) drawProfile(); });
    q('wgp-tol3').addEventListener('change', function (e) { V3.tolKm = +e.target.value; if (D) drawProfile(); });
    q('wgp-rule').addEventListener('click', function (ev) {
      var b = ev.target.closest('button'); if (!b) return;
      document.querySelectorAll('#wgp-rule button').forEach(function (x) { x.classList.toggle('on', x === b); });
      V3.rule = b.dataset.v; if (D) drawProfile();
    });
    q('wgp-level').addEventListener('input', function (e) { lake.level = +e.target.value; renderLake(); });
    q('wgp-lake-spill').addEventListener('click', function () { if (lake.k != null) setPlug(lake.k, null); });
    q('wgp-outlets').addEventListener('click', function (ev) {
      var b = ev.target.closest('button'); if (!b || !D) return;
      var act = b.dataset.act, k = b.dataset.k != null ? +b.dataset.k : null;
      if (act === 'lake') setPlug(k, null);
      else if (act === 'pick') savePick(makePick('outlet #' + b.dataset.rank, k));
      else if (act === 'dataset') savePick(makePick('dataset pour point', null));
      else if (act === 'clear') clearPick(D.id);
      else if (act === 'download') downloadPicks();
    });
    q('wgp-lake-pick').addEventListener('click', function () {
      if (!D || lake.k == null) { q('wgp-lake-info').textContent = 'Click the chart first to plug the river at the point you want to pick.'; return; }
      savePick(makePick('plugged point', lake.k));
    });
    q('wgp-lake-hide').addEventListener('click', function () { clearLake(); if (D) drawProfile(); q('wgp-lake-info').textContent = 'Click the chart to plug the river there and see the lake that backs up behind it.'; });
  })();
  document.getElementById('wgp-tol').addEventListener('change', function (e) { V2.tolKm = +e.target.value; if (D) drawProfile(); });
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
    // Profile first, then the info box once the layers are in: a shared link shows both.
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

  function hidePopup() {
    if (typeof overlay !== 'undefined' && overlay.setPosition) overlay.setPosition(undefined);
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
        // The drawer replaces the info box: hide it (the deep link keeps it, see below).
        b.onclick = function (e) { e.preventDefault(); open(id); hidePopup(); };
        row.insertBefore(b, link);
      });
    },
    link: tdLink,
    open: open,
    close: close,
  };
})();
