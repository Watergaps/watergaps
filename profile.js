/* Elevation profiles for transverse drainages.
 *
 * Adds a "📈 Elevation profile" button to map popups for TDs that have a
 * precomputed profile, and draws it in a drawer along the bottom of the map:
 * the river bed and the flood test (how high water would rise behind a plug
 * at each point before it found a way around), the basin outlets it finds,
 * and the lake behind a plug on the map. Data comes from static JSON made by
 * tools/wgprofile. No libraries; needs the page's global `map` (OpenLayers).
 *
 * Earlier algorithms (v1 cross-lines, v2 circular point buffers) are in git
 * at tag algos-v1-v2-v3.
 */
(function () {
  'use strict';
  // The pure logic lives in wgp-core.js (loaded first; unit-tested in tests/js).
  var C = window.WGPCore;
  var niceTicks = C.niceTicks, riverName = C.riverName, autoPlug = C.autoPlug, fmtVol = C.fmtVol, fmtN = C.fmtN,
    esc = C.esc, samePick = C.samePick, reviewOf = C.reviewOf, searchText = C.searchText, bestLake = C.bestLake,
    lakeCells = C.lakeCells, encodePoly = C.encodePoly, decodePoly = C.decodePoly, inBox = C.inBox, inPoly = C.inPoly,
    inRegion = C.inRegion, LINK_KEYS = C.LINK_KEYS, LAKE_SORT = C.LAKE_SORT, LAKE_FLAG = C.LAKE_FLAG;
  // ... and these read the open river (D) and the detection settings (opt).
  function nearestSpill(s) { return C.nearestSpill(D, s); }
  var spillNearest = nearestSpill;
  function spillSeries() { return C.spillSeries(D, opt, spillKey()); }
  function rankedOutlets(Q) { return C.rankedOutlets(D, Q, spillKey(), opt.detect); }
  function floodLake(G, k, level) { return C.floodLake(G, D.spill.i[k], D.s_km.length, +spillKey(), level); }
  function tdLink(id, st) { return C.buildLink(location.href, id, st); }
  function linkState() { return C.parseLink(location.search); }
  function shareUrl(id, link) {   // the river's share page when it has one, else the map link
    var f = manifest && manifest[id] && manifest[id].f;
    return f && sharePages[f] ? C.shareUrlFor(link, f, BASE, location.href) : link;
  }

  // Where profiles live, first match wins:
  //   ?profiles=<url>                      explicit override, for testing
  //   tools/wgprofile/out/                 on localhost: the local pipeline output
  //   <meta name="wgp-profiles" content>   a site's own setting (e.g. a test site's bucket)
  //   profiles/v1/ next to this page       a site that hosts its own profiles
  //   R2 bucket profiles/v1/               the published set
  var qp = new URLSearchParams(location.search).get('profiles');
  var LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  var META = document.querySelector('meta[name="wgp-profiles"]');
  var R2 = 'https://pub-cd860c4a373e4093b459558baa5eb15f.r2.dev/profiles/v1/';
  var candidates = qp ? [qp] : LOCAL ? ['tools/wgprofile/out/']
    : (META && META.content ? [META.content] : []).concat(['profiles/v1/', R2]);   // the meta first, the rest as fallbacks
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
  // Share pages (og.json lists them): a river's page carries its link-preview tags
  // (title, picture) and sends the visitor on to this map. Copy link hands it out.
  var sharePages = {};
  manifestReady.then(function () {
    return fetch(BASE + 'og.json', { cache: 'no-cache' }).then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) { (j && j.pages || []).forEach(function (s) { sharePages[s] = true; }); });
  }).catch(function () {});

  // ------------------------------------------------------------ styles + DOM
  var css = `
  #wgp { position:absolute; left:0; right:0; bottom:0; height:min(46vh, 430px); min-height:300px; box-sizing:border-box; z-index:3000;
    background:#fff; border-top:1px solid #ccc; box-shadow:0 -2px 10px rgba(0,0,0,.15);
    font-family:'Segoe UI',Tahoma,Geneva,Verdana,sans-serif; color:#191919; display:none; flex-direction:column;
    --river:#257de0; --rise:#f47230; --land:#d8cfbf;
    --grid:#e6e4df; --t2:#666; }
  #wgp.open { display:flex; }
  #wgp .wgp-nav { display:inline-flex; align-items:center; gap:2px; }
  #wgp .wgp-nav button { border:1px solid #ccc; background:#fff; border-radius:3px; padding:2px 7px; font-size:11px; cursor:pointer; color:#333; }
  #wgp .wgp-nav button:disabled { color:#bbb; cursor:default; }
  #wgp .wgp-nav #wgp-pos { min-width:54px; text-align:center; color:var(--t2); font-size:11px; }
  #wgp-rl-open { position:absolute; left:8px; top:170px; z-index:2990; border:1px solid #bbb; background:#fff; border-radius:4px;
    padding:5px 9px; font:600 12px 'Segoe UI',Tahoma,sans-serif; cursor:pointer; box-shadow:0 1px 4px rgba(0,0,0,.2); }
  #wgp-rl { position:fixed; left:0; top:0; bottom:0; width:360px; z-index:2995; background:#fff; border-right:1px solid #ccc;
    box-shadow:2px 0 8px rgba(0,0,0,.12); display:none; flex-direction:column; font:12px 'Segoe UI',Tahoma,Geneva,Verdana,sans-serif; color:#191919; }
  #wgp-rl .rows { flex:1 1 auto; min-height:0; overflow-y:auto; }
  #wgp-rl.open { display:flex; }
  #wgp-rl .hd { display:flex; align-items:center; gap:8px; padding:6px 8px; border-bottom:1px solid #eee; }
  #wgp-rl .hd b { font-size:13px; } #wgp-rl .hd .sp { flex:1; }
  #wgp-rl .hd button { border:0; background:none; font-size:14px; cursor:pointer; color:#888; }
  #wgp-rl .ctl { display:flex; flex-wrap:wrap; gap:6px; padding:6px 8px; border-bottom:1px solid #eee; }
  #wgp-rl .ctl input { flex:1 1 100%; box-sizing:border-box; padding:4px 6px; border:1px solid #ccc; border-radius:3px; font-size:12px; }
  #wgp-rl .ctl select { font-size:11px; padding:2px; border:1px solid #ccc; border-radius:3px; max-width:118px; }
  #wgp-rl #wgp-rl-region { max-width:170px; }
  #wgp-rl .mini { font-size:11px; padding:1px 6px; border:1px solid #ccc; background:#fff; border-radius:3px; cursor:pointer; }
  #wgp-rl .rows { overflow:auto; min-height:60px; }
  #wgp-rl .row { display:grid; grid-template-columns:1fr auto auto; gap:2px 8px; padding:5px 8px; border-bottom:1px solid #f2f2f2; cursor:pointer; }
  /* one height per row (the list draws only the rows in view, placed by index) */
  #wgp-rl .row[data-i] { box-sizing:border-box; height:41px; overflow:hidden; }
  #wgp-rl .rows.lk .row[data-i] { height:57px; }
  #wgp-rl .row:hover { background:#f5f8fc; }
  #wgp-rl .row .lk { color:#222; font-weight:600; text-align:right; white-space:nowrap; font-variant-numeric:tabular-nums; }
  #wgp-rl .row .lk2 { grid-column:1 / span 2; color:#555; font-size:10.5px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; font-variant-numeric:tabular-nums; }
  #wgp-rl .row .est { color:#8a8f98; }
  #wgp-rl .row .fl { display:inline-block; margin-left:3px; padding:0 4px; border-radius:7px; background:#fdf1e7; color:#9a4a12; font-size:9.5px; font-weight:600; line-height:13px; }
  #wgp-rl .row.cur { background:#e6effa; box-shadow:inset 3px 0 0 #257de0; }
  #wgp-rl .row .nm { font-weight:600; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  #wgp-rl .row .rg { grid-column:1; color:#777; font-size:11px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  #wgp-rl .row .km { color:#555; text-align:right; } #wgp-rl .row .dm { color:#999; font-size:10px; text-align:right; }
  #wgp-rl .row .pk { grid-row:1 / span 2; grid-column:3; align-self:center; color:#1e6b40; font-weight:700; min-width:26px; text-align:right; }
  #wgp-rl .foot { padding:5px 8px; color:#777; font-size:11px; border-top:1px solid #eee; }
  #wgp header { display:flex; align-items:center; gap:14px; padding:6px 12px; border-bottom:1px solid #eee; font-size:12px; flex-wrap:nowrap; }
  #wgp header > * { flex-shrink:0; }
  #wgp header h2 { margin:0; font-size:14px; font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; min-width:80px; flex-shrink:1; }
  #wgp header .sub { color:var(--t2); font-size:11px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; min-width:0; flex-shrink:100; }
  #wgp header .sp { flex:1 1 0; min-width:0; }
  #wgp .seg { display:inline-flex; border:1px solid #ccc; border-radius:3px; overflow:hidden; }
  #wgp .seg button { border:0; background:#fff; padding:3px 8px; font-size:11px; cursor:pointer; color:#333; }
  #wgp .seg button.on { background:#444; color:#fff; }
  #wgp .x { border:0; background:transparent; font-size:16px; cursor:pointer; color:#888; }
  #wgp .x:hover { color:#222; }
  #wgp .body { flex:1; display:flex; min-height:0; }
  #wgp .main { flex:3; display:flex; flex-direction:column; min-width:0; min-height:0; position:relative; }
  #wgp .side { flex:1.1; display:flex; flex-direction:column; border-left:1px solid #eee; min-width:220px; min-height:0; overflow-y:auto; overflow-x:hidden; }
  #wgp svg { display:block; width:100%; font-size:10.5px; user-select:none; min-height:0; }
  #wgp svg text { fill:var(--t2); }
  #wgp .grid line { stroke:var(--grid); }
  #wgp .cap { font-size:11px; color:var(--t2); padding:2px 10px; }
  #wgp .legend { display:flex; gap:12px; flex-wrap:wrap; font-size:11px; padding:2px 10px 4px; color:#333; }
  #wgp .tools { display:flex; align-items:center; gap:10px; font-size:11px; color:#333; padding:0 10px 2px; }
  #wgp .tools input[type=range] { width:140px; accent-color:#f47230; }
  #wgp .tools b { min-width:58px; display:inline-block; }
  #wgp .tools .sp { flex:1; }
  #wgp .tools.wrap { flex-wrap:wrap; row-gap:3px; }
  #wgp .tools.wrap input[type=range] { width:80px; }
  #wgp .tools.wrap b { min-width:36px; }
  #wgp .tools select { font-size:11px; }
  #wgp .tools label { white-space:nowrap; }
  #wgp #wgp-lake-stats { padding-top:1px; }
  #wgp #wgp-lake-info { flex:1 1 0; min-width:0; color:#333; height:18px; overflow:hidden;
    display:flex; flex-wrap:wrap; align-content:flex-start; align-items:center; gap:2px 4px; }
  #wgp .wgp-chip { white-space:nowrap; padding:1px 7px; border-radius:9px; background:#f1f3f5; line-height:15px; }
  #wgp .wgp-chip b { min-width:0; display:inline; }
  #wgp .wgp-chip.ok { background:#e6f4ea; color:#1e6b40; }
  #wgp .wgp-chip.warn { background:#fdecea; color:#a1260d; font-weight:600; }
  #wgp .wgp-chip.note { background:none; color:#666; padding-left:2px; }
  #wgp .wgp-lv { position:relative; display:inline-block; vertical-align:middle; }
  #wgp #wgp-level-v { display:inline-block; min-width:128px; }

  #wgp #wgp-level-over { position:absolute; top:50%; height:4px; margin-top:-2px; border-radius:2px; background:#d62728; display:none; pointer-events:none; }
  #wgp #wgp-level-tick { position:absolute; top:-4px; width:2px; height:20px; background:#1e6b40; display:none; pointer-events:none; }
  #wgp #wgp-level-tick::after { content:''; position:absolute; top:-4px; left:-3px; border:4px solid transparent; border-top-color:#1e6b40; }
  #wgp .hide { display:none !important; }
  #wgp-outlets { padding:6px 10px 4px; border-bottom:1px solid #eee; font-size:11px; color:#333; }
  #wgp-outlets table { border-collapse:collapse; width:100%; margin:3px 0; }
  #wgp-outlets td { padding:2px 4px; border-bottom:1px solid #f2f2f2; white-space:nowrap; }
  #wgp-outlets td.n { text-align:right; font-variant-numeric:tabular-nums; }
  #wgp-outlets tr.picked td { background:#eaf6ec; }
  #wgp-outlets button { border:1px solid #ccc; background:#fff; border-radius:3px; padding:1px 6px; font-size:10.5px; cursor:pointer; }
  #wgp-outlets button:hover { background:#f2f2f2; }
  #wgp-outlets button.pick { border-color:#2e8b57; color:#1e6b40; font-weight:600; }
  #wgp-outlets button.pick.on { background:#2e8b57; color:#fff; }
  #wgp-outlets .chip { display:inline-flex; align-items:center; gap:4px; border:1px solid #b9dcc4; background:#eaf6ec; border-radius:12px; padding:1px 4px 1px 8px; }
  #wgp-outlets .chip button { border:0; background:none; padding:0 4px; cursor:pointer; color:#1e6b40; }
  #wgp-outlets .row2 { display:flex; gap:6px; align-items:center; flex-wrap:wrap; margin-top:2px; }
  #wgp-outlets .k { color:#666; }
  #wgp-review { padding:6px 10px 6px; border-bottom:1px solid #eee; font-size:11px; color:#333; background:#fbfcfd; }
  #wgp-review .rv-top, #wgp-review .rv-row { display:flex; gap:6px; align-items:center; flex-wrap:wrap; margin-top:4px; }
  #wgp-review .rv-top { margin-top:0; }
  #wgp-review .rv-row:empty { display:none; }
  #wgp-review button.ghost { border-color:transparent; background:none; color:#257de0; padding:2px 4px; }
  #wgp-review .kbdhelp { color:#666; cursor:help; border-bottom:1px dotted #999; }
  #wgp-review #wgp-rv-save { border-top:1px dashed #e3e6ea; padding-top:4px; }
  #wgp-review .k { color:#666; }
  #wgp-review .sp { flex:1; }
  #wgp-review button { border:1px solid #ccc; background:#fff; border-radius:3px; padding:2px 7px; font-size:11px; cursor:pointer; }
  #wgp-review button:hover:not(:disabled) { background:#f2f2f2; }
  #wgp-review button:disabled { opacity:.45; cursor:default; }
  #wgp-review button.rv { border-color:#2e8b57; color:#1e6b40; font-weight:600; }
  #wgp-review button.rv.on { background:#2e8b57; color:#fff; }
  #wgp-review button.rv.on .k { color:#e6f4ea; }
  #wgp-review button.hl, #wgp-outlets tr.hl td { outline:2px solid #f47230; outline-offset:-1px; }
  #wgp-outlets tr.hl td { outline:none; background:#fff4ec; border-top:1px solid #f47230; border-bottom:1px solid #f47230; }
  #wgp-review kbd { font:10px ui-monospace, monospace; border:1px solid currentColor; border-radius:3px; padding:0 3px; margin-left:3px; opacity:.7; }
  #wgp-review .rv-st { font-weight:600; padding:1px 7px; border-radius:9px; background:#f1f3f5; color:#555; }
  #wgp-review .rv-st.confirmed { background:#e6f4ea; color:#1e6b40; }
  #wgp-review .rv-st.corrected { background:#e8f0fe; color:#1a56b0; }
  #wgp-review input[type=text] { flex:1; min-width:120px; font-size:11px; padding:2px 5px; border:1px solid #ccc; border-radius:3px; }
  #wgp-review .chip { display:inline-flex; align-items:center; gap:4px; border:1px solid #b9dcc4; background:#eaf6ec; border-radius:12px; padding:1px 4px 1px 8px; }
  #wgp-review .chip button { border:0; background:none; padding:0 4px; color:#1e6b40; }
  #wgp-review .unsaved { color:#666; }
  #wgp-review .unsaved.stale { color:#a15c00; font-weight:600; }
  #wgp-toast { position:fixed; left:50%; transform:translateX(-50%); z-index:100000; background:#222; color:#fff; font-size:12px;
    padding:7px 12px; border-radius:6px; box-shadow:0 2px 10px rgba(0,0,0,.25); display:none; gap:10px; align-items:center; }
  #wgp-toast button { background:none; border:0; color:#8fc1ff; font-weight:700; cursor:pointer; font-size:12px; }
  #wgp .tools button { border:1px solid #ccc; background:#fff; border-radius:3px; padding:2px 8px; font-size:11px; cursor:pointer; }
  #wgp .tools button:hover { background:#f2f2f2; }
  #wgp .tools button.on { background:#257de0; color:#fff; border-color:#257de0; }
  #wgp-resize { position:absolute; left:0; right:0; top:-4px; height:8px; cursor:ns-resize; z-index:2; }
  #wgp-resize:hover { background:linear-gradient(#257de0, #257de0) center/60px 3px no-repeat; }
  #wgp.tight .wgp-full { display:none !important; }
  #wgp.tighter #wgp-legend { display:none !important; }
  #wgp-tt { position:fixed; z-index:100002; display:none; max-width:340px; background:#222; color:#fff; font:11.5px/1.4 'Segoe UI',Tahoma,sans-serif;
    padding:6px 9px; border-radius:5px; box-shadow:0 2px 8px rgba(0,0,0,.25); pointer-events:none; white-space:pre-line; }
  #wgp .custom { font-size:10px; font-weight:600; color:#a15c00; background:#fff3e0; border-radius:8px; padding:0 6px; }
  #wgp #wgp-set-btn.on { background:#eef4fc; border-color:#257de0; }
  #wgp .tools kbd { font:10px ui-monospace, monospace; border:1px solid currentColor; border-radius:3px; padding:0 3px; margin-left:3px; opacity:.7; }
  #wgp-scale { position:absolute; left:56px; top:-34px; pointer-events:none; }
  #wgp-lock { position:absolute; left:56px; top:-60px; font-size:11px; padding:2px 8px; border-radius:10px;
    border:1px solid #257de0; background:#257de0; color:#fff; cursor:pointer; box-shadow:0 1px 4px rgba(0,0,0,.2); }
  #wgp-scale .ol-scale-line { position:static; background:rgba(255,255,255,.85); border-radius:3px; padding:2px 4px; }
  #wgp-scale .ol-scale-line-inner { border:2px solid #333; border-top:none; color:#333; font-size:11px; }
  #wgp .legend i { display:inline-block; width:14px; height:9px; margin-right:4px; vertical-align:-1px; border-radius:2px; }
  #wgp .legend i.ln { height:2px; vertical-align:2px; }
  #wgp .tip { position:absolute; pointer-events:none; background:rgba(255,255,255,.97); border:1px solid #ccc;
    border-radius:3px; padding:6px 8px; font-size:11px; line-height:1.45; box-shadow:0 2px 6px rgba(0,0,0,.12); display:none; width:200px; }
  #wgp .tip .k { color:var(--t2); }
  #wgp .wgp-help { cursor:help; } #wgp .wgp-i { color:#257de0; font-weight:600; font-size:11px; }
  #wgp-explain { position:fixed; z-index:4000; max-width:430px; background:#fff; border:1px solid #bbb; border-radius:5px;
    box-shadow:0 4px 16px rgba(0,0,0,.2); padding:10px 12px; font:12px/1.45 'Segoe UI',Tahoma,Geneva,Verdana,sans-serif; color:#191919; display:none; }
  #wgp-explain h4 { margin:0 0 6px; font-size:13px; } #wgp-explain ol { margin:0; padding-left:18px; } #wgp-explain li { margin:2px 0; }
  #wgp-explain .k { color:#666; } #wgp-explain p { margin:6px 0 0; }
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
  // Explore mode: everything except the review workflow. Hidden: the review pane,
  // picking (and its keys), the detection settings and the prediction-vs-published status.
  css += `
  #wgp.explore #wgp-review, #wgp.explore #wgp-set-btn, #wgp.explore #wgp-set-badge, #wgp.explore #wgp-settings,
  #wgp.explore #wgp-ppstatus, #wgp.explore #wgp-tools .wgp-i, #wgp.explore #wgp-outlets button.pick { display:none !important; }
  /* Explore views, from least to most: Simple (the predicted gap and its lake), Standard
     (+ water level and the other candidate gaps), Full (+ plug size and the lake-area
     strip), and Lake tour (the candidate lakes one by one, close up). */
  #wgp-view { font-size:11.5px; padding:2px 3px; border:1px solid #bbb; border-radius:3px; margin-left:4px; }
  #wgp.explore.v-simple #wgp-plug-ctl, #wgp.explore.v-simple #wgp-plug-v, #wgp.explore.v-simple #wgp-flags,
  #wgp.explore.v-simple #wgp-outlets, #wgp.explore.v-simple #wgp-strips, #wgp.explore.v-simple .lg-oth,
  #wgp.explore.v-simple #wgp-lake-row > label, #wgp.explore.v-simple #wgp-level-v,
  #wgp.explore.v-simple #wgp-lake-spill, #wgp.explore.v-simple #wgp-lake-hide,
  #wgp.explore.v-standard #wgp-plug-ctl, #wgp.explore.v-standard #wgp-plug-v, #wgp.explore.v-standard #wgp-flags,
  #wgp.explore.v-standard #wgp-strips,
  #wgp.explore.v-lakes #wgp-plug-ctl, #wgp.explore.v-lakes #wgp-plug-v, #wgp.explore.v-lakes #wgp-flags,
  #wgp.explore.v-lakes #wgp-strips, #wgp.explore.v-lakes #wgp-outlets, #wgp.explore.v-lakes #wgp-op-ctl,
  #wgp.explore.v-lakes #wgp-lake-hide { display:none !important; }
  #wgp.explore.v-lakes #wgp-lake-stats { font-size:13px; }
  /* Sea level: the river and a sea level to raise; no pour points, plugs or lakes */
  #wgp-sea-row { display:none; }
  #wgp.explore.v-sea #wgp-sea-row { display:flex; }
  #wgp.explore.v-sea #wgp-tools, #wgp.explore.v-sea #wgp-lake-row, #wgp.explore.v-sea #wgp-lake-stats,
  #wgp.explore.v-sea #wgp-outlets, #wgp.explore.v-sea #wgp-strips, #wgp.explore.v-sea .lg-pp { display:none !important; }
  #wgp-sea-row button { min-width:26px; font-weight:700; }
  #wgp-sea-v { display:inline-block; min-width:150px; }
  /* Lake tour: step through the candidate lakes (in place of the candidate table) */
  #wgp-tour { display:none; align-items:center; gap:4px; }
  #wgp.explore.v-lakes #wgp-tour { display:inline-flex; }
  #wgp-tour b { min-width:150px; text-align:center; font-weight:600; }
  `;
  var style = document.createElement('style'); style.textContent = css; document.head.appendChild(style);

  var root = document.createElement('div'); root.id = 'wgp';
  root.innerHTML = `
    <div id="wgp-resize" title="Drag to resize the tray"></div>
    <header>
      <span class="wgp-nav" title="Step through the river list (N / P, or ] [ )"><button id="wgp-prev" title="Previous river in the list (P)">◀</button><span id="wgp-pos"></span><button id="wgp-next" title="Next river in the list (N)">▶</button><button id="wgp-listbtn" title="Show the list of rivers">☰ List</button></span>
      <h2 id="wgp-title">Elevation profile</h2><span class="sub" id="wgp-sub"></span><span class="sp"></span>
      <button id="wgp-share" title="Copy a link to this river as you see it: plug, lake, water level, zooms, river list, tray height and units">🔗 Copy link</button>
      <select id="wgp-view" title="What to show: Review (check pour points and record your picks) or a view to explore"><option value="review">Review</option><option value="simple">Simple</option><option value="standard">Standard</option><option value="full">Full</option><option value="lakes">Lake tour</option><option value="sea">Sea level</option></select>
      <span class="seg" id="wgp-units"><button data-v="m" class="on">m</button><button data-v="ft">ft</button></span>
      <button class="x" id="wgp-close" title="Close">✖</button>
    </header>
    <div class="body">
      <div class="main">
        <div class="legend" id="wgp-legend"></div>
        <div class="tools wrap" id="wgp-tools">
          <label id="wgp-plug-ctl" title="Radius of the disc that plugs the valley at each test point">Plug radius
            <input type="range" id="wgp-plug" min="0" max="4" step="1" value="0"></label><b id="wgp-plug-v">0.5 km</b>
          <button id="wgp-set-btn" title="How basin outlets are detected and the prediction matched (thresholds)">⚙ Detection</button><span id="wgp-set-badge" class="custom" title="The detection settings differ from the defaults" style="display:none">custom</span>
          <span id="wgp-flags" style="color:#666"></span>
          <span id="wgp-ppstatus" style="font-weight:600"></span><span class="wgp-help wgp-i" data-help="predict" aria-label="How is this predicted?">ⓘ</span>
          <span class="sp"></span>
          <button class="wgp-zoomout" title="Show the whole profile (or double-click the chart)" style="display:none">Zoom out</button>
        </div>
        <div class="tools wrap" id="wgp-settings" style="display:none;background:#f7f9fb;padding-top:2px;padding-bottom:2px">
          <span class="seg" id="wgp-detect" title="Basin outlet: where a wide, shallow lake would back up behind the plug (a basin draining through a gap). High spill: anywhere water would have to rise a lot to get around the plug (also true of canyons)">
            <button data-v="basin" class="on">Basin outlet</button><button data-v="spill">High spill</button></span>
          <span id="wgp-basin-ctl" style="display:contents">
          <label title="Water must rise at least this much behind the plug before it gets around">Spill &ge;
            <input type="range" id="wgp-b-smin" min="0" max="100" step="5" value="20"></label><b id="wgp-b-smin-v">20 m</b>
          <label title="Lake area per metre of spill: wide shallow lakes (basins) score high, narrow deep ones (canyons) low">Lake &ge;
            <input type="range" id="wgp-b-ratio" min="0" max="0.5" step="0.01" value="0.1"></label><b id="wgp-b-ratio-v">0.10 km²/m</b>
          <label title="Ignore small lakes">and &ge;
            <input type="range" id="wgp-b-amin" min="0" max="20" step="0.5" value="3"></label><b id="wgp-b-amin-v">3 km²</b>
          </span>
          <span id="wgp-spill-ctl" style="display:none">
          <label title="A stretch is 'high spill' where water would have to rise at least this much to get around the plug">Spill &gt;
            <input type="range" id="wgp-th-sd" min="0" max="300" step="10" value="50"></label><b id="wgp-th-sd-v">50 m</b>
          <label title="Ignore high-spill stretches shorter than this">for at least
            <select id="wgp-minrun"><option value="1">1 km</option><option value="3" selected>3 km</option><option value="5">5 km</option></select></label>
          <span class="seg" id="wgp-rule" title="Where in each high-spill stretch to put the predicted pour point">
            <button data-v="start">Start</button><button data-v="end" class="on">End</button><button data-v="max">Deepest</button></span>
          </span>
          <label title="How close a predicted pour point must be to the published pour point to count as detected">Match within
            <select id="wgp-tol"><option value="5">5 km</option><option value="10" selected>10 km</option></select></label>
          <span class="sp"></span>
          <button id="wgp-set-reset" title="Back to the default detection settings">Reset to defaults</button>
        </div>
        <div class="tools" id="wgp-sea-row">
          <span>Sea level</span>
          <button id="wgp-sea-dn" aria-label="Lower the sea level" data-tip="Lower the sea level by 10 (Shift: by 1)">−</button>
          <input type="range" id="wgp-sea" min="0" max="500" step="0.1" value="0" style="width:220px">
          <button id="wgp-sea-up" aria-label="Raise the sea level" data-tip="Raise the sea level by 10 (Shift: by 1)">+</button>
          <b id="wgp-sea-v"></b>
        </div>
        <div class="tools wrap" id="wgp-lake-row" style="border-top:1px dashed #eee;padding-top:2px">
          <!-- Controls first and the caption after them at a fixed height, so a longer
               caption never moves the slider out from under the mouse. -->
          <label title="Water level above the river at the plug. Starts just below the spill level (the green mark), where the lake would overflow around the plug">Water level
            <span class="wgp-lv"><input type="range" id="wgp-level" min="0" max="600" step="0.1" value="0" style="width:160px"><i id="wgp-level-over"></i><i id="wgp-level-tick" title="Spill level: above this the water gets around the plug"></i></span></label><button id="wgp-lake-spill" class="wgp-reset" data-tip="Back to the fullest lake that stays behind the plug, just below the spill level (the green mark). Double-clicking the slider does the same.">Reset</button><b id="wgp-level-v"></b>
          <button id="wgp-lake-hide">Hide lake</button>
          <span id="wgp-tour"><button id="wgp-tour-prev" aria-label="Previous lake (↑)">◀</button><b id="wgp-tour-v"></b><button id="wgp-tour-next" aria-label="Next lake (↓)">▶</button></span>
          <label id="wgp-op-ctl" title="How see-through the lake is on the map">Opacity <input type="range" id="wgp-lake-op" min="0.15" max="1" step="0.05" value="1" style="width:60px"></label>
          <button id="wgp-closeup" title="Zoom in on this lake (Z), and on each lake as you step through the candidates (releases a zoom lock). Press again for the river's full view">🔍 Close-up<kbd>Z</kbd></button>
        </div>
        <!-- The lake's stats on their own line, so they never move the controls above. -->
        <div class="tools" id="wgp-lake-stats"><span id="wgp-lake-info">Click the chart to plug the river there and see the lake that backs up behind it.</span></div>
        <svg id="wgp-prof" style="flex:1 1 auto;min-height:120px"></svg>
        <div id="wgp-strips" class="wgp-full" style="display:contents">
          <svg id="wgp-la" style="height:32px;flex:none;margin-top:2px"></svg>
        </div>
        <div class="tip" id="wgp-tip"></div>
      </div>
      <div class="side">
        <div id="wgp-review">
          <div class="rv-top"><b>Your review</b><span id="wgp-rv-state" class="rv-st"></span><span class="sp"></span><span id="wgp-rv-prog" class="k"></span></div>
          <div class="rv-row">
            <button class="rv" data-rv="published" title="The published pour point is right (0 selects it, Space picks it; Shift+Enter records it and goes to the next river)"></button>
            <button class="rv" data-rv="prediction" title="Record the predicted pour point as this river's pour point"></button>
            <button class="rv" data-rv="plugged"></button>
          </div>
          <div class="rv-row">
            <button id="wgp-rv-back" title="Previous river in the list (key P)">◀<kbd>P</kbd></button>
            <button id="wgp-rv-fwd" title="Next river in the list (key N)">▶<kbd>N</kbd></button>
            <button id="wgp-rv-done" class="rv" title="Go to the next unreviewed river (Enter). This river keeps its picks; with none it stays unreviewed.">Done → next<kbd>⏎</kbd></button>
            <span class="sp"></span>
            <button id="wgp-rv-note-btn" class="ghost" title="Add a note for this river (saved with your picks)">✎ note</button>
            <span class="kbdhelp" title="Keys: 0 published pour point, 1–9 outlet with that rank (or ↓ ↑ to step through them) · Space pick · Delete remove that pick · Enter next unreviewed river (picks nothing; with no picks this one stays unreviewed) · Shift+Enter published is right → next · N / P next / previous river in the list, reviewed or not (also ] [) · ← → previous / next candidate along the river · L lock the zoom (or just zoom the map yourself; only pans from then on, this river) · Z close-up on/off">⌨ keys</span>
          </div>
          <div class="rv-row" id="wgp-rv-note-row" style="display:none"><input type="text" id="wgp-rv-note" autocomplete="off" data-1p-ignore data-lpignore="true" data-form-type="other" placeholder="Note for this river (saved with your picks)"></div>
          <div class="rv-row" id="wgp-rv-picks"></div>
          <div class="rv-row" id="wgp-rv-save"></div>
          <input type="file" id="wgp-rv-file" accept=".json,application/json" style="display:none">
        </div>
        <div id="wgp-outlets" class="hide"></div>
        <div class="cap" id="wgp-xs-title" style="padding-top:6px">Cross-section</div>
        <svg id="wgp-xs" style="flex:1 0 130px;min-height:130px"></svg>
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
      new ol.style.Style({ image: new ol.style.Circle({ radius: 13, stroke: new ol.style.Stroke({ color: f.wgpPicked ? PICK : INK, width: f.wgpPicked ? 3.5 : 2 }) }) }),
      // the chart's "Published pour point" symbol
      new ol.style.Style({ image: new ol.style.Circle({ radius: 5, fill: new ol.style.Fill({ color: '#fff' }), stroke: new ol.style.Stroke({ color: INK, width: 2.5 }) }),
                           text: markText(f.wgpPicked ? 'Published pour point (your pick)' : 'Published pour point', -24, f.wgpPicked ? '#1e6b40' : null) })];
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
    if (seaOn()) return;                       // no pour points in the sea-level view
    var pt = function (lo, la) { return new ol.geom.Point(ol.proj.fromLonLat([lo, la])); };
    var pks = shownPicks(), onCand = pks.map(function () { return false; });
    (tops || []).slice().reverse().forEach(function (o) {   // #1 drawn last, on top
      var st = D.spill.i[o.k], f = ourFeature('cand', pt(D.lon[st], D.lat[st]));
      f.wgpRank = o.rank; f.wgpPredicted = o.predicted;
      // a pick on a candidate turns that diamond green (same 0.6 km test as the panel)
      pks.forEach(function (pk, n) {
        if (pk.source !== 'published pour point' && Math.abs(pk.s_km - o.s) < 0.6) { f.wgpPicked = true; onCand[n] = true; }
      });
      markSrc.addFeature(f);
    });
    var ppF = ourFeature('pp', pt(D.pp.lon, D.pp.lat));
    ppF.wgpPicked = pks.some(function (pk) { return pk.source === 'published pour point'; });
    markSrc.addFeature(ppF);
    pks.forEach(function (pk, n) {
      if (!onCand[n] && pk.source !== 'published pour point') markSrc.addFeature(ourFeature('pick', pt(pk.lon, pk.lat)));
    });
  }

  // ------------------------------------------------------------ state
  var D = null, ft = false, view = null;
  var trackCross = [];
  // Flood-test settings; r = index into spill.radii_m.
  var opt = { r: 0, th: 50, minRun: 3, rule: 'end', tolKm: 10,
             detect: 'basin', bSmin: 20, bRatio: 0.1, bAmin: 3 };
  var DEF = { th: 50, minRun: 3, rule: 'end', tolKm: 10, detect: 'basin', bSmin: 20, bRatio: 0.1, bAmin: 3 };
  function settingsBadge() {
    var custom = Object.keys(DEF).some(function (k) { return opt[k] !== DEF[k]; });
    var b = document.getElementById('wgp-set-badge'); if (b) b.style.display = custom ? '' : 'none';
  }
  var lake = { k: null, level: null, layer: null, grids: {} };
  // A shared link's plug ({km, plug, lvl}) waiting for its profile to load, and the
  // station (km) the chart cursor stays on until the mouse moves over the chart.
  var restore = null, pinS = null;
  var NS = 'http://www.w3.org/2000/svg';
  function el(tag, attrs, parent) { var e = document.createElementNS(NS, tag); for (var k in attrs) e.setAttribute(k, attrs[k]); if (parent) parent.appendChild(e); return e; }
  function V(name) { return getComputedStyle(root).getPropertyValue(name).trim(); }
  function conv(m) { return ft ? m * 3.28084 : m; }
  function fmt(m) { return m == null ? '–' : Math.round(conv(m)).toLocaleString() + (ft ? ' ft' : ' m'); }
  function nearestIdx(s) { var S = D.s_km, lo = 0, hi = S.length - 1; while (hi - lo > 1) { var m = (lo + hi) >> 1; if (S[m] < s) lo = m; else hi = m; } return (s - S[lo] < S[hi] - s) ? lo : hi; }

  // Index into spill.i of the flood-test station nearest km s.


  // ------------------------------------------------------------ open/close
  var seq = 0, currentId = null, openedAt = 0;  // latest request wins if clicks outrun the network
  // While the tray is open the arrow keys step through candidates: the map's own
  // arrow-key panning (active when the map has focus) would pan it at the same time.
  function mapArrowKeys(on) {
    if (typeof map === 'undefined' || !map.getInteractions) return;
    map.getInteractions().forEach(function (i) { if (i instanceof ol.interaction.KeyboardPan) i.setActive(on); });
  }
  function open(id, st) {
    var entry = manifest && manifest[id];
    if (!entry) return;
    mapArrowKeys(false);
    var my = ++seq; currentId = id;
    restore = st || null; pinS = null;
    ensureMapLayer();
    if (typeof syncList === 'function') syncList();
    root.classList.add('open');
    document.getElementById('wgp-title').textContent = 'Elevation profile';
    document.getElementById('wgp-sub').textContent = 'loading…';
    clearSvgs(); document.getElementById('wgp-tip').style.display = 'none';
    fetch(BASE + 'profiles/' + entry.f + '.json?h=' + entry.h).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status); return r.json();
    }).then(function (d) {
      if (my !== seq) return;
      openedAt = Date.now();
      clearLake(); lake.grids = {}; lake.autoFor = null; mapMode = 'shared'; savedView = null; lake.sharedExt = null;
      setLock(null);
      D = d; view = [d.s_km[0], d.s_km[d.s_km.length - 1]];
      // Each river opens with the plug size its valley floor needs (see autoPlug).
      auto = autoPlug(d); opt.r = auto.idx;
      var ui = restore; restore = null;
      var rs = ui && ui.km != null ? ui : null;
      if (ui && ui.x && ui.x[1] > ui.x[0]) view = [Math.max(view[0], ui.x[0]), Math.min(view[1], ui.x[1])];   // the link's profile zoom
      if ((ui && ui.map === 'close') || (exView() === 'lakes' && !(ui && ui.map))) {   // the lake's close-up (a link's, or the Lake tour's)
        mapMode = 'close';
        var cb = document.getElementById('wgp-closeup'); if (cb) cb.classList.add('on');
      }
      else if (ui && ui.map) {                           // a locked zoom: that exact view, kept locked
        mapMode = 'link';
        map.getView().setCenter(ol.proj.fromLonLat([ui.map[0], ui.map[1]])); map.getView().setZoom(ui.map[2]);
        setLock(map.getView().getResolution());
      }
      if (rs) {  // a shared link: its plug radius, and no automatic plug
        var ri = d.spill.radii_m.indexOf(rs.plug);
        if (ri >= 0) opt.r = ri;
        lake.autoFor = d.id;
      }
      document.getElementById('wgp-plug').value = opt.r; plugLabel();
      var m = d.meta || {}, osm = entry.osm_name;
      var name = riverName(m.RIVER_NAME, osm, m.MAIN_RIV_NAME);
      var nameNote = (!m.RIVER_NAME && osm) ? ' · name from OpenStreetMap' : '';
      document.getElementById('wgp-title').textContent = name + ' — elevation profile';
      document.getElementById('wgp-sub').textContent = 'TD ' + d.id + nameNote + ' · ' + view[1].toFixed(0) + ' km shown, flowing left → right' +
        (d.clipped.up || d.clipped.down ? ' (of a ' + d.clipped.reach_km + ' km reach)' : '');
      document.getElementById('wgp-foot').innerHTML = 'Elevation: ' + d.dem + '. River line: the TD reach traced along the valley floor in that elevation data. ' +
        'Black dots: watergaps.com checkpoints (' + (d.pp.dem || 'SRTM') + ' elevations). ' +
        'Drag on any of the three charts to zoom, double-click to reset.';
      drawMapRiver(); requestAnimationFrame(function () {
        drawAll();
        fitShared();
        if (seaOn()) seaRiver();
        if (rs && !seaOn()) {
          var k = nearestSpill(rs.km);
          pinS = D.s_km[D.spill.i[k]];
          setPlug(k, rs.lvl);   // zooms the map to the lake once the terrain loads
          if (mapMode === 'link') lake.panPending = false;   // the link's own view, not a pan to the plug
        }
      });
    }).catch(function (e) {
      if (my !== seq) return;
      // Nothing of the previous river may stay: its lake and marks on the map, its
      // candidates, or its data behind the review buttons.
      clearLake(); if (mapSrc) mapSrc.clear(); if (markSrc) markSrc.clear(); hoverDot = hoverXs = null;
      D = null; document.getElementById('wgp-outlets').classList.add('hide');
      document.getElementById('wgp-sub').textContent = '';
      document.getElementById('wgp-prof').innerHTML = '';
      root.querySelector('.main').insertAdjacentHTML('afterbegin', '<div class="msg">Could not load this profile (' + e.message + ').</div>');
    });
  }
  // A slider or dropdown used with the mouse gives the keyboard back afterwards, or it
  // keeps focus and swallows the shortcuts (arrows move the slider, N/P/Enter do
  // nothing). Used from the keyboard (Tab, then arrows) it keeps focus.
  (function () {
    var byPointer = false, sel = '#wgp input[type=range], #wgp select, #wgp-rl select';
    document.addEventListener('pointerdown', function (e) { byPointer = !!(e.target.matches && e.target.matches(sel)); }, true);
    document.addEventListener('keydown', function () { byPointer = false; }, true);
    var release = function (e) { if (byPointer && e.target.matches && e.target.matches(sel)) { e.target.blur(); byPointer = false; } };
    document.addEventListener('change', release, true);
    document.addEventListener('pointerup', function (e) { if (e.target.matches && e.target.matches('#wgp input[type=range]')) release(e); }, true);
  })();
  // The river on screen is the one asked for (not still loading, nor failed to load):
  // only then may picks and review decisions be recorded for it.
  function shown() { return !!D && D.id === currentId; }
  function close() {
    seq++; currentId = null; restore = pinS = null;
    mapArrowKeys(true);
    root.classList.remove('open'); if (typeof syncList === 'function') syncList(); if (mapSrc) mapSrc.clear(); if (markSrc) markSrc.clear(); hoverDot = hoverXs = null; D = null;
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
  function clearSvgs() { ['wgp-prof', 'wgp-xs', 'wgp-sd', 'wgp-la'].forEach(function (k) { var e = document.getElementById(k); if (e) e.innerHTML = ''; }); var m = root.querySelector('.msg'); if (m) m.remove(); }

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
    mapSrc.clear(); hoverDot = hoverXs = null; lake.plugF = null;
    var coords = D.lon.map(function (lo, i) { return ol.proj.fromLonLat([lo, D.lat[i]]); });
    mapSrc.addFeature(ourFeature('river', new ol.geom.LineString(coords)));
  }
  function fitMap() {
    if (!mapSrc || typeof map === 'undefined') return;
    var a = nearestIdx(view[0]), b = nearestIdx(view[1]);
    var coords = []; for (var i = a; i <= b; i++) coords.push(ol.proj.fromLonLat([D.lon[i], D.lat[i]]));
    var ext = ol.extent.boundingExtent(coords);
    map.getView().fit(ext, { padding: [90, 70, root.clientHeight + 30, 60], duration: 400, maxZoom: 13,
                             callback: function () { requestAnimationFrame(keepPopupAboveDrawer); } });
  }
  // One map view per river, so lakes can be compared at the same scale: on opening,
  // the map fits every candidate's lake (at its spill level) plus the river, once.
  // Z (or the Close-up button) zooms to the current lake, and keeps zooming to each
  // lake while you step through the candidates; Z again goes back to the view from
  // before the close-up. A new river starts in the shared view.
  var mapMode = 'shared', savedView = null;
  // Zoom lock (this river only): L, or zooming the map by hand, freezes the scale; each
  // new plug then only pans to centre it. A new river starts unlocked.
  var zoomLock = null, lastUserZoom = 0;
  function setLock(res) {
    zoomLock = res ? { res: res } : null;
    var b = document.getElementById('wgp-lock');
    if (b) { b.style.display = zoomLock ? '' : 'none'; }
  }
  // Locked: keep the scale and centre the lake in the part of the map the tray and the
  // side panel leave visible, shifted just enough to keep the plug (and its label) on
  // screen when the lake is bigger than that.
  function panToPlug() {
    if (!zoomLock || !D || lake.k == null) return;
    var i = D.spill.i[lake.k], P = ol.proj.fromLonLat([D.lon[i], D.lat[i]]);
    var res = zoomLock.res, size = map.getSize(), pad = mapPad(), m = 50;
    var L0 = pad[3], R0 = size[0] - pad[1], T0 = pad[0], B0 = size[1] - pad[2];
    var T = lake.ext ? ol.extent.getCenter(lake.ext) : P;
    var vx = (L0 + R0) / 2, vy = (T0 + B0) / 2;
    // view centre that puts T at the visible centre
    var cx = T[0] - (vx - size[0] / 2) * res, cy = T[1] + (vy - size[1] / 2) * res;
    // where the plug lands; pull it back inside the visible area if needed
    var px = size[0] / 2 + (P[0] - cx) / res, py = size[1] / 2 - (P[1] - cy) / res;
    if (px < L0 + m) cx -= (L0 + m - px) * res; else if (px > R0 - m) cx += (px - (R0 - m)) * res;
    if (py < T0 + m) cy += (T0 + m - py) * res; else if (py > B0 - m) cy -= (py - (B0 - m)) * res;
    map.getView().animate({ center: [cx, cy], resolution: res, duration: 300 });
  }
  function gridBoxExtent(G, bx) {
    var g = G.g;
    var ll = ol.proj.transform([g.x0 + bx[2] * g.res_m, g.y1 - (bx[1] + 1) * g.res_m], G.code, 'EPSG:3857');
    var ur = ol.proj.transform([g.x0 + (bx[3] + 1) * g.res_m, g.y1 - bx[0] * g.res_m], G.code, 'EPSG:3857');
    return ol.extent.boundingExtent([ll, ur]);
  }
  function sharedExtent() {
    var id = D.id, key = spillKey(), list = cand.list.slice();
    var ext = ol.extent.boundingExtent(D.lon.map(function (lo, i) { return ol.proj.fromLonLat([lo, D.lat[i]]); }));
    var chain = Promise.resolve();
    list.forEach(function (c) {
      var sd = D.spill.depth[key][c.k];
      if (sd == null || sd === D.spill.no_escape) return;
      chain = chain.then(function () {
        if (!D || D.id !== id) return;
        return loadGrid(gridFor(c.k)).then(function (G) {
          if (!D || D.id !== id) return;
          var res = floodLake(G, c.k, D.bed[D.spill.i[c.k]] + Math.max(0, sd - 2));
          if (res.cells && !res.edge) ol.extent.extend(ext, gridBoxExtent(G, res.box));
        });
      });
    });
    return chain.then(function () { return ext; });
  }
  var mapPad = function () { return [90, 70, root.clientHeight + 30, 60]; };
  function fitShared() {
    if (!D) return;
    var id = D.id;
    if (!cand.list.length) { fitMap(); return; }
    sharedExtent().then(function (ext) {
      if (!D || D.id !== id) return;
      lake.sharedExt = ext;
      if (mapMode === 'shared') map.getView().fit(ext, { padding: mapPad(), duration: 400, maxZoom: 14 });   // 'link': a shared link's view stays
    }).catch(function () { fitMap(); });
  }
  // Z on: close-up of the current lake (releases a zoom lock). Z off: the river's full
  // view (all its lakes and the river), whatever came before.
  function closeUp(on) {
    var v = map.getView(), btn = document.getElementById('wgp-closeup');
    if (on && lake.ext) {
      setLock(null);
      mapMode = 'close';
      v.fit(lake.ext, { padding: mapPad(), duration: 400, maxZoom: 14 });
    } else if (!on && mapMode === 'close') {
      mapMode = 'shared';
      if (lake.sharedExt) v.fit(lake.sharedExt, { padding: mapPad(), duration: 400, maxZoom: 14 });
      else fitShared();
    }
    if (btn) btn.classList.toggle('on', mapMode === 'close');
  }

  var hoverDot = null, hoverXs = null;
  function mapHover(i, row) {
    if (!mapSrc) return;
    if (!hoverDot) { hoverDot = ourFeature('dot'); hoverXs = ourFeature('xs'); mapSrc.addFeature(hoverXs); mapSrc.addFeature(hoverDot); }
    hoverDot.setGeometry(new ol.geom.Point(ol.proj.fromLonLat([D.lon[i], D.lat[i]])));
    if (row) hoverXs.setGeometry(new ol.geom.LineString([ol.proj.fromLonLat(row.tip_l), ol.proj.fromLonLat(row.tip_r)]));
  }

  // ------------------------------------------------------------ drawing
  function drawAll() { drawProfile(); drawXs(xsRest()); legend(); levelTick(); }

  function legend() {
    if (seaOn()) {
      document.getElementById('wgp-legend').innerHTML = '<span><i style="background:' + V('--river') + '"></i>River bed</span>' +
        '<span><i style="background:' + SEA_FILL + '"></i>Sea at the chosen level</span>';
      return;
    }
    var dia = function (fill) { return '<svg width="12" height="14" style="display:inline;width:12px;vertical-align:-3px"><path d="M6,1l5,6l-5,6l-5,-6z" fill="' + fill + '" stroke="#191919" stroke-width="1.5"/></svg>'; };
    document.getElementById('wgp-legend').innerHTML =
      '<span><i style="background:' + V('--river') + '"></i>River bed</span>' +
      '<span title="River bed + spill depth: how high water would rise behind a plug there"><i style="background:' + V('--land') + '"></i>Spill level</span>' +
      '<span title="' + (opt.detect === 'basin' ? 'Where a wide, shallow lake would back up behind the plug: a basin draining through a gap' : 'Where water would have to rise a lot to get around the plug') + '"><i style="background:' + V('--rise') + '"></i>' + (opt.detect === 'basin' ? 'Basin outlet' : 'High spill') + '</span>' +
      '<span class="wgp-help" data-help="predict">' + dia('#191919') + ' Predicted <span class="wgp-i">ⓘ</span></span>' +
      (opt.detect === 'basin' ? '<span class="lg-oth">' + dia('#fff') + ' Other outlets</span>' : '') +
      '<span><svg width="12" height="12" style="display:inline;width:12px;vertical-align:-2px"><circle cx="6" cy="6" r="4.5" fill="#fff" stroke="#191919" stroke-width="2"/></svg> Published <span class="wgp-i" data-tip="' + esc(ppText()) + '">ⓘ</span></span>';
  }


  var X, Y, M = { l: 52, r: 44, t: 12, b: 20 }, W, H, i0, i1;
  // Hover, zoom and plug work the same on the profile and on both strips under it:
  // hover = crosshair on all three, tooltip, cross-section and map dot; drag = zoom
  // to that stretch; click = plug the river there; double-click = whole profile.
  var hov = null;   // the profile chart's crosshair and river-bed dot
  var plugTimer = 0;
  function sAt(px) { return view[0] + (px - M.l) / (W - M.l - M.r) * (view[1] - view[0]); }
  function hoverLayer(svg, base) {
    hov = { cross: el('line', { y1: M.t, y2: base, stroke: '#191919', visibility: 'hidden' }, svg),
            dot: el('circle', { r: 4, fill: V('--river'), stroke: '#fff', 'stroke-width': 2, visibility: 'hidden' }, svg) };
    interact(svg, M.t, base);
    if (pinS != null) {  // after the rest of this redraw (drawAll redraws the cross-section)
      var s0 = pinS;
      requestAnimationFrame(function () { if (pinS === s0 && hov && D) hoverAt(X(s0)); });
    }
  }
  function hoverAt(px) {
    var S = D.s_km, i = nearestIdx(sAt(px)), xx = X(S[i]), tip = document.getElementById('wgp-tip');
    [hov.cross].concat(trackCross).forEach(function (c) { c.setAttribute('x1', xx); c.setAttribute('x2', xx); c.setAttribute('visibility', 'visible'); });
    hov.dot.setAttribute('cx', xx); hov.dot.setAttribute('cy', Y(D.bed[i])); hov.dot.setAttribute('visibility', 'visible');
    tip.innerHTML = tipAt(i);
    tip.style.display = 'block';
    // Beside the cursor, never over it: right of it unless that runs off the chart, or
    // would cover the plug marker and its label (drawn just right of the plug line).
    var cr = document.getElementById('wgp-prof').getBoundingClientRect(), pr = (tip.offsetParent || root).getBoundingClientRect();
    var tw = tip.offsetWidth, gap = 16, xR = xx + gap, xL = xx - gap - tw;
    var plugX = lake.k != null && D.spill && D.spill.i ? X(D.s_km[D.spill.i[lake.k]]) : null;
    var covers = function (a) { return plugX != null && plugX + 34 > a && plugX - 2 < a + tw; };
    var right = xR + tw <= W && (!covers(xR) || xL < 0 || covers(xL));
    tip.style.left = (cr.left - pr.left + Math.max(0, right ? xR : xL)) + 'px';
    tip.style.top = (cr.top - pr.top + M.t + 24) + 'px';
    mapHover(i, drawXs(i));
  }
  function hoverOff() {
    [hov.cross, hov.dot].concat(trackCross).forEach(function (c) { c.setAttribute('visibility', 'hidden'); });
    document.getElementById('wgp-tip').style.display = 'none';
    var i = xsRest(); mapHover(i, drawXs(i));
  }
  function interact(svg, top, base) {
    var sel = el('rect', { y: top, height: Math.max(0, base - top), fill: '#666', 'fill-opacity': 0.12, visibility: 'hidden' }, svg);
    var hit = el('rect', { x: M.l, y: top, width: Math.max(0, W - M.l - M.r), height: Math.max(0, base - top), fill: 'transparent', style: 'cursor:crosshair' }, svg);
    var drag = null;
    var pxOf = function (ev) { return ev.clientX - svg.getBoundingClientRect().left; };
    hit.addEventListener('mousemove', function (ev) {
      var px = pxOf(ev); pinS = null;
      if (hov) hoverAt(px);
      if (drag != null) { var a = Math.min(drag, px), b = Math.max(drag, px); sel.setAttribute('x', a); sel.setAttribute('width', b - a); sel.setAttribute('visibility', 'visible'); }
    });
    hit.addEventListener('mouseleave', function () { if (hov) hoverOff(); });
    hit.addEventListener('mousedown', function (ev) { drag = pxOf(ev); ev.preventDefault(); });
    hit.addEventListener('mouseup', function (ev) {
      var px = pxOf(ev);
      if (drag != null && Math.abs(px - drag) > 8) { view = [sAt(Math.min(drag, px)), sAt(Math.max(drag, px))]; drawProfile(); fitMap(); }
      else if (drag != null) {
        // Plug after a short wait: plugging redraws the charts, which would swallow
        // the second click of a double-click (zoom out).
        var k = spillNearest(sAt(px));
        if (!seaOn()) { clearTimeout(plugTimer); plugTimer = setTimeout(function () { setPlug(k, null); }, 250); }
      }
      drag = null;
    });
    hit.addEventListener('dblclick', function () { clearTimeout(plugTimer); zoomOut(); });
  }

  function setZoomOut(full) {
    document.querySelectorAll('.wgp-zoomout').forEach(function (b) { b.style.display = full ? 'none' : ''; });
  }
  // How the predictions compare with the published pour point.
  function ppStatus(preds, ppS) {
    var st = document.getElementById('wgp-ppstatus'), tol = opt.tolKm;
    var real = preds.filter(function (q) { return !q.edge; });
    var best = null;
    real.forEach(function (q) { if (!best || Math.abs(q.s - ppS) < Math.abs(best.s - ppS)) best = q; });
    var away = function (q) { var v = q.s - ppS; return Math.abs(v).toFixed(1) + ' km ' + (v >= 0 ? 'downstream' : 'upstream'); };
    var covering = preds.filter(function (q) { return q.edge && ppS >= q.s && ppS <= q.end; })[0];
    st.style.color = '#555';
    if (best && Math.abs(best.s - ppS) <= tol) {
      st.textContent = '✓ Prediction at km ' + best.s.toFixed(1) + ' matches the published pour point (' + away(best) + ')';
      st.style.color = '#1e6b40';
    } else if (covering) {
      st.textContent = 'The published pour point is inside a high-spill stretch that starts before this profile';
    } else if (best) {
      st.textContent = 'Prediction at km ' + best.s.toFixed(1) + ' is ' + away(best) + ' of the published pour point';
    } else {
      st.textContent = 'No prediction on this river with the current settings';
    }
    if (real.length > 1) st.textContent += ' · ' + real.length + ' predictions';
  }

  // ------------------------------------------------------------ flood test (spill depth)
  // At each test point the valley is plugged with a disc; spill depth is how high
  // water upstream must rise before it gets around the plug. High-spill stretches
  // are where the river runs through high ground; the predicted pour point is the
  // start, end or deepest point of each stretch. Clicking the chart plugs the river
  // there and the map shows the lake that backs up behind the plug.
  // Plug size for this river: a plug only works if it spans the valley floor,
  // or water just flows round it inside the river's own channel and floodplain.
  // Floor half-width = how far from the channel the ground stays within 5 m of
  // the bed, on each side (median over every cross-section, both sides averaged).
  // Auto radius = the smallest precomputed radius >= 1.5 x that (margin for the
  // 5 m), never below the smallest one.
  var auto = { idx: 0, floorHalfM: 0 };
  function plugLabel() {
    var r = D && D.spill ? D.spill.radii_m[Math.min(opt.r, D.spill.radii_m.length - 1)] : [500, 1000, 1500, 2000, 3000][opt.r];
    var el = document.getElementById('wgp-plug-v');
    el.textContent = (r / 1000) + ' km' + (D && opt.r === auto.idx ? ' (auto)' : '');
    el.title = D ? 'Auto for this river: ' + (D.spill.radii_m[auto.idx] / 1000) + ' km. The valley floor (ground within 5 m of the river bed) is about ' +
      (2 * auto.floorHalfM / 1000).toFixed(1) + ' km wide; the plug must span it.' : '';
  }
  function spillKey() { return String(D.spill.radii_m[Math.min(opt.r, D.spill.radii_m.length - 1)]); }
  // ---- "How is this predicted?" (a hover panel drawn by the page, with the current settings)
  var explain = document.createElement('div'); explain.id = 'wgp-explain'; document.body.appendChild(explain);
  function predictHelp() {
    var r = D && D.spill ? (+spillKey() / 1000) + ' km' : 'the chosen';
    var test = '<li>The river is traced along the valley floor in the terrain (10 m USGS 3DEP in the US, 30 m Copernicus elsewhere). ' +
      'Every km along it, the valley is plugged with a disc (radius ' + r + ', sized to span the valley floor) and the water behind it rises until it gets out: ' +
      'back into the river below the plug, to the sea, or into open low ground. <b>Spill depth</b> = how high it rose.</li>' +
      '<li>The search starts ±30 km around the river; a lake that reaches the edge is searched again wider (±60 km, then up to ±600 km on coarser terrain). ' +
      '<b>Lake</b> = its area at the fullest level that still stays behind the plug.</li>';
    var tail = '<p class="k">Published pour points can be up to ~10 km off, so “Match within” sets how close a prediction must be to count as detected.</p>';
    if (opt.detect === 'basin') return '<h4>How the predicted pour point is chosen (Basin outlet)</h4><ol>' + test +
      '<li>A point is a <b>basin outlet</b> when spill ≥ ' + opt.bSmin + ' m, lake ≥ ' + opt.bAmin + ' km², and lake ÷ spill ≥ ' + opt.bRatio.toFixed(2) +
      ' km²/m: a wide, shallow lake, as when a basin drains through a gap (a canyon gives a deep, narrow one).</li>' +
      '<li>Neighbouring outlet points form a stretch (orange). Each stretch’s outlet is its point with the largest lake.</li>' +
      '<li>Outlets are ranked by <b>spill × lake area</b>. The predicted pour point (◆) is #1; the others are #2, #3… in the table.</li></ol>' + tail;
    var rule = { start: 'its upstream end (where the river enters the high ground)', end: 'its downstream end (where the river leaves it)', max: 'its deepest point' }[opt.rule];
    return '<h4>How the predicted pour points are chosen (High spill)</h4><ol>' + test +
      '<li>A <b>high-spill stretch</b> is where spill depth ≥ ' + opt.th + ' m for at least ' + opt.minRun + ' km.</li>' +
      '<li>Every such stretch gives one predicted pour point (◆), at ' + rule + '.</li></ol>' +
      '<p class="k">High spill also flags canyons, so it can predict several points; Basin outlet looks for a basin draining through a gap.</p>' + tail;
  }
  document.addEventListener('mouseover', function (ev) {
    var t = ev.target.closest && ev.target.closest('.wgp-help');
    if (!t) return;
    explain.innerHTML = predictHelp(); explain.style.display = 'block';
    var b = t.getBoundingClientRect(), w = explain.offsetWidth, h = explain.offsetHeight;
    var x = Math.min(Math.max(8, b.left), innerWidth - w - 8);
    var y = b.top - h - 8 >= 8 ? b.top - h - 8 : Math.min(innerHeight - h - 8, b.bottom + 8);   // above if it fits
    explain.style.left = x + 'px'; explain.style.top = y + 'px';
  });
  document.addEventListener('mouseout', function (ev) {
    var t = ev.target.closest && ev.target.closest('.wgp-help');
    if (t && !(ev.relatedTarget && t.contains(ev.relatedTarget))) explain.style.display = 'none';
  });


  function drawProfile() {
    setMarks(null);
    var svg = document.getElementById('wgp-prof'); svg.innerHTML = '';
    W = svg.clientWidth; H = svg.clientHeight; if (W < 50 || H < 50) return;
    var S = D.s_km, BED = D.bed, Q = spillSeries(), stepHalf = D.spill.step_m / 2000;
    i0 = Math.max(0, nearestIdx(view[0]) - 1); i1 = Math.min(S.length - 1, nearestIdx(view[1]) + 1);
    var bedAt = function (s) { return BED[nearestIdx(s)]; };
    var finite = Q.sd.filter(function (v, j) { return v != null && v !== Q.NO && Q.S[j] >= view[0] - 1 && Q.S[j] <= view[1] + 1; });
    var cap = Math.max(opt.th * 2, 100, Math.min(1000, finite.length ? Math.max.apply(null, finite) : 100));
    var shown = function (v) { return v == null ? null : (v === Q.NO ? cap : Math.min(v, cap)); };
    var lo = Infinity, hi = -Infinity;
    for (var i = i0; i <= i1; i++) if (BED[i] != null) { lo = Math.min(lo, BED[i]); hi = Math.max(hi, BED[i]); }
    var SEA = seaOn();
    if (SEA) hi = Math.max(hi, sea.level);
    else Q.S.forEach(function (s, j) { var v = shown(Q.sd[j]); if (v != null && s >= view[0] - 1 && s <= view[1] + 1) hi = Math.max(hi, bedAt(s) + v); });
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
    (SEA ? [] : Q.S).forEach(function (s, j) {
      var v = shown(Q.sd[j]); if (v == null) return;
      var y = Y(bedAt(s) + v).toFixed(1);
      d += (d ? 'L' : 'M') + X(s - stepHalf).toFixed(1) + ',' + y + 'L' + X(s + stepHalf).toFixed(1) + ',' + y;
    });
    if (d) el('path', { d: d + 'L' + X(Q.S[Q.S.length - 1] + stepHalf).toFixed(1) + ',' + base + 'L' + X(Q.S[0] - stepHalf).toFixed(1) + ',' + base + 'Z', fill: V('--land') }, plot);
    var km = 0;
    (SEA ? [] : Q.runs).forEach(function (r) {
      for (var j = r.a; j <= r.b; j++) {
        var s = Q.S[j], b = bedAt(s), top = b + (shown(Q.sd[j]) || 0);
        km += D.spill.step_m / 1000;
        el('rect', { x: X(s - stepHalf), width: Math.max(1, X(s + stepHalf) - X(s - stepHalf)), y: Y(top), height: Math.max(0, Y(Math.max(b, lo)) - Y(top)), fill: V('--rise'), 'fill-opacity': 0.75 }, plot);
      }
    });
    // no-escape points: a dashed cap marker
    (SEA ? [] : Q.S).forEach(function (s, j) { if (Q.sd[j] === Q.NO) el('line', { x1: X(s - stepHalf), x2: X(s + stepHalf), y1: Y(bedAt(s) + cap), y2: Y(bedAt(s) + cap), stroke: '#191919', 'stroke-dasharray': '3 2' }, plot); });
    var bedD = ''; for (i = i0; i <= i1; i++) if (BED[i] != null) bedD += (bedD ? 'L' : 'M') + X(S[i]).toFixed(1) + ',' + Y(BED[i]).toFixed(1);
    el('path', { d: bedD + 'L' + X(S[i1]).toFixed(1) + ',' + base + 'L' + X(S[i0]).toFixed(1) + ',' + base + 'Z', fill: V('--river') }, plot);
    if (SEA) {   // the sea: from the river bed up to the chosen level, wherever the bed is below it
      var yl = Y(sea.level), wd = 'M' + X(S[i0]).toFixed(1) + ',' + yl.toFixed(1) + 'L' + X(S[i1]).toFixed(1) + ',' + yl.toFixed(1);
      for (i = i1; i >= i0; i--) if (BED[i] != null) wd += 'L' + X(S[i]).toFixed(1) + ',' + Y(Math.min(BED[i], sea.level)).toFixed(1);
      el('path', { d: wd + 'Z', fill: SEA_FILL, 'fill-opacity': 0.55 }, plot);
      el('line', { x1: M.l, x2: W - M.r, y1: yl, y2: yl, stroke: SEA_LINE, 'stroke-width': 1.5 }, plot);
      el('text', { x: W - M.r - 4, y: yl - 4, 'text-anchor': 'end', style: 'fill:' + SEA_LINE + ';font-weight:600' }, svg).textContent = 'sea level ' + fmt(sea.level) + ' asl';
    }
    document.getElementById('wgp-flags').textContent = '· ' + Q.runs.length + ' high-spill stretch' + (Q.runs.length === 1 ? '' : 'es') + ', ' + Math.round(km) + ' km';
    setZoomOut(view[0] <= S[0] + 1e-6 && view[1] >= S[S.length - 1] - 1e-6);
    // plug marker
    if (!SEA && lake.k != null) {
      var ps = Q.S[lake.k];
      if (ps >= view[0] && ps <= view[1]) {
        el('line', { x1: X(ps), x2: X(ps), y1: M.t, y2: base, stroke: V('--river'), 'stroke-width': 2 }, svg);
        el('text', { x: X(ps) + 4, y: base - 6, style: 'fill:' + V('--river') + ';font-weight:600' }, svg).textContent = 'plug';
      }
    }
    (exView() === 'simple' || SEA ? [] : Q.others || []).forEach(function (q) {
      if (q.s < view[0] || q.s > view[1]) return;
      var qx = X(q.s), qy = Y(bedAt(q.s));
      el('path', { d: 'M' + qx + ',' + (qy - 8) + 'l6,8l-6,8l-6,-8z', fill: '#fff', stroke: '#191919', 'stroke-width': 1.5 }, svg);
    });
    (SEA ? [] : Q.preds).forEach(function (q) {
      if (q.edge || q.s < view[0] || q.s > view[1]) return;
      var qx = X(q.s), qy = Y(bedAt(q.s));
      el('path', { d: 'M' + qx + ',' + (qy - 9) + 'l7,9l-7,9l-7,-9z', fill: '#191919', stroke: '#fff', 'stroke-width': 1.5 }, svg);
    });
    (SEA ? [] : D.checkpoints).forEach(function (c) {
      if (c.s_km < view[0] || c.s_km > view[1] || c.rel === 'PP') return;
      el('circle', { cx: X(c.s_km), cy: Y(bedAt(c.s_km)), r: 2.5, fill: '#191919' }, svg);
    });
    var p = D.pp;
    if (!SEA && p.s_km >= view[0] && p.s_km <= view[1]) {
      var px = X(p.s_km);
      el('line', { x1: px, x2: px, y1: M.t, y2: base, stroke: '#666', 'stroke-dasharray': '3 3' }, svg);
      el('circle', { cx: px, cy: Y(BED[p.i]), r: 5.5, fill: '#fff', stroke: '#191919', 'stroke-width': 2 }, svg);
      var right = px < W - 160;
      el('text', { x: px + (right ? 6 : -6), y: M.t + 10, 'text-anchor': right ? 'start' : 'end', style: 'fill:#191919;font-weight:600' }, svg).textContent = 'Published pour point';
    }
    ppStatus(Q.preds, p.s_km);
    if (opt.detect === 'basin') {
      var nOut = Q.preds.length + (Q.others || []).length;
      document.getElementById('wgp-flags').textContent = '· ' + nOut + ' basin outlet' + (nOut === 1 ? '' : 's');
    }
    // the expert's pick, if any
    // the expert's picks; flags close together get stepped taller so labels don't overlap
    var flags = shownPicks().map(function (pk, n) {
      return { n: n, s: pk.source === 'published pour point' ? D.pp.s_km : pk.s_km };
    }).filter(function (f) { return f.s >= view[0] && f.s <= view[1]; })
      .sort(function (a, b) { return a.s - b.s; });
    var nPk = shownPicks().length, lastX = -1e9, lift = 0;
    flags.forEach(function (f) {
      var kx = X(f.s), ky = Y(bedAt(f.s));
      lift = kx - lastX < 60 ? lift + 16 : 0; lastX = kx;
      var top = ky - 22 - lift;
      el('path', { d: 'M' + kx + ',' + top + 'l6,-10h-12z', fill: '#2e8b57' }, svg);
      el('line', { x1: kx, x2: kx, y1: top, y2: ky - 4, stroke: '#2e8b57', 'stroke-width': 2 }, svg);
      // label centred over its own flag, so it can't be read as belonging to a neighbouring marker
      el('text', { x: kx, y: top - 13, 'text-anchor': 'middle', style: 'fill:#1e6b40;font-weight:600;paint-order:stroke;stroke:#fff;stroke-width:3px' }, svg).textContent =
        (nPk > 1 ? 'pick ' + (f.n + 1) : 'your pick') + ' · km ' + f.s.toFixed(1);
    });
    lastQ = Q; buildCands(Q);
    renderOutlets(Q);
    renderReview(); syncBack();
    // The spill-depth strip is gone: the profile's spill-level band (bed + spill depth)
    // shows the same thing. drawSpillTrack stays for a possible toggle.
    trackCross = [];
    drawLakeTrack(Q);
    hoverLayer(svg, base);
    // First draw of this TD: a reviewed river opens on its highest-ranked pick (a picked
    // outlet, best rank first; else a plugged point picked by hand; else the published
    // pour point); an unreviewed one on candidate #1 (else the published pour point).
    // The map fits all the river's lakes once (fitShared, from open()).
    if (!seaOn() && lake.autoFor !== D.id) {
      lake.autoFor = D.id;
      var mine = myPicks(), best = -1, other = null;
      mine.forEach(function (pk) {
        if (pk.source === 'published pour point') return;
        var ci = cand.list.findIndex(function (c) { return c.kind === 'outlet' && Math.abs(c.s - pk.s_km) < 0.6; });
        if (ci >= 0) { if (best < 0 || ci < best) best = ci; } else if (!other) other = pk;
      });
      if (best >= 0) showCand(best);
      else if (other) { cand.i = -1; setPlug(spillNearest(other.s_km), null); }
      else if (mine.length) showCand(0);                 // only the published pour point is picked
      else showCand(cand.list.length > 1 ? 1 : 0);       // not reviewed: candidate #1, else the published point
    }
  }

  // A strip's name inside its top-left corner (drawn last so it sits over the bars).
  function stripLabel(svg, text, help) {
    requestAnimationFrame(function () {
      var t = el('text', { x: M.l + 4, y: 10, style: 'font-size:10px;fill:#444;font-weight:600;paint-order:stroke;stroke:#fff;stroke-width:3px;cursor:help' }, svg);
      t.textContent = text + ' ⓘ';
      t.setAttribute('data-tip', help);
    });
  }
  function drawSpillTrack(Q, cap) {
    trackCross = [];
    var svg = document.getElementById('wgp-sd'); svg.innerHTML = '';
    var h = svg.clientHeight, m = { t: 6, b: 4 }, base = h - m.b, half = D.spill.step_m / 2000;
    var fy = function (v) { return m.t + (1 - Math.min(v, cap) / cap) * (base - m.t); };
    el('line', { x1: M.l, x2: W - M.r, y1: base, y2: base, stroke: V('--grid') }, svg);
    el('text', { x: M.l - 6, y: m.t + 8, 'text-anchor': 'end' }, svg).textContent = Math.round(conv(cap)) + (ft ? ' ft' : ' m');
    stripLabel(svg, 'Spill depth', 'How high water would rise behind a plug at each point before it found a way around. Top of the scale = more than shown; dashed = no way around within the search window.');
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
    var thr = opt.detect === 'basin' ? opt.bSmin : opt.th;
    el('line', { x1: M.l, x2: W - M.r, y1: fy(thr), y2: fy(thr), stroke: V('--rise'), 'stroke-dasharray': '4 3' }, svg);
    if (D.pp.s_km >= view[0] && D.pp.s_km <= view[1]) el('line', { x1: X(D.pp.s_km), x2: X(D.pp.s_km), y1: m.t, y2: base, stroke: '#666', 'stroke-dasharray': '3 3' }, svg);
    trackCross.push(el('line', { y1: m.t, y2: base, stroke: '#191919', visibility: 'hidden' }, svg));
    interact(svg, m.t, base);
  }

  // ---- expert picks: which point is the real pour point (saved in this browser)
  // Picks are saved per TD as a list (several candidates can be right).
  // Older saves held one pick per TD: read those as a one-item list.
  function getPicks() {
    var all; try { all = JSON.parse(localStorage.getItem('wgp-picks') || '{}'); } catch (e) { all = {}; }
    Object.keys(all).forEach(function (id) { if (!Array.isArray(all[id])) all[id] = [all[id]]; });
    return all;
  }
  function putPicks(all) { try { localStorage.setItem('wgp-picks', JSON.stringify(all)); } catch (e) {} }
  function countPicks() { var all = getPicks(); return Object.keys(all).reduce(function (n, id) { return n + all[id].length; }, 0); }
  // Same spot: within one spill test point (0.6 km), or both "the published pour point".
  // Add the pick, or remove it if this TD already has a pick at that spot.
  function togglePick(pick) {   // returns true when the pick was added (false: removed)
    var all = getPicks(), mine = all[pick.td] || [], here = myPicks();
    var hit = here.findIndex(function (p) { return samePick(p, pick); });
    if (hit >= 0) mine.splice(hit, 1); else mine.push(pick);
    if (mine.length) all[pick.td] = mine; else delete all[pick.td];
    putPicks(all); markUnsaved(); touchReview(pick.td);
    drawProfile();
    return hit < 0;
  }
  function removePick(n) {
    var all = getPicks(), mine = all[D.id] || [];
    mine.splice(n, 1);
    if (mine.length) all[D.id] = mine; else delete all[D.id];
    putPicks(all); markUnsaved(); touchReview(D.id); drawProfile();
  }
  // This TD's picks, each placed on the current river line by its lon/lat: km
  // positions shift when the line is recomputed, the location does not.
  // Same order as saved (so an index here is an index into the saved list).
  // Picks are part of reviewing: only the Review mode shows them (map, profile, list).
  function shownPicks() { return isExplore() ? [] : myPicks(); }
  function myPicks() {
    return (getPicks()[D.id] || []).map(function (pk) {
      var out = {}; for (var key in pk) out[key] = pk[key];
      if (pk.lon == null) return out;
      var best = 0, bd = Infinity, c = Math.cos(pk.lat * Math.PI / 180);
      for (var i = 0; i < D.lon.length; i++) {
        var dx = (D.lon[i] - pk.lon) * c, dy = D.lat[i] - pk.lat, d = dx * dx + dy * dy;
        if (d < bd) { bd = d; best = i; }
      }
      out.s_km = D.s_km[best];
      return out;
    });
  }
  function makePick(source, k) {
    // k: index into spill test points (null = the published pour point)
    var sp = D.spill, key = spillKey();
    var station = k == null ? D.pp.i : sp.i[k];
    return {
      td: D.id, river: document.getElementById('wgp-title').textContent.replace(' — elevation profile', ''),
      source: source, s_km: k == null ? D.pp.s_km : D.s_km[station],
      lon: k == null ? D.pp.lon : D.lon[station], lat: k == null ? D.pp.lat : D.lat[station],
      spill_m: k == null ? null : sp.depth[key][k], lake_km2: k == null ? null : (sp.lake_km2 || {})[key] ? sp.lake_km2[key][k] : null,
      plug_r_m: +key, dataset_pp_s_km: D.pp.s_km, dataset_pp: [D.pp.lon, D.pp.lat],
      settings: { detect: opt.detect, bSmin: opt.bSmin, bRatio: opt.bRatio, bAmin: opt.bAmin, predicted: 'top spill x lake area' },
      picked_at: new Date().toISOString(),
    };
  }
  function downloadPicks() {
    var all = getPicks(), list = [];
    Object.keys(all).forEach(function (id) { list = list.concat(all[id]); });
    // format 2: a TD can appear more than once (one entry per pick)
    var blob = new Blob([JSON.stringify({ format: 2, picks: list, notes: getNotes(), reviewed_at: getReviewedAt(), regions: getRegions() }, null, 2)], { type: 'application/json' });
    markSaved(); if (D) renderReview();
    var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'watergap-pour-point-picks.json';
    document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 0);
  }
  function renderOutlets(Q) {
    var box = document.getElementById('wgp-outlets');
    if (opt.detect !== 'basin') { box.classList.add('hide'); return; }
    box.classList.remove('hide');
    var key = spillKey(), sd = D.spill.depth[key];
    var all = rankedOutlets(Q), curC = cand.id === D.id ? cand.list[cand.i] : null;
    var top = all.slice(0, Math.max(3, curC && curC.kind === 'outlet' ? curC.rank : 0)), picks = myPicks(), nAll = all.length;
    setMarks(top.map(function (o, r) { return { k: o.k, s: o.s, rank: r + 1, predicted: o.predicted }; })
      .filter(function (o) { return exView() !== 'simple' || o.predicted; }));
    var near = function (s) { return picks.some(function (p) { return p.source !== 'published pour point' && Math.abs(p.s_km - s) < 0.6; }); };
    var ppPicked = picks.some(function (p) { return p.source === 'published pour point'; });
    var rows = top.map(function (o, r) {
      var hl = curC && curC.kind === 'outlet' && curC.rank === r + 1;
      var dpp = o.s - D.pp.s_km;
      return '<tr class="' + (near(o.s) ? 'picked' : '') + (hl ? ' hl' : '') + '" data-rank="' + (r + 1) + '" style="cursor:pointer" title="Select #' + (r + 1) + ' (key ' + (r + 1) + ')"><td>#' + (r + 1) + '</td><td class="n">km ' + o.s.toFixed(1) + '</td>' +
        '<td class="n k" title="' + Math.abs(dpp).toFixed(1) + ' km ' + (dpp >= 0 ? 'downstream' : 'upstream') + ' of the published pour point">' + (dpp >= 0 ? '+' : '−') + Math.abs(dpp).toFixed(1) + '</td>' +
        '<td class="n">' + fmt(o.spill) + '</td><td class="n">' + (bigOpen(o.k) ? '<span data-tip="No closed basin within the largest search area: probably no lake">–</span>' : o.area == null ? '–' : o.area.toFixed(o.area < 10 ? 1 : 0) + ' km²') + '</td>' +
        '<td>' + (o.predicted ? '<span class="wgp-help" data-help="predict" aria-label="Predicted pour point">◆</span>' : o.weak ? '<span class="k" title="Below the basin-outlet thresholds">weak</span>' : '') + '</td>' +
        '<td><button data-act="lake" data-k="' + o.k + '">Lake</button> <button class="pick' + (near(o.s) ? ' on' : '') + '" data-act="pick" data-k="' + o.k + '" data-rank="' + (r + 1) + '" title="' +
        (near(o.s) ? 'Picked: click to remove' : 'Add to your picks (you can pick several)') + '">' + (near(o.s) ? '✓ Picked' : 'Pick') + '</button></td></tr>';
    }).join('');
    var weak = all.length && all[0].weak;
    box.innerHTML = '<b>Candidate pour points</b> <span class="k">' + (weak
        ? 'no basin outlets with these settings; the best ' + top.length + ' points by spill × lake area (weak)'
        : 'top ' + top.length + ' of ' + nAll + ' outlets, by spill × lake area') + '</span>' +
      (top.length ? '<table><tr class="k"><td></td><td class="n">where</td><td class="n" title="km from the published pour point (+ downstream)">vs pub.</td><td class="n">spill</td><td class="n">lake</td><td></td><td></td></tr>' + rows + '</table>'
                  : '<div class="k" style="margin:4px 0">No basin outlets with these settings.</div>') +
      '';
    fitSide();
  }
  // The side pane is as wide as its widest part (the candidate table) needs, so it never
  // scrolls sideways; the profile charts take what is left (they redraw on resize).
  function fitSide() {
    var s = root.querySelector('.side'); if (!s) return;
    s.style.minWidth = '';
    var need = s.scrollWidth + (s.offsetWidth - s.clientWidth);   // content + its vertical scrollbar
    s.style.minWidth = Math.max(220, need) + 'px';
  }
  window.addEventListener('resize', function () { if (D) fitSide(); });

  // ------------------------------------------------------------ review
  // A river's review status comes from its picks: none = not reviewed; only
  // "published pour point" = confirmed; any other pick = corrected. Picks and
  // notes live in this browser (localStorage) until downloaded.
  var REVIEW_LABEL = { todo: 'Not reviewed', confirmed: 'Confirmed', corrected: 'Corrected' };
  function getNotes() { try { return JSON.parse(localStorage.getItem('wgp-notes') || '{}'); } catch (e) { return {}; } }
  function putNotes(n) { try { localStorage.setItem('wgp-notes', JSON.stringify(n)); } catch (e) {} }
  function unsaved() { try { return JSON.parse(localStorage.getItem('wgp-unsaved') || 'null') || { n: 0, since: null }; } catch (e) { return { n: 0, since: null }; } }
  function markUnsaved(n) { var u = unsaved(); u.n += n || 1; if (!u.since) u.since = Date.now(); try { localStorage.setItem('wgp-unsaved', JSON.stringify(u)); } catch (e) {} }
  // When each river's review last changed (any pick added, removed or cleared).
  function getReviewedAt() { try { return JSON.parse(localStorage.getItem('wgp-reviewed-at') || '{}'); } catch (e) { return {}; } }
  function touchReview(td) { var r = getReviewedAt(); r[td] = new Date().toISOString(); try { localStorage.setItem('wgp-reviewed-at', JSON.stringify(r)); } catch (e) {} }
  // Latest review time of a river: its recorded time, else its newest pick (picks made before this existed).
  function reviewTime(td, picks, at) {
    return (at || getReviewedAt())[td] || ((picks || getPicks())[td] || []).reduce(function (m, pk) { return pk.picked_at > m ? pk.picked_at : m; }, '');
  }
  function markSaved() { try { localStorage.setItem('wgp-unsaved', JSON.stringify({ n: 0, since: null })); } catch (e) {} }
  var lastQ = null;
  // Keyboard review: ↓/↑ step through the candidates (the published pour point, then
  // the outlets in ranked order), each plugged with its lake shown; Space picks.
  var cand = { list: [], i: -1, id: null };
  function buildCands(Q) {
    var cur = cand.id === D.id ? cand.list[cand.i] : null;
    cand.list = [{ kind: 'published', k: spillNearest(D.pp.s_km), s: D.pp.s_km }].concat(
      rankedOutlets(Q).map(function (o, r) { return { kind: 'outlet', k: o.k, s: o.s, rank: r + 1, predicted: o.predicted, weak: !!o.weak }; }));
    // keep the highlighted candidate across redraws (its rank can change with the settings)
    cand.i = cur ? cand.list.findIndex(function (c) { return c.kind === cur.kind && c.k === cur.k; }) : (cand.id === D.id ? cand.i : -1);
    cand.id = D.id;
  }
  // ← / →: the next candidate upstream / downstream along the river (any rank).
  function stepAlong(d) {
    if (!D || !cand.list.length) return;
    var here = lake.k != null ? D.s_km[D.spill.i[lake.k]] : D.pp.s_km, best = -1;
    cand.list.forEach(function (c, i) {
      var cs = D.s_km[D.spill.i[c.k]];
      if (d > 0 ? cs > here + 1e-6 : cs < here - 1e-6) {
        if (best < 0 || (d > 0 ? cs < D.s_km[D.spill.i[cand.list[best].k]] : cs > D.s_km[D.spill.i[cand.list[best].k]])) best = i;
      }
    });
    if (best >= 0) showCand(best); else toast(d > 0 ? 'No candidate further downstream.' : 'No candidate further upstream.');
  }
  function showCand(i) {
    if (!D || !cand.list.length) return;
    cand.i = Math.max(0, Math.min(cand.list.length - 1, i));
    setPlug(cand.list[cand.i].k, null);
    lake.panPending = true;   // locked: bring it into view even if it was already selected
  }
  // Lake tour: which candidate lake is shown ("#1 predicted · 2 of 4")
  function tourLabel() {
    var v = document.getElementById('wgp-tour-v'); if (!v || !D) return;
    var c = cand.id === D.id ? cand.list[cand.i] : null, n = cand.list.length;
    v.textContent = c ? (c.kind === 'published' ? 'Published pour point' : '#' + c.rank + (c.predicted ? ' predicted' : '')) + ' · ' + (cand.i + 1) + ' of ' + n
      : lake.k != null ? 'Plug at km ' + D.s_km[D.spill.i[lake.k]].toFixed(1) : '';
    document.getElementById('wgp-tour-prev').disabled = !c || cand.i <= 0;
    document.getElementById('wgp-tour-next').disabled = !n || (c && cand.i >= n - 1);
  }
  function candPicked(c) {
    return myPicks().some(function (p) {
      return c.kind === 'published' ? p.source === 'published pour point'
        : p.source !== 'published pour point' && Math.abs(p.s_km - c.s) < 0.6;
    });
  }
  function candPick(c) {
    return c.kind === 'published' ? makePick('published pour point', null)
      : makePick((c.weak ? 'weak point #' : 'outlet #') + c.rank + (c.predicted ? ' (predicted)' : ''), c.k);
  }
  function riverTitle() { return document.getElementById('wgp-title').textContent.replace(' — elevation profile', ''); }
  function unpickAt(id, at) {
    var all = getPicks(), mine = (all[id] || []).filter(function (p) { return p.picked_at !== at; });
    if (mine.length) all[id] = mine; else delete all[id];
    putPicks(all); markUnsaved(); touchReview(id);
  }
  // Enter: on to the next unreviewed river. It never picks: with no picks, this river
  // is skipped and stays unreviewed.
  function doneRiver() {
    if (!D) return;
    var id = D.id, name = riverTitle(), n = (getPicks()[id] || []).length;
    toast((n ? 'Done with ' : 'Skipped (not reviewed): ') + name, 'Back', function () { go(id); });
    nextUnreviewed();
  }
  // 1: the published pour point is right, then the next river.
  function publishedRight() {
    if (!D) return;
    var id = D.id, name = riverTitle(), pk = null;
    if (!(getPicks()[id] || []).some(function (p) { return p.source === 'published pour point'; })) { pk = makePick('published pour point', null); togglePick(pk); }
    toast('Confirmed the published pour point for ' + name, 'Undo', function () { if (pk) unpickAt(id, pk.picked_at); go(id); });
    nextUnreviewed();
  }
  function predictedK() { var q = lastQ && lastQ.preds.filter(function (x) { return !x.edge; })[0]; return q ? q.k : null; }
  function renderReview() {
    if (!D) return;
    var picks = myPicks(), st = reviewOf(getPicks()[D.id]), pk = predictedK();
    var near = function (k) {
      if (k == null) return false; var s0 = D.s_km[D.spill.i[k]];
      return picks.some(function (p) { return p.source !== 'published pour point' && Math.abs(p.s_km - s0) < 0.6; });
    };
    var on = { published: picks.some(function (p) { return p.source === 'published pour point'; }), prediction: near(pk), plugged: near(lake.k) };
    // Each button says where it puts the pick. The river opens plugged at the prediction,
    // so "plugged point" only differs once the chart is clicked somewhere else.
    var kmOf = function (k) { return 'km ' + D.s_km[D.spill.i[k]].toFixed(1); };
    // "Plugged point" is for a plug placed by hand: on a candidate, that candidate's
    // own pick (Space, or its button / Pick) records the same place.
    var onC = lake.k != null ? cand.list[cand.i] : null, onPub = !!onC && onC.kind === 'published';
    var samePlug = lake.k != null && (lake.k === pk || !!onC);
    var lbl = {
      published: '✓ Published <span class="k">' + D.pp.s_km.toFixed(1) + '</span>',
      prediction: '◆ Prediction' + (pk != null ? ' <span class="k">' + kmOf(pk).replace('km ', '') + '</span>' : ''),
      plugged: 'Plugged' + (lake.k != null && !samePlug ? ' <span class="k">' + kmOf(lake.k).replace('km ', '') + '</span>' : ''),
    };
    var curC = cand.list[cand.i];
    document.querySelectorAll('#wgp-review [data-rv]').forEach(function (b) {
      var v = b.dataset.rv;
      b.innerHTML = lbl[v];
      b.classList.toggle('hl', v === 'published' && !!curC && curC.kind === 'published');
      b.classList.toggle('on', !!on[v] && !(v === 'plugged' && samePlug));
      b.disabled = (v === 'prediction' && pk == null) || (v === 'plugged' && (lake.k == null || samePlug));
      if (v === 'plugged') b.title = lake.k == null ? 'Click the chart to plug the river, then record that point'
        : samePlug ? 'The plug is on ' + (onPub ? 'the published pour point' : onC ? 'candidate #' + onC.rank + ' (Space picks it)' : 'the prediction') + '. Click the chart to plug the river somewhere else, then record that point'
        : 'Record the plugged point as this river\'s pour point';
    });
    var se = document.getElementById('wgp-rv-state'); se.textContent = REVIEW_LABEL[st]; se.className = 'rv-st ' + st;
    var note = document.getElementById('wgp-rv-note');
    if (note.dataset.td !== D.id) {
      note.value = getNotes()[D.id] || ''; note.dataset.td = D.id;
      document.getElementById('wgp-rv-note-row').style.display = note.value ? '' : 'none';
    }
    document.getElementById('wgp-rv-note-btn').textContent = note.value ? '✎ note ✓' : '✎ note';
    document.getElementById('wgp-rv-picks').innerHTML = picks.length
      ? '<span>Picks:</span> ' + picks.map(function (p, n) {
          var s0 = p.source === 'published pour point' ? D.pp.s_km : p.s_km;
          return '<span class="chip"><b>km ' + s0.toFixed(1) + '</b> <span class="k">' + esc(p.source) + '</span> <button data-act="unpick" data-n="' + n + '" title="Remove this pick">✕</button></span>';
        }).join(' ') + (picks.length > 1 ? ' <button data-act="clear">Clear all</button>' : '')
      : '';
    var u = unsaved(), stale = u.n && (u.n >= 10 || Date.now() - (u.since || 0) > 864e5);
    document.getElementById('wgp-rv-save').innerHTML =
      '<button data-act="download" title="Save every pick and note made in this browser to a file (to keep, send, or load in another browser)">⬇ Export picks (' + countPicks() + ')</button>' +
      '<span class="unsaved' + (stale ? ' stale' : '') + '" title="Picks and notes are saved in this browser as you go; export them to keep a copy outside it">' +
      (u.n ? (stale ? '⚠ ' : '') + u.n + ' change' + (u.n > 1 ? 's' : '') + ' not exported' : '✓ all exported') + '</span>' +
      '<span class="sp"></span><button data-act="load" title="Load an exported picks file: adds its picks and notes to this browser">⤒ Import picks…</button>';
    renderProgress();
  }
  // "312 of 2,464 reviewed" over the river list as filtered by search and region.
  function renderProgress() {
    loadRivers().then(function () {
      var L = listed(Object.assign({}, RL.st, { status: '' })), picks = getPicks();
      var n = L.filter(function (r) { return reviewOf(picks[r.id]) !== 'todo'; }).length;
      var pe = document.getElementById('wgp-rv-prog');
      pe.textContent = n.toLocaleString() + '/' + L.length.toLocaleString();
      pe.title = n.toLocaleString() + ' of ' + L.length.toLocaleString() + ' rivers reviewed' +
        (RL.st.region ? ' in ' + areaLabel() : '') + (RL.st.q.trim() ? ' matching “' + RL.st.q.trim() + '”' : '');
    });
  }
  // The next river in the list (as filtered and sorted) that isn't reviewed.
  function nextUnreviewed() {
    loadRivers().then(function () {
      // The list as searched and filtered by region, but not by review status (a
      // "Reviewed" filter would leave nothing to find); same sort as the list.
      var L = listed(Object.assign({}, RL.st, { status: '' })), picks = getPicks(), i = L.findIndex(function (r) { return r.id === currentId; });
      for (var d = 1; d <= L.length; d++) {
        var r = L[(i + d + L.length) % L.length];
        if (r.id !== currentId && reviewOf(picks[r.id]) === 'todo') { go(r.id, lakeState(r)); return; }
      }
      toast('Every river in this list is reviewed' + (RL.st.region || RL.st.q.trim() ? ' (' + [areaLabel(), RL.st.q.trim()].filter(Boolean).join(', ') + ')' : '') + '.');
    });
  }
  function decide(kind) {
    if (!D) return;
    var pk = predictedK();
    var onC = cand.list[cand.i];
    if (kind === 'plugged' && lake.k != null && (lake.k === pk || onC)) {
      if (onC) togglePick(candPick(onC)); else toast('The plug is on the prediction: use “◆ Prediction”, or click the chart to plug the river somewhere else.');
      return;
    }
    var predC = cand.list.find(function (c) { return c.kind === 'outlet' && c.predicted; });
    var pick = kind === 'published' ? makePick('published pour point', null)
      : kind === 'prediction' ? (predC ? candPick(predC) : null)
      : (lake.k == null ? null : makePick('plugged point', lake.k));
    if (!pick) return;
    togglePick(pick);
  }
  var toastEl = document.createElement('div'); toastEl.id = 'wgp-toast'; document.body.appendChild(toastEl);
  var toastTimer = 0;
  function toast(msg, action, fn) {
    toastEl.innerHTML = '<span>' + esc(msg) + '</span>' + (action ? '<button>' + esc(action) + '</button>' : '');
    if (action) toastEl.querySelector('button').onclick = function () { toastEl.style.display = 'none'; fn(); };
    toastEl.style.bottom = (root.classList.contains('open') ? root.getBoundingClientRect().height + 12 : 20) + 'px';
    toastEl.style.display = 'flex';
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { toastEl.style.display = 'none'; }, 6000);
  }
  // Merge a downloaded picks file into this browser's picks and notes.
  function loadPicksFile(file) {
    file.text().then(function (txt) {
      var j = JSON.parse(txt), raw = j.picks || [], list = [];
      (Array.isArray(raw) ? raw : Object.keys(raw).map(function (k) { return raw[k]; }))
        .forEach(function (x) { list = list.concat(Array.isArray(x) ? x : [x]); });
      var all = getPicks(), added = 0, had = 0;
      list.forEach(function (p) {
        if (!p || !p.td) return;
        var mine = all[p.td] || [];
        // The same spot is the same pick, whichever control made it or whatever its
        // label (labels differed between controls before): as when picking.
        var dup = mine.some(function (q) { return q.picked_at === p.picked_at || samePick(q, p); });
        if (dup) had++; else { mine.push(p); all[p.td] = mine; added++; }
      });
      var notes = getNotes(), fn = j.notes || {}, nNew = 0, nKept = 0;
      Object.keys(fn).forEach(function (td) {
        if (!notes[td]) { notes[td] = fn[td]; nNew++; } else if (notes[td] !== fn[td]) nKept++;
      });
      var ra = getReviewedAt(), fa = j.reviewed_at || {};
      Object.keys(fa).forEach(function (td) { if (!ra[td] || fa[td] > ra[td]) ra[td] = fa[td]; });
      try { localStorage.setItem('wgp-reviewed-at', JSON.stringify(ra)); } catch (e) {}
      var regs = getRegions();
      (j.regions || []).forEach(function (g) { if (g && g.name && g.bbox && !regs.some(function (x) { return x.name === g.name; })) regs.push(g); });
      putRegions(regs);
      putPicks(all); putNotes(notes);
      var note = document.getElementById('wgp-rv-note'); note.dataset.td = '';
      if (D) drawProfile();
      toast('Loaded ' + list.length + ' picks: ' + added + ' new, ' + had + ' already here' +
        (nNew || nKept ? '; ' + nNew + ' note' + (nNew === 1 ? '' : 's') + ' added' + (nKept ? ', ' + nKept + ' kept as they were here (different in the file)' : '') : '') + '.');
    }).catch(function (e) { toast('Could not read that file (' + e.message + ').'); });
  }
  (function () {
    var box = document.getElementById('wgp-review');
    document.getElementById('wgp-rv-done').addEventListener('click', doneRiver);
    document.querySelector('#wgp-review .kbdhelp').title = [
      'Keys',
      '0 · published pour point;  1–9 · outlet with that rank',
      '↓ ↑ · step through the candidates by rank',
      '← → · previous / next candidate along the river',
      'Space · pick the selected candidate;  Delete · remove that pick',
      'Enter · next unreviewed river (picks nothing)',
      'Shift+Enter · published is right, next river',
      'N / P · next / previous river in the list, reviewed or not (or ] [)',
      'L · lock the zoom (zooming the map yourself does too)',
      'Z · close-up on / off'].join('\n');
    document.getElementById('wgp-rv-note-btn').addEventListener('click', function () {
      var row = document.getElementById('wgp-rv-note-row'), open = row.style.display === 'none';
      row.style.display = open ? '' : 'none';
      if (open) document.getElementById('wgp-rv-note').focus();
    });
    box.addEventListener('click', function (ev) {
      var b = ev.target.closest('button'); if (!b || !shown()) return;
      if (b.dataset.rv) return decide(b.dataset.rv);
      var act = b.dataset.act;
      if (act === 'unpick') removePick(+b.dataset.n);
      else if (act === 'clear') { var all = getPicks(); delete all[D.id]; putPicks(all); markUnsaved(); touchReview(D.id); drawProfile(); }
      else if (act === 'download') downloadPicks();
      else if (act === 'load') document.getElementById('wgp-rv-file').click();
    });
    document.getElementById('wgp-rv-file').addEventListener('change', function (e) {
      if (e.target.files[0]) loadPicksFile(e.target.files[0]); e.target.value = '';
    });
    var note = document.getElementById('wgp-rv-note'), nt = 0, dirty = false;
    note.addEventListener('input', function () {
      // The river and the text as typed: by the time the save runs, the box may
      // already show the next river's note.
      var td = note.dataset.td, v = note.value.trim(); if (!td) return;
      clearTimeout(nt);
      nt = setTimeout(function () {
        var n = getNotes();
        if (v) n[td] = v; else delete n[td];
        putNotes(n); if (!dirty) { markUnsaved(); dirty = true; } renderReview();
      }, 400);
    });
    note.addEventListener('blur', function () { dirty = false; });
  })();

  function drawLakeTrack(Q) {
    var svg = document.getElementById('wgp-la'); svg.innerHTML = '';
    var h = svg.clientHeight, m = { t: 6, b: 4 }, base = h - m.b, half = D.spill.step_m / 2000;
    var vals = Q.la.filter(function (v, j) { return v != null && Q.S[j] >= view[0] - 1 && Q.S[j] <= view[1] + 1; });
    var cap = Math.max(5, Math.min(50, vals.length ? Math.max.apply(null, vals) : 5));
    var fy = function (v) { return m.t + (1 - Math.min(v, cap) / cap) * (base - m.t); };
    el('line', { x1: M.l, x2: W - M.r, y1: base, y2: base, stroke: V('--grid') }, svg);
    el('text', { x: M.l - 6, y: m.t + 8, 'text-anchor': 'end' }, svg).textContent = Math.round(cap) + ' km²';
    el('text', { x: M.l - 6, y: base, 'text-anchor': 'end' }, svg).textContent = '0';
    stripLabel(svg, 'Lake area', 'Area of the lake just below the spill level at each point; orange = qualifies as a basin outlet.');
    var cpv = el('clipPath', { id: 'wgp-la-clip' }, el('defs', {}, svg));
    el('rect', { x: M.l, y: 0, width: Math.max(0, W - M.l - M.r), height: h }, cpv);
    var gg = el('g', { 'clip-path': 'url(#wgp-la-clip)' }, svg);
    var basinOk = opt.detect === 'basin' ? Q.hi : Q.S.map(function (s, j) {
      var v = Q.sd[j], a = Q.la[j];
      return C.isBasinOutlet(v, a, Q.NO, opt);
    });
    Q.S.forEach(function (s, j) {
      var a = Q.la[j]; if (a == null) return;
      var top = fy(a);
      el('rect', { x: X(s - half) + 0.5, width: Math.max(1, X(s + half) - X(s - half) - 1), y: top, height: Math.max(0, base - top),
                   fill: basinOk[j] ? V('--rise') : V('--land') }, gg);
    });
    if (opt.detect === 'basin') el('line', { x1: M.l, x2: W - M.r, y1: fy(opt.bAmin), y2: fy(opt.bAmin), stroke: V('--rise'), 'stroke-dasharray': '4 3' }, svg);
    if (D.pp.s_km >= view[0] && D.pp.s_km <= view[1]) el('line', { x1: X(D.pp.s_km), x2: X(D.pp.s_km), y1: m.t, y2: base, stroke: '#666', 'stroke-dasharray': '3 3' }, svg);
    trackCross.push(el('line', { y1: m.t, y2: base, stroke: '#191919', visibility: 'hidden' }, svg));
    interact(svg, m.t, base);
  }

  // Why the published pour point can sit off the gap this profile shows.
  function ppText() {
    var p = (D && D.pp) || {};
    return 'Where the pour point sits in the published database (Lee 2026). It was located on coarser global data' +
      (p.dem ? ' (' + p.dem + ' elevation, about 90 m, and a river network of about 500 m)' : ' (about 90 m elevation and a river network of about 500 m)') +
      ' than this profile (30 m elevation along the traced river), so it can be a few km, occasionally up to ~10 km, from where the river cuts through the ridge.' +
      (p.snap_m ? ' Moved ' + (p.snap_m >= 1000 ? (p.snap_m / 1000).toFixed(1) + ' km' : Math.round(p.snap_m) + ' m') + ' onto this river line.' : '');
  }
  function ppNote() { return '<b>Published pour point</b><br><span class="k">' + esc(ppText()) + '</span>'; }
  function tipAt(i) {
    if (seaOn()) {
      var b = D.bed[i], dd = sea.level - b;
      return '<b>km ' + D.s_km[i].toFixed(1) + '</b><br><span class="k">River bed</span> ' + fmt(b) + ' asl<br>' +
        (dd > 0 ? '<span class="k">Under the sea by</span> ' + fmt(dd) : '<span class="k">Above the sea by</span> ' + fmt(-dd));
    }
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
      (D.pp && Math.abs(D.s_km[i] - D.pp.s_km) <= 0.6 ? '<div style="margin:3px 0;padding-top:3px;border-top:1px solid #eee">' + ppNote() + '</div>' : '') +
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
  // The terrain grid for a plug at spill index k: the large-lake grid (spill.big,
  // pass 3) when k is one of its outlets at the current plug size, else the normal one.
  function bigOutlet(k) {
    var b = D.spill.big; if (!b || k == null) return null;
    for (var j = 0; j < b.outlets.length; j++) if (b.outlets[j].k === k && String(b.outlets[j].r) === spillKey()) return b.outlets[j];
    return null;
  }
  function bigOpen(k) { var o = bigOutlet(k); return !!(o && o.status !== 'bounded'); }
  function gridFor(k) { return bigOutlet(k) ? D.spill.big.grid : D.spill.grid; }
  function loadGrid(g) {
    g = g || D.spill.grid;
    var key = D.id + '|' + g.file;
    if (lake.grids[key]) return lake.grids[key];
    var id = D.id;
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
      return { id: id, key: key, g: g, z: z, w: bmp.width, h: bmp.height, rc: rc, code: code };
    });
    p.catch(function () { delete lake.grids[key]; });
    lake.grids[key] = p;
    return p;
  }
  // Fill from just upstream of the plug through every cell below `level` (4-connected),
  // never entering the plug disc. Returns the mask and whether it reached downstream.
  function setPlug(k, levelAbove, noFit) {
    if (!D || !D.spill || k == null) return;
    lake.panPending = lake.k !== k;
    lake.k = k;   // in a close-up, the next lake gets its own close-up; locked: pan to it (renderLake)
    // The info box pinned to the plug (mouse not on the chart) follows it to the new one.
    if (pinS != null) pinS = D.s_km[D.spill.i[k]];
    if (cand.id === D.id && !(cand.list[cand.i] && cand.list[cand.i].k === k))
      cand.i = cand.list.findIndex(function (c) { return c.k === k; });
    var sd = D.spill.depth[spillKey()][k];
    var spillAbove = (sd == null || sd === D.spill.no_escape) ? null : sd;
    lake.spillAbove = spillAbove;
    // Default: the fullest lake that still stays behind the plug on the drawn terrain
    // (C.heldLevel, chosen in renderLake once the terrain is in; 2 m below meanwhile).
    lake.level = levelAbove != null ? levelAbove : (spillAbove != null ? Math.max(0, spillAbove - 2) : 300);
    lake.autoLevel = levelAbove == null && spillAbove != null;
    lake.held = null;                   // found with the terrain (renderLake)
    var sl = document.getElementById('wgp-level');
    // Up to a little past the spill level (enough to see where the water gets out), not
    // hundreds of metres past it: everything above the spill level is overflow, not lake.
    // With no spill level within the search window, the water never gets out: a fixed range.
    sl.max = spillAbove != null ? overMax(spillAbove) : 600;
    lake.level = Math.min(lake.level, +sl.max); sl.value = lake.level;
    levelTick();
    drawProfile();
    var i = xsRest(); mapHover(i, drawXs(i));
    renderLake();
    tourLabel();
  }
  function overMax(spill) { return Math.ceil((spill + Math.max(5, 0.15 * spill)) * 10) / 10; }
  // The spill level marked on the water-level slider (thumb ~14 px wide), and the stretch
  // past it (overflow) in red.
  function levelTick() {
    var sl = document.getElementById('wgp-level'), t = document.getElementById('wgp-level-tick'), o = document.getElementById('wgp-level-over');
    if (lake.spillAbove == null) { t.style.display = 'none'; o.style.display = 'none'; return; }
    var f = Math.min(1, lake.spillAbove / +sl.max), w = sl.offsetWidth || 160, x = 7 + f * (w - 14);
    t.style.left = (x - 1) + 'px'; t.style.display = 'block';
    o.style.left = x + 'px'; o.style.width = Math.max(0, w - 7 - x) + 'px'; o.style.display = 'block';
  }
  // Where the cross-section rests when the mouse isn't over the charts: the plug, else the pour point.
  function xsRest() { return D && D.spill && lake.k != null ? D.spill.i[lake.k] : D.pp.i; }
  var lakeRaf = 0;
  function renderLake() {
    cancelAnimationFrame(lakeRaf);
    lakeRaf = requestAnimationFrame(function () {
      if (!D || lake.k == null) return;
      var info = document.getElementById('wgp-lake-info');
      info.textContent = 'Loading terrain…';
      var gk = gridFor(lake.k);
      loadGrid(gk).then(function (G) {
        if (!D || G.id !== D.id || lake.k == null || G.g !== gridFor(lake.k)) return;
        var kStation = D.spill.i[lake.k], bed = C.bedAt(D, kStation);
        if (lake.autoLevel) {           // the fullest lake that holds on this grid (as the pipeline measures it)
          lake.autoLevel = false;
          lake.level = lake.held = C.heldLevel(G, kStation, D.s_km.length, +spillKey(), bed, lake.spillAbove).above;
          document.getElementById('wgp-level').value = lake.level;
        }
        var level = bed + lake.level;
        var res = floodLake(G, lake.k, level), m = res.mask, g = G.g;
        // Above the spill level (or wherever the water gets round the plug on this grid) it
        // is overflow, not a lake: drawn red, and no lake numbers.
        var over = res.reached || (lake.spillAbove != null && lake.level > lake.spillAbove + 1e-6);
        var col = over ? [214, 39, 40] : [37, 125, 224];
        // A copy of the drawn water (its box) for the cross-section: the fill buffer is
        // reused by every later flood on this grid.
        var wb = null;
        if (res.cells) {
          var b0 = res.box, ww = b0[3] - b0[2] + 1, hh = b0[1] - b0[0] + 1; wb = new Uint8Array(ww * hh);
          for (var r0 = 0; r0 < hh; r0++) wb.set(m.subarray((b0[0] + r0) * G.w + b0[2], (b0[0] + r0) * G.w + b0[3] + 1), r0 * ww);
        }
        lake.wet = { id: D.id, k: lake.k, code: G.code, g: G.g, box: res.box, bits: wb, level: level, over: over };
        // Paint only the lake's box (not the whole grid: up to 4,000 cells a side), on one
        // canvas reused from render to render.
        if (res.cells) {
          var bx = res.box, bw = bx[3] - bx[2] + 1, bh = bx[1] - bx[0] + 1;
          var c = lake.canvas || (lake.canvas = document.createElement('canvas'));
          c.width = bw; c.height = bh;
          var cx = c.getContext('2d'), img = cx.createImageData(bw, bh), a = img.data;
          for (var rr = 0; rr < bh; rr++) {
            var q0 = (bx[0] + rr) * G.w + bx[2], o = rr * bw * 4;
            for (var cc = 0; cc < bw; cc++, o += 4) if (m[q0 + cc]) { a[o] = col[0]; a[o + 1] = col[1]; a[o + 2] = col[2]; a[o + 3] = 150; }
          }
          cx.putImageData(img, 0, 0);
          var ext = [g.x0 + bx[2] * g.res_m, g.y1 - (bx[1] + 1) * g.res_m, g.x0 + (bx[3] + 1) * g.res_m, g.y1 - bx[0] * g.res_m];
          var src = new ol.source.ImageStatic({ url: c.toDataURL(), imageExtent: ext, projection: G.code });
          if (!lake.layer) { lake.layer = new ol.layer.Image({ source: src, zIndex: 99980, opacity: window.wgpLakeOpacity() }); map.addLayer(lake.layer); }
          else { lake.layer.setSource(src); lake.layer.setVisible(true); }
        } else if (lake.layer) lake.layer.setVisible(false);
        // plug disc on the map
        var poly = ol.geom.Polygon.circular([D.lon[kStation], D.lat[kStation]], +spillKey(), 72).transform('EPSG:4326', 'EPSG:3857');
        if (!lake.plugF || !mapSrc.hasFeature(lake.plugF)) { lake.plugF = ourFeature('plug'); mapSrc.addFeature(lake.plugF); }
        lake.plugF.setGeometry(poly);
        // The lake's extent with the plug, for the close-up (Z).
        var pe = poly.getExtent();
        lake.ext = res.cells > 0 ? ol.extent.extend(gridBoxExtent(G, res.box), pe) : pe.slice();
        if (mapMode === 'close') map.getView().fit(lake.ext, { padding: mapPad(), duration: 300, maxZoom: 14 });
        else if (zoomLock && lake.panPending) { lake.panPending = false; panToPlug(); }
        if (xsCur != null) drawXs(xsCur);
        var area = res.cells * g.res_m * g.res_m / 1e6, depth = level - res.minZ, big = bigOutlet(lake.k);
        var lv = function (m) { return ft || m % 1 === 0 ? fmt(m) : (Math.round(m * 10) / 10).toFixed(1) + ' m'; };
        var lvEl = document.getElementById('wgp-level-v');
        lvEl.textContent = '+' + lv(lake.level) + ' · ' + lv(level) + ' asl';
        lvEl.setAttribute('data-tip', 'The water surface: ' + lv(lake.level) + ' above the river bed at the plug (the bed is at ' + lv(bed) +
          '), which is ' + lv(level) + ' above sea level (asl).' + (lake.spillAbove != null ? ' Above +' + lv(lake.spillAbove) + ' (the spill level, the green mark) the water gets around the plug.' : ''));
        var chip = function (cls, label, val) { return '<span class="wgp-chip ' + cls + '">' + (label ? label + ' ' : '') + '<b>' + val + '</b></span>'; };
        // A pass-3 result that never closed: the water reached the edge of the largest
        // window searched, so it most likely gets away (e.g. down into a lowland next
        // door). Draw where it goes, but don't present it as a lake.
        var open = big && big.status !== 'bounded';
        var status = over ? '<span class="wgp-chip warn" data-tip="Above the spill level the water gets around the plug and flows on downstream: the red area shows where it spreads, not a lake. Lower the water level to the spill mark (or press Reset) for the lake the plug holds.">⚠ overflows around the plug' +
            (lake.spillAbove != null ? ' above +' + fmt(lake.spillAbove) : '') + '</span>'
          : open ? '<span class="wgp-chip warn" data-tip="Even the largest search area (±' + Math.round(big.win_m / 1000) + ' km) has no closed basin: the water reaches its edge, so it most likely gets away (for example down into a lowland next door). The blue area only shows where it spreads.">⚠ no closed basin within ±' + Math.round(big.win_m / 1000) + ' km: probably no lake</span>'
          : res.edge ? chip('warn', '', '⚠ reaches the edge of the terrain grid (may be bigger)')
          : chip('ok', '', '✓ held behind the plug');
        info.innerHTML =
          chip('', 'Plug', 'km ' + D.s_km[kStation].toFixed(1) + ' · ' + (+spillKey() / 1000) + ' km' +
            (cand.list[cand.i] && cand.list[cand.i].kind === 'published' && Math.abs(D.s_km[kStation] - D.pp.s_km) > 0.05
              ? ' <span class="k" style="font-weight:400" title="The flood test runs once per km: the published pour point (km ' + D.pp.s_km.toFixed(1) + ') is plugged at the nearest test point">≈ published ' + D.pp.s_km.toFixed(1) + '</span>' : '')) +
          chip('', 'Spill', lake.spillAbove == null ? 'not within the window' : '+' + fmt(lake.spillAbove)) +
          chip('', 'Lake', open || over ? '–' : area.toFixed(area < 10 ? 1 : 0) + ' km²') +
          chip('', 'Depth', res.cells && !open && !over ? fmt(depth) : '–') +
          chip('', 'Volume', res.cells && !open && !over ? fmtVol(res.vol) : '–') + status +
          (big ? '<span class="wgp-chip note">large-lake grid: ' + Math.round(g.res_m) + ' m cells, ±' + Math.round(big.win_m / 1000) + ' km, Copernicus</span>' : '');
        info.title = 'Plug at km ' + D.s_km[kStation].toFixed(1) + ' (' + (+spillKey() / 1000) + ' km disc) · spill level ' +
          (lake.spillAbove == null ? 'not reached within the search window' : '+' + fmt(lake.spillAbove)) + ' · water level +' + fmt(lake.level) +
          ' (' + fmt(level) + ' above sea level) · ' + (over ? '' : 'lake ' + area.toFixed(1) + ' km², up to ' + fmt(depth) + ' deep, ' + fmtVol(res.vol) + ' · ') +
          (over ? 'above the spill level the water gets around the plug (overflow, not a lake)' : res.edge ? 'the lake reaches the edge of the terrain grid' : 'the water stays behind the plug');
      }).catch(function (e) { info.textContent = 'Could not load terrain (' + e.message + ').'; });
    });
  }
  function clearLake() {
    if (lake.layer && typeof map !== 'undefined') { map.removeLayer(lake.layer); }
    lake.layer = null;
    if (lake.plugF && mapSrc && mapSrc.hasFeature(lake.plugF)) mapSrc.removeFeature(lake.plugF);
    lake.plugF = null; lake.k = null; lake.wet = null;
    var info = document.getElementById('wgp-lake-info');
    if (info) { info.textContent = 'Click the chart to plug the river there and see the lake that backs up behind it.'; info.title = ''; }
    lake.spillAbove = null;
    var tk = document.getElementById('wgp-level-tick'); if (tk) tk.style.display = 'none';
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

  function fmt1(m) { return ft || Math.abs(m % 1) < 0.05 ? fmt(Math.round(m * 10) / 10) : (Math.round(m * 10) / 10).toFixed(1) + ' m'; }
  var xsCur = null;
  // Where the drawn lake (lake.wet) covers a cross-section: sampled from the flooded
  // cells of the terrain grid along the transect (station to each tip).
  function xsWet(row, OFF) {
    var W = lake.wet, g = W.g, b = W.box, bw = b[3] - b[2] + 1;
    if (!W.bits || !row.tip_l || !row.tip_r) return null;
    var P = function (ll) { return proj4('EPSG:4326', W.code, ll); };
    var c = P([D.lon[row.i], D.lat[row.i]]), L = P(row.tip_l), R = P(row.tip_r), W2 = OFF[OFF.length - 1];
    var at = function (x, y) {
      var rr = Math.floor((g.y1 - y) / g.res_m), cc = Math.floor((x - g.x0) / g.res_m);
      return rr >= b[0] && rr <= b[1] && cc >= b[2] && cc <= b[3] && W.bits[(rr - b[0]) * bw + (cc - b[2])] === 1;
    };
    var wet = [], j, f;
    for (j = OFF.length - 1; j >= 0; j--) { f = OFF[j] / W2; wet.push(at(c[0] + f * (L[0] - c[0]), c[1] + f * (L[1] - c[1]))); }
    wet.push(at(c[0], c[1]));
    for (j = 0; j < OFF.length; j++) { f = OFF[j] / W2; wet.push(at(c[0] + f * (R[0] - c[0]), c[1] + f * (R[1] - c[1]))); }
    return wet;
  }
  function drawXs(i) {
    xsCur = i;
    var rows = D.xsec.rows, row = rows[0];
    rows.forEach(function (r) { if (Math.abs(r.i - i) < Math.abs(row.i - i)) row = r; });
    var k = row.i, OFF = D.xsec.offsets_m, svg = document.getElementById('wgp-xs'); svg.innerHTML = '';
    var w = svg.clientWidth, h = svg.clientHeight, m = { l: 46, r: 10, t: 16, b: 22 };
    if (w < 50 || h < 50) return row;
    var pts = [];
    for (var j = OFF.length - 1; j >= 0; j--) pts.push([-OFF[j], row.l[j]]);
    pts.push([0, D.bed[k]]);
    for (j = 0; j < OFF.length; j++) pts.push([OFF[j], row.r[j]]);
    // Fixed scale for the whole TD: height above the river bed at that cross-section,
    // from the lowest to the highest point of any cross-section on this TD.
    var bedK = D.bed[k], rng = xsRange(), lo = rng[0], hi = rng[1];
    if (seaOn() && sea.level - bedK > hi - (hi - lo) * 0.05) hi = sea.level - bedK + (hi - lo) * 0.08;   // the sea level stays in view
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
    if (seaOn()) {   // the sea: wherever the ground of this cross-section is below the chosen level
      var sl = sea.level, ys = fy(sl);
      for (var a2 = 0; a2 < pts.length; a2++) {
        if (pts[a2][1] == null || pts[a2][1] >= sl) continue;
        var b2 = a2; while (b2 + 1 < pts.length && pts[b2 + 1][1] != null && pts[b2 + 1][1] < sl) b2++;
        var sp = 'M' + fx(pts[a2][0]).toFixed(1) + ',' + ys.toFixed(1) + 'L' + fx(pts[b2][0]).toFixed(1) + ',' + ys.toFixed(1);
        for (var q2 = b2; q2 >= a2; q2--) sp += 'L' + fx(pts[q2][0]).toFixed(1) + ',' + fy(pts[q2][1]).toFixed(1);
        el('path', { d: sp + 'Z', fill: SEA_FILL, 'fill-opacity': 0.55 }, plot);
        a2 = b2;
      }
      el('line', { x1: m.l, x2: w - m.r, y1: ys, y2: ys, stroke: SEA_LINE, 'stroke-width': 1.2 }, plot);
      el('text', { x: w - m.r - 2, y: ys - 3, 'text-anchor': 'end', style: 'fill:' + SEA_LINE + ';font-size:10px' }, plot).textContent = 'sea level ' + fmt(sl) + ' asl';
    }
    // The water of the lake on the map, where it covers this cross-section (red: overflow)
    if (!seaOn() && lake.k != null && lake.wet && lake.wet.id === D.id) {
      var lv = lake.wet.level, wcol = lake.wet.over ? '#d62728' : '#257de0', wet = xsWet(row, OFF) || [], yl = fy(lv), any = false;
      for (var a = 0; a < pts.length; a++) {
        if (!wet[a] || pts[a][1] == null) continue;
        var b = a; while (b + 1 < pts.length && wet[b + 1] && pts[b + 1][1] != null) b++;
        var half = (pts[Math.min(b + 1, pts.length - 1)][0] - pts[b][0]) / 2 || 50, x0 = fx(pts[a][0] - half), x1 = fx(pts[b][0] + half);
        var wp = 'M' + x0.toFixed(1) + ',' + yl.toFixed(1) + 'L' + x1.toFixed(1) + ',' + yl.toFixed(1);
        for (var q = b; q >= a; q--) wp += 'L' + fx(pts[q][0]).toFixed(1) + ',' + fy(Math.min(pts[q][1], lv)).toFixed(1);
        el('path', { d: wp + 'Z', fill: wcol, 'fill-opacity': 0.45 }, plot);
        el('line', { x1: x0, x2: x1, y1: yl, y2: yl, stroke: wcol, 'stroke-width': 1.5 }, plot);
        any = true; a = b;
      }
      // the water level, also where the lake doesn't reach this cross-section
      if (!any) el('line', { x1: m.l, x2: w - m.r, y1: yl, y2: yl, stroke: wcol, 'stroke-width': 1, 'stroke-dasharray': '4 3' }, plot);
      el('text', { x: w - m.r - 2, y: yl - 3, 'text-anchor': 'end', style: 'fill:' + wcol + ';font-size:10px' }, plot).textContent =
        (lake.wet.over ? 'overflow ' : any ? 'lake ' : k === D.spill.i[lake.k] ? 'water level behind the plug ' : 'water level (not here) ') +
        (lv - bedK >= 0 ? '+' : '') + fmt1(lv - bedK);
    }
    el('path', { d: d, fill: 'none', stroke: V('--t2'), 'stroke-width': 1.2 }, plot);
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
  // ---- Review / Explore mode (remembered in this browser; a link's mode= wins)
  // ---- Sea level view: raise the sea and see what goes under. The map shades everything
  // lower than the level ("bathtub": inland basins below it too), from global elevation
  // tiles coloured in the browser (WebGL), so it follows the slider live; the profile and
  // cross-section show the sea over the river bed and the ground.
  var SEA_FILL = '#3b8fd9', SEA_LINE = '#1a5fa8';
  var sea = { level: 0, top: 500, layer: null, raf: 0 };
  function seaOn() { return exView() === 'sea'; }
  var SEA_ELEV = ['-', ['+', ['*', 255 * 256, ['band', 1]], ['+', ['*', 255, ['band', 2]], ['*', 255 / 256, ['band', 3]]]], 32768];  // Terrarium
  function seaLayer() {
    if (sea.layer || typeof map === 'undefined' || !ol.layer.WebGLTile) return sea.layer;
    sea.layer = new ol.layer.WebGLTile({
      source: new ol.source.XYZ({
        url: 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png', crossOrigin: 'anonymous', maxZoom: 15, interpolate: false,
        attributions: 'Sea level: elevation from <a href="https://registry.opendata.aws/terrain-tiles/" target="_blank">AWS Terrain Tiles</a> (Mapzen; SRTM and others)' }),
      zIndex: 99960, visible: false,
      style: { variables: { level: sea.level }, color: ['case', ['<=', SEA_ELEV, ['var', 'level']], [26, 102, 196, 0.5], [0, 0, 0, 0]] } });
    map.addLayer(sea.layer);
    return sea.layer;
  }
  // The slider's top: a little above the highest ground around this river (the profile,
  // its cross-sections, and the terrain grid once loaded: the large-lake grid if there is one).
  function seaTop(maxZ) {
    var m = maxZ || -Infinity;
    D.bed.forEach(function (b) { if (b != null && b > m) m = b; });
    D.xsec.rows.forEach(function (r) { r.l.concat(r.r).forEach(function (v) { if (v != null && v > m) m = v; }); });
    m = Math.max(0, m) * 1.05 + 20;
    var u = m > 2000 ? 100 : m > 500 ? 50 : 10;
    return Math.ceil(m / u) * u;
  }
  function seaRiver() {
    if (!D) return;
    sea.top = Math.max(seaTop(), sea.top0 || 0);
    seaApply(true);
    var g = (D.spill.big && D.spill.big.grid) || D.spill.grid, id = D.id;
    loadGrid(g).then(function (G) {
      if (!D || D.id !== id) return;
      if (G._max == null) { var mx = -Infinity; for (var q = 0; q < G.z.length; q++) if (G.z[q] > mx) mx = G.z[q]; G._max = mx; }
      sea.top = seaTop(G._max); seaApply(true);
    }).catch(function () {});
  }
  function seaView() {
    var on = seaOn(), L = on ? seaLayer() : sea.layer;
    if (L) L.setVisible(on);
    if (on) seaRiver();
  }
  function seaFmt(m) { return fmt(Math.round(m * 10) / 10); }
  // Show the level (slider, readout, map) and redraw the charts, once per frame.
  function seaApply(now) {
    var sl = document.getElementById('wgp-sea');
    sl.max = Math.max(sea.top, Math.ceil(sea.level));
    sl.value = sea.level;
    var v = document.getElementById('wgp-sea-v');
    v.textContent = '+' + seaFmt(sea.level) + ' above today';
    v.setAttribute('data-tip', 'Sea level ' + seaFmt(sea.level) + ' above today\'s (asl). On the map, blue is everything lower than that, ' +
      'including low ground inland the sea might not reach. The slider goes to ' + seaFmt(+sl.max) + ', above the highest ground around this river.');
    if (sea.layer) sea.layer.updateStyleVariables({ level: sea.level });
    if (!D || !seaOn()) return;
    cancelAnimationFrame(sea.raf);
    var draw = function () { drawProfile(); drawXs(xsCur != null ? xsCur : xsRest()); };
    if (now) draw(); else sea.raf = requestAnimationFrame(draw);
  }
  // From today's sea level up; + can go past the slider's top (the slider then grows with it).
  function setSea(v) { sea.level = Math.max(0, Math.min(9000, Math.round(v * 10) / 10)); seaApply(); }
  (function () {
    var sl = document.getElementById('wgp-sea');
    sl.addEventListener('input', function () { setSea(+sl.value); });
    // − / +: 10 m (Shift: 1 m), or 10 / 1 ft in feet; held down, they repeat
    [['wgp-sea-dn', -1], ['wgp-sea-up', 1]].forEach(function (b) {
      var btn = document.getElementById(b[0]), hold = 0, rep = 0;
      var step = function (ev) { setSea(sea.level + b[1] * (ev.shiftKey ? 1 : 10) * (ft ? 0.3048 : 1)); };
      var stop = function () { clearTimeout(hold); clearInterval(rep); };
      btn.addEventListener('pointerdown', function (ev) {
        step(ev); stop();
        hold = setTimeout(function () { rep = setInterval(function () { step(ev); }, 90); }, 400);
      });
      ['pointerup', 'pointerleave', 'pointercancel'].forEach(function (e) { btn.addEventListener(e, stop); });
      btn.addEventListener('click', function (ev) { if (ev.detail === 0) step(ev); });   // the keyboard (Enter / Space)
    });
    var q = +new URLSearchParams(location.search).get('sea');
    if (q > 0) { sea.level = q; sea.top0 = q; }
  })();
  function isExplore() { return root.classList.contains('explore'); }
  var VIEWS = ['simple', 'standard', 'full', 'lakes', 'sea'], exploreView = 'lakes';
  function exView() { return isExplore() ? exploreView : null; }
  function setView(v) {
    if (VIEWS.indexOf(v) < 0) v = 'standard';
    exploreView = v;
    VIEWS.forEach(function (x) { root.classList.toggle('v-' + x, x === v); });
    document.getElementById('wgp-view').value = isExplore() ? v : 'review';
    try { localStorage.setItem('wgp-view', v); } catch (e) {}
    // Lake tour: each lake close up as you step through the candidates
    if (v === 'lakes' && isExplore() && typeof closeUp === 'function' && typeof map !== 'undefined' && mapMode !== 'close' && D) closeUp(true);
    // Sea level: no plug or lake (leaving it, the river opens at its prediction again)
    if (seaOn() && lake.k != null) { clearLake(); lake.autoFor = null; }
    seaView();
    if (D) drawAll();
    if (typeof fitSide === 'function') setTimeout(fitSide, 0);
  }
  function setMode(v) {
    var ex = v === 'explore';
    root.classList.toggle('explore', ex);
    try { localStorage.setItem('wgp-mode', ex ? 'explore' : 'review'); } catch (e) {}
    if (typeof fitSide === 'function') setTimeout(fitSide, 0);
  }
  // One menu: Review, or one of the explore views.
  function choose(v) {
    var rev = v === 'review';
    setMode(rev ? 'review' : 'explore');
    setView(rev ? exploreView : v);
    if (typeof rl !== 'undefined' && rl.classList.contains('open')) renderList();   // the list's review marks
  }
  document.getElementById('wgp-view').addEventListener('change', function (e) { choose(e.target.value); e.target.blur(); });
  document.getElementById('wgp-tour-prev').addEventListener('click', function () { if (shown()) showCand(cand.i - 1); });
  document.getElementById('wgp-tour-next').addEventListener('click', function () { if (shown()) showCand(cand.i < 0 ? 0 : cand.i + 1); });
  // A link's view wins (view=review, view=lakes…; older links: mode=review / mode=explore),
  // then this browser's last choice; the default is the Lake tour.
  (function () {
    var u = new URLSearchParams(location.search), qv = u.get('view'), qm = u.get('mode'), saved = null, sv = null;
    try { saved = localStorage.getItem('wgp-mode'); sv = localStorage.getItem('wgp-view'); } catch (e) {}
    if (VIEWS.indexOf(sv) >= 0) exploreView = sv;
    if (qv === 'review' || (!qv && qm === 'review')) choose('review');
    else if (VIEWS.indexOf(qv) >= 0) choose(qv);
    else if (qm === 'explore') choose(exploreView);
    else choose(saved === 'review' ? 'review' : exploreView);
  })();
  seg('wgp-units', function (v) { ft = v === 'ft'; if (scaleBar) scaleBar.setUnits(ft ? 'imperial' : 'metric'); });
  // ---- tray layout: drag the top edge to resize (remembered); lake opacity
  (function () {
    var KEY = 'wgp-layout', st = {};
    try { st = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) {}
    var save = function () { try { localStorage.setItem(KEY, JSON.stringify(st)); } catch (e) {} };
    if (st.h) root.style.height = st.h + 'px';
    var drag = null;
    document.getElementById('wgp-resize').addEventListener('mousedown', function (e) {
      drag = { y: e.clientY, h: root.getBoundingClientRect().height }; e.preventDefault();
    });
    window.addEventListener('mousemove', function (e) {
      if (!drag) return;
      var h = Math.max(260, Math.min(window.innerHeight * 0.85, drag.h + (drag.y - e.clientY)));
      root.style.height = h + 'px';
    });
    window.addEventListener('mouseup', function () {
      if (!drag) return;
      drag = null;
      var h = Math.round(root.getBoundingClientRect().height);
      st.h = h;
      save();
    });
    var op = document.getElementById('wgp-lake-op');
    op.value = st.opacity || 1;
    op.addEventListener('input', function () { st.opacity = +op.value; save(); if (lake.layer) lake.layer.setOpacity(st.opacity); });
    window.wgpLakeOpacity = function () { return st.opacity || 1; };
  })();
  // ---- hover tips: one JavaScript tooltip instead of the browser's. Any element in the
  // tray, the river list or the map badges with a title (or data-tip) gets it; the title
  // is moved to data-tip on first hover so the browser's own tooltip never shows.
  (function () {
    var tt = document.createElement('div'); tt.id = 'wgp-tt'; document.body.appendChild(tt);
    var cur = null, timer = 0, lastXY = [0, 0];
    var scope = function (el) { return el && el.closest && el.closest('#wgp, #wgp-rl, #wgp-rl-open, #wgp-explain, .popup-actions'); };
    var place = function () {
      var x = lastXY[0] + 14, y = lastXY[1] + 18, w = tt.offsetWidth, h = tt.offsetHeight;
      if (x + w > window.innerWidth - 8) x = Math.max(8, lastXY[0] - w - 10);
      if (y + h > window.innerHeight - 8) y = Math.max(8, lastXY[1] - h - 12);
      tt.style.left = x + 'px'; tt.style.top = y + 'px';
    };
    var hide = function () { clearTimeout(timer); cur = null; tt.style.display = 'none'; };
    document.addEventListener('mouseover', function (e) {
      var el = e.target && e.target.closest ? e.target.closest('[title], [data-tip]') : null;
      if (!el || !scope(el) || el.closest('.wgp-help')) { if (cur && !(el && el === cur)) hide(); return; }
      if (el.hasAttribute('title')) { el.setAttribute('data-tip', el.getAttribute('title')); el.removeAttribute('title'); }
      if (el === cur) return;
      hide(); cur = el; lastXY = [e.clientX, e.clientY];
      timer = setTimeout(function () {
        if (cur !== el || !el.getAttribute('data-tip')) return;
        tt.textContent = el.getAttribute('data-tip'); tt.style.display = 'block'; place();
      }, 350);
    });
    document.addEventListener('mousemove', function (e) { if (cur) { lastXY = [e.clientX, e.clientY]; if (tt.style.display === 'block') place(); } });
    document.addEventListener('mouseout', function (e) { if (cur && (!e.relatedTarget || !cur.contains(e.relatedTarget))) hide(); });
    document.addEventListener('mousedown', hide, true);
    document.addEventListener('keydown', hide, true);
  })();
  var scaleBar = null;
  (function () {
    var b = document.createElement('button'); b.id = 'wgp-lock'; b.style.display = 'none';
    b.title = 'The map keeps this zoom for this river and only pans to each plug. Click (or press L) to release.';
    b.textContent = '🔒 zoom locked · L to release';
    b.addEventListener('click', function () { setLock(null); });
    root.appendChild(b);
    // Your own zooms (wheel, pinch, double-click, the +/- buttons) lock the zoom; the
    // tray's own fits don't.
    var mark = function () { lastUserZoom = Date.now(); };
    var tries = 0, t = setInterval(function () {
      if (typeof map === 'undefined' || !map.getViewport) { if (++tries > 100) clearInterval(t); return; }
      clearInterval(t);
      var vp = map.getViewport();
      vp.addEventListener('wheel', mark, { passive: true });
      vp.addEventListener('dblclick', mark);
      vp.addEventListener('touchstart', function (e) { if (e.touches.length > 1) mark(); }, { passive: true });
      vp.addEventListener('click', function (e) { if (e.target.closest('.ol-zoom')) mark(); });
      map.on('moveend', function () {
        if (D && root.classList.contains('open') && Date.now() - lastUserZoom < 1500) {
          lastUserZoom = 0;
          if (mapMode === 'close') {   // your own zoom wins over the close-up
            mapMode = 'shared';
            document.getElementById('wgp-closeup').classList.remove('on');
          }
          setLock(map.getView().getResolution());
        }
      });
    }, 200);
  })();
  (function () {
    var el2 = document.createElement('div'); el2.id = 'wgp-scale'; root.appendChild(el2);
    var tries = 0, t = setInterval(function () {   // the page creates the map after this script
      if (typeof map === 'undefined' || !map.addControl) { if (++tries > 100) clearInterval(t); return; }
      clearInterval(t);
      scaleBar = new ol.control.ScaleLine({ target: el2, units: 'metric', minWidth: 90 });
      map.addControl(scaleBar);
    }, 200);
  })();
  (function () {
    var q = function (id) { return document.getElementById(id); };
    q('wgp-plug').addEventListener('input', function (e) {
      opt.r = +e.target.value;
      plugLabel();
      if (D) { drawProfile(); if (lake.k != null) setPlug(lake.k, null); }
    });
    var bRedraw = function () { if (D) { drawProfile(); legend(); } settingsBadge(); };
    q('wgp-set-btn').addEventListener('click', function () {
      var box = q('wgp-settings'), on = box.style.display === 'none';
      box.style.display = on ? '' : 'none'; q('wgp-set-btn').classList.toggle('on', on);
    });
    q('wgp-set-reset').addEventListener('click', function () {
      var set = function (id, v) { var e = q(id); e.value = v; e.dispatchEvent(new Event(e.tagName === 'SELECT' ? 'change' : 'input')); };
      set('wgp-b-smin', DEF.bSmin); set('wgp-b-ratio', DEF.bRatio); set('wgp-b-amin', DEF.bAmin);
      set('wgp-th-sd', DEF.th); set('wgp-minrun', DEF.minRun); set('wgp-tol', DEF.tolKm);
      q('wgp-rule').querySelector('[data-v="' + DEF.rule + '"]').click();
      q('wgp-detect').querySelector('[data-v="' + DEF.detect + '"]').click();
      settingsBadge();
    });
    q('wgp-detect').addEventListener('click', function (ev) {
      var b = ev.target.closest('button'); if (!b) return;
      document.querySelectorAll('#wgp-detect button').forEach(function (x) { x.classList.toggle('on', x === b); });
      opt.detect = b.dataset.v;
      q('wgp-basin-ctl').style.display = opt.detect === 'basin' ? 'contents' : 'none';
      q('wgp-spill-ctl').style.display = opt.detect === 'basin' ? 'none' : 'contents';
      bRedraw();
    });
    q('wgp-b-smin').addEventListener('input', function (e) { opt.bSmin = +e.target.value; q('wgp-b-smin-v').textContent = opt.bSmin + ' m'; bRedraw(); });
    q('wgp-b-ratio').addEventListener('input', function (e) { opt.bRatio = +e.target.value; q('wgp-b-ratio-v').textContent = opt.bRatio.toFixed(2) + ' km²/m'; bRedraw(); });
    q('wgp-b-amin').addEventListener('input', function (e) { opt.bAmin = +e.target.value; q('wgp-b-amin-v').textContent = opt.bAmin + ' km²'; bRedraw(); });
    q('wgp-th-sd').addEventListener('input', function (e) { opt.th = +e.target.value; q('wgp-th-sd-v').textContent = opt.th + ' m'; if (D) drawProfile(); settingsBadge(); });
    q('wgp-minrun').addEventListener('change', function (e) { opt.minRun = +e.target.value; if (D) drawProfile(); settingsBadge(); });
    q('wgp-tol').addEventListener('change', function (e) { opt.tolKm = +e.target.value; if (D) drawProfile(); settingsBadge(); });
    q('wgp-rule').addEventListener('click', function (ev) {
      var b = ev.target.closest('button'); if (!b) return;
      document.querySelectorAll('#wgp-rule button').forEach(function (x) { x.classList.toggle('on', x === b); });
      opt.rule = b.dataset.v; if (D) drawProfile(); settingsBadge();
    });
    q('wgp-level').addEventListener('input', function (e) {
      var v = +e.target.value;
      if (lake.spillAbove != null) {   // stick at the fullest lake that stays behind the plug
        var full = lake.held != null ? lake.held : Math.max(0, lake.spillAbove - 2);
        if (Math.abs(v - full) <= 3) { v = full; e.target.value = full; }
      }
      lake.level = v; renderLake();
    });
    q('wgp-lake-spill').addEventListener('click', function () { if (lake.k != null) setPlug(lake.k, null); });
    q('wgp-level').addEventListener('dblclick', function () { if (lake.k != null) setPlug(lake.k, null); });
    q('wgp-outlets').addEventListener('click', function (ev) {
      if (!shown()) return;
      var b = ev.target.closest('button');
      if (!b) {   // a click on a row (not its buttons) selects that candidate
        var tr = ev.target.closest('tr[data-rank]');
        if (tr && !ev.target.closest('.wgp-help')) showCand(+tr.dataset.rank);
        return;
      }
      var act = b.dataset.act, k = b.dataset.k != null ? +b.dataset.k : null;
      if (act === 'lake') setPlug(k, null);
      else if (act === 'pick') { var cc = cand.list.find(function (c) { return c.kind === 'outlet' && c.rank === +b.dataset.rank; }); if (cc) togglePick(candPick(cc)); }

    });
    q('wgp-closeup').addEventListener('click', function () { closeUp(mapMode !== 'close'); });
    q('wgp-lake-hide').addEventListener('click', function () {
      clearLake();
      if (D) { drawProfile(); var i = xsRest(); mapHover(i, drawXs(i)); }
    });
  })();
  document.getElementById('wgp-close').onclick = close;
  function zoomOut() { if (!D) return; view = [D.s_km[0], D.s_km[D.s_km.length - 1]]; drawProfile(); fitMap(); }
  document.querySelectorAll('.wgp-zoomout').forEach(function (b) { b.onclick = zoomOut; });
  // Redraw whenever the drawer's size settles or changes (first open, window resize).
  var rafId = 0;
  new ResizeObserver(function () {
    cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(function () { if (D) drawAll(); });
  }).observe(document.getElementById('wgp-prof'));
  // The profile is the main chart: when the tray is too short for it (at least 120 px),
  // the two strips under it go first, then the legend.
  (function () {
    var main = root.querySelector('.main'), prof = document.getElementById('wgp-prof'), STRIPS = 36;
    new ResizeObserver(function () {
      if (!root.classList.contains('open')) return;
      // how tall everything would be with the profile at its 120 px minimum and the
      // strips and legend shown; hide the strips, then the legend, until it fits
      var tight = root.classList.contains('tight'), tighter = root.classList.contains('tighter'), LEGEND = 22;
      var need = main.scrollHeight - Math.max(0, prof.getBoundingClientRect().height - 120) +
        (tight ? STRIPS : 0) + (tighter ? LEGEND : 0), room = main.clientHeight + 2;
      var level = need <= room ? 0 : need - STRIPS <= room ? 1 : 2;
      root.classList.toggle('tight', level >= 1);
      root.classList.toggle('tighter', level >= 2);
    }).observe(main);
  })();
  document.addEventListener('keydown', function (e) {   // Esc closes the tray, but not from a text box
    if (e.key === 'Escape' && D && !(e.target && /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName))) close();
  });

  // ------------------------------------------------------------ deep links
  // ?td=<TD_INDEX_NO> centres the map on that TD's pour point, opens its popup,
  // and opens its profile when there is one. Works for every TD, profile or not.
  // The plug and the UI state a link can carry (see shareLink).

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

  // A shared link's state for the open river:
  //   &km=<plug station>&plug=<radius m>&lvl=<water level above the bed, m>
  //   &x=<from>,<to>   the profile zoomed to that stretch (km)
  //   &map=close       the lake's close-up;  &map=<lon>,<lat>,<zoom>  a locked map view
  // The rest of the UI a link carries, applied once when the page loads:
  //   &list=1 the river list open (&area=c:<continent>|b:<basin>|r:<drawn region>, &status=, &sort=)
  //   &h=<tray height px>   &u=ft   feet
  function applyLinkUi() {   // called once the river list exists
    var q = new URLSearchParams(location.search);
    var h = +q.get('h');
    if (h) root.style.height = Math.max(260, Math.min(window.innerHeight * 0.85, h)) + 'px';
    if (q.get('u') === 'ft') { var b = document.querySelector('#wgp-units button[data-v=ft]'); if (b) b.click(); }
    if (q.get('list') === '1') {
      // the sender's filters for this visit (saved only if you change them). A drawn region
      // only exists in the browser that drew it; elsewhere it falls back to all rivers.
      RL.st.region = /^(c|b|r):/.test(q.get('area') || '') ? q.get('area') : '';
      if (/^r:/.test(RL.st.region) && q.get('rg')) RL.st.region = importRegion(RL.st.region.slice(2), q.get('rg'));
      RL.st.status = q.get('status') || '';
      RL.st.sort = q.get('sort') || 'name';
      var st = document.getElementById('wgp-rl-status'), so = document.getElementById('wgp-rl-sort');
      if (st) st.value = RL.st.status; if (so) so.value = RL.st.sort;
      var t = setInterval(function () {   // once the map is there (the list shifts it over)
        if (typeof map === 'undefined' || !map.getView) return;
        clearInterval(t); showList(true);
      }, 100);
    }
  }
  // The open river's link: the current plug and water level when there is one, and the UI
  // state (river list, tray height, units, profile zoom, map close-up or locked view).
  function shareLink() {
    var st = {};
    if (D && lake.k != null) { st.km = D.s_km[D.spill.i[lake.k]].toFixed(1); st.plug = +spillKey(); st.lvl = Math.round(lake.level); }
    if (view && (view[0] > D.s_km[0] + 0.05 || view[1] < D.s_km[D.s_km.length - 1] - 0.05)) st.x = view[0].toFixed(1) + ',' + view[1].toFixed(1);
    var v = map.getView();
    if (mapMode === 'close') st.map = 'close';
    else if (zoomLock) {
      var c = ol.proj.toLonLat(v.getCenter());
      st.map = c[0].toFixed(5) + ',' + c[1].toFixed(5) + ',' + v.getZoom().toFixed(2);
    }
    if (rl.classList.contains('open')) {
      st.list = 1;
      if (RL.st.region) st.area = RL.st.region;
      var rg = regionParam(RL.st.region); if (rg) st.rg = rg;
      if (RL.st.status) st.status = RL.st.status;
      if (RL.st.sort && RL.st.sort !== 'name') st.sort = RL.st.sort;
    }
    st.h = Math.round(root.getBoundingClientRect().height);
    if (ft) st.u = 'ft';
    st.view = isExplore() ? exploreView : 'review';   // always: the default (Lake tour) is not everyone's
    if (seaOn()) { st.sea = Math.round(sea.level * 10) / 10; delete st.km; delete st.plug; delete st.lvl; }
    return tdLink(D.id, st);
  }
  // The river's share page when it has one (same parameters, minus td), else the map link.
  document.getElementById('wgp-share').addEventListener('click', function () {
    if (!D) return;
    var btn = this, link = shareLink(), url = shareUrl(D.id, link);
    if (link !== location.href) history.replaceState(history.state, '', link);   // the address bar keeps the map link
    var done = function () { btn.textContent = '✓ Link copied'; setTimeout(function () { btn.textContent = '🔗 Copy link'; }, 1800); };
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(url).then(done, function () { showShareInput(btn, url); });
    } else showShareInput(btn, url);
  });
  function showShareInput(btn, url) {  // no clipboard access: show the link, selected, to copy by hand
    var inp = document.getElementById('wgp-share-url');
    if (!inp) { inp = document.createElement('input'); inp.id = 'wgp-share-url'; inp.readOnly = true; inp.style.cssText = 'width:320px;font-size:11px'; btn.insertAdjacentElement('afterend', inp); }
    inp.value = url; inp.select();
  }

  var tdParam = new URLSearchParams(location.search).get('td');
  if (tdParam) {
    // Profile first, then the info box once the layers are in: a shared link shows both.
    manifestReady.then(function () {
      var st = linkState();
      if (manifest[tdParam]) open(tdParam, st);
      // A river with a profile opens in the tray with the map on its lakes; the info box
      // (and the pan that keeps it above the tray) would pull the map away. Click the
      // pour point for it.
      if (manifest[tdParam]) return;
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

  // ------------------------------------------------------------ river list
  // Every river with a profile (rivers.json, loaded when the list is first opened),
  // with search, filters and sorting. ◀ ▶ in the drawer (and the [ ] keys) step
  // through the list as currently filtered and sorted.
  var CONT = { AF: 'Africa', AS: 'Asia', EU: 'Europe', NA: 'North America', SA: 'South America', OC: 'Oceania', AN: 'Antarctica', AU: 'Australia', 'AU-WPAC': 'Australia & W. Pacific' };
  var RL = { rows: null, loading: null, shown: [], st: { q: '', region: '', status: '', sort: 'name' } };
  try { var saved = JSON.parse(localStorage.getItem('wgp-list') || 'null'); if (saved) { delete saved.lakes; RL.st = Object.assign(RL.st, saved, { q: '' }); } } catch (e) {}
  var rl = document.createElement('div'); rl.id = 'wgp-rl';
  rl.innerHTML = '<div class="hd"><b>Rivers</b><span class="k" id="wgp-rl-n"></span><span class="sp"></span><button id="wgp-rl-x" title="Close the list">✖</button></div>' +
    '<div class="ctl"><input id="wgp-rl-q" type="search" autocomplete="off" data-1p-ignore data-lpignore="true" data-form-type="other" placeholder="Search river, basin (e.g. Mangoky) or TD id…">' +
    '<select id="wgp-rl-region" title="Area: which rivers you are working on"></select>' +
    '<button id="wgp-rl-regshare" class="mini" title="Copy a link to this region (its name and shape), to share it" style="display:none">🔗</button>' +
    '<button id="wgp-rl-regdel" class="mini" title="Delete this saved region" style="display:none">✕</button>' +
    '<select id="wgp-rl-status" title="Your review"><option value="">All</option><option value="todo">Not reviewed</option><option value="done">Reviewed</option><option value="confirmed">Confirmed</option><option value="corrected">Corrected</option></select>' +
    '<select id="wgp-rl-sort" title="Sort"><option value="name">Sort: name</option><option value="region">Sort: region</option>' +
    '<option value="recent">Sort: recently reviewed</option><option value="km">Sort: length</option><option value="ns">Sort: north → south</option><option value="we">Sort: west → east</option>' +
    '<optgroup label="Biggest lake first" id="wgp-rl-lakesorts"><option value="la">Sort: lake area</option><option value="ld">Sort: lake depth</option><option value="lv">Sort: lake volume</option></optgroup></select>' +
    '</div>' +
    '<div class="ctl" id="wgp-rl-drawhint" style="display:none"><span style="flex:1 1 auto">✏ Click on the map to outline the region; <b>double-click</b> to finish.</span><button id="wgp-rl-drawcancel" class="mini">Cancel (Esc)</button></div>' +
    '<div class="ctl" id="wgp-rl-saverow" style="display:none"><span class="k" style="flex:1 1 100%">Name the region you drew:</span>' +
    '<input id="wgp-rl-regname" type="text" autocomplete="off" data-1p-ignore data-lpignore="true" data-form-type="other" placeholder="Region name, e.g. Western Madagascar" style="flex:1 1 auto">' +
    '<button id="wgp-rl-regsave" class="mini">Save</button><button id="wgp-rl-regcancel" class="mini">Cancel</button></div>' +
    '<div class="rows" id="wgp-rl-rows"></div><div class="foot">Click a river to open it. ◀ ▶ in the profile (or the [ ] keys) step through this list.</div>';
  var rlBtn = document.createElement('button'); rlBtn.id = 'wgp-rl-open'; rlBtn.textContent = '☰ Rivers';
  rlBtn.title = 'List the rivers with elevation profiles';
  var host = document.getElementById('map') || document.body;
  document.body.appendChild(rl); host.appendChild(rlBtn);   // the list is a docked column beside the map
  manifestReady.then(function () {
    var n = Object.keys(manifest || {}).length;
    if (!n) rlBtn.style.display = 'none'; else rlBtn.textContent = '☰ Rivers (' + n + ')';
  });

  function loadRivers() {
    if (RL.rows) return Promise.resolve(RL.rows);
    if (RL.loading) return RL.loading;
    RL.loading = manifestReady.then(function () {
      return fetch(BASE + 'rivers.json', { cache: 'no-cache' }).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
        .then(function (j) { return j.rivers; })
        .catch(function () {  // older output without rivers.json: ids only
          return Object.keys(manifest).map(function (id) { return { id: id, osm_name: manifest[id].osm_name }; });
        });
    }).then(function (rows) {
      rows = rows.filter(function (r) { return manifest[r.id]; });
      return fetch(BASE + 'lakes.json', { cache: 'no-cache' }).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
        .then(function (j) { var L = j.lakes || {}; rows.forEach(function (r) { r.lakes = L[r.id] || null; }); })
        .catch(function () { var g = document.getElementById('wgp-rl-lakesorts'); if (g) g.remove(); if (LAKE_SORT[RL.st.sort]) RL.st.sort = 'name'; })
        .then(function () { return rows; });
    }).then(function (rows) {
      rows.forEach(function (r) {
        r.title = riverName(r.name, r.osm_name, r.main);
        r.region = [CONT[r.cont] || r.cont, r.basin ? r.basin + ' basin' : null].filter(Boolean).join(' · ');
        r.hay = searchText(r.title + ' ' + r.region + ' ' + r.id + ' ' + (r.main || ''));
      });
      RL.rows = rows;
      renderAreaOptions();
      return rows;
    });
    return RL.loading;
  }
  // filters: false = search only (to count what the region/pick filters hide)
  function listed(filters) {
    var st = filters === false ? { q: RL.st.q, region: '', status: '', sort: RL.st.sort } : (filters || RL.st), picks = getPicks(), q = searchText(st.q.trim());
    var area = areaOf(st.region);
    var out = (RL.rows || []).filter(function (r) {
      if (q && r.hay.indexOf(q) < 0) return false;
      if (area && !area.test(r)) return false;
      var rv = reviewOf(picks[r.id]);
      if (st.status === 'todo' && rv !== 'todo') return false;
      if (st.status === 'done' && rv === 'todo') return false;
      if ((st.status === 'confirmed' || st.status === 'corrected') && rv !== st.status) return false;
      if (LAKE_SORT[st.sort]) { r._lk = bestLake(r, st.sort); if (!r._lk) return false; }
      return true;
    });
    // Latest pick time per river ('' = not reviewed: those go last, by name).
    var at = getReviewedAt();
    var lastPick = function (r) { return reviewOf(picks[r.id]) === 'todo' ? '' : reviewTime(r.id, picks, at); };
    var sorts = {
      name: function (a, b) { return a.title.localeCompare(b.title) || a.id.localeCompare(b.id); },
      recent: function (a, b) { var x = lastPick(a), y = lastPick(b); return x === y ? a.title.localeCompare(b.title) : x < y ? 1 : -1; },
      region: function (a, b) { return a.region.localeCompare(b.region) || a.title.localeCompare(b.title); },
      km: function (a, b) { return (b.km || 0) - (a.km || 0); },
      ns: function (a, b) { return (b.lat || 0) - (a.lat || 0); },
      we: function (a, b) { return (a.lon || 0) - (b.lon || 0); },
      la: function (a, b) { return b._lk.a - a._lk.a; },
      ld: function (a, b) { return b._lk.d - a._lk.d; },
      lv: function (a, b) { return b._lk.v - a._lk.v; },
    };
    return out.sort(sorts[st.sort] || sorts.name);
  }
  // ---- lakes (lakes.json, from wgprofile.lakes): each river's top candidates ("c") and
  // published pour point ("p") with spill depth d (m), lake area a (km²), volume v (km³)
  // and quality flags. Sorting by lake ranks rivers by their biggest such lake, flagged
  // or not: the numbers carry ≥ (a minimum) or ~ (rough) where the flags say so.
  // Lake flags: what each says about the numbers (not about the pour point).

  // Per number: flags that make it only a minimum (≥), or rough (~).
  // ---- Area: which rivers you are working on. RL.st.region holds '' (all rivers),
  // 'c:<continent>', 'b:<basin>' (search covers basins now)
  // or 'r:<saved region>'; saved regions are shapes drawn on the map (lon/lat polygon
  // plus its bounding box), kept in this browser and in exported picks.
  // A region's shape in a link (rg=): its corners in thousandths of a degree (~100 m),
  // lon,lat of the first, then each next one as the change from the one before.
  function regionParam(area) {
    if (!/^r:/.test(area || '')) return null;
    var g = getRegions().filter(function (x) { return x.name === area.slice(2); })[0];
    return g && g.poly ? encodePoly(g.poly) : null;
  }
  function addRegion(name, poly) {
    var regs = getRegions().filter(function (g) { return g.name !== name; });
    regs.push({ name: name, poly: poly, bbox: C.polyBox(poly) });
    regs.sort(function (a, b) { return a.name.localeCompare(b.name); });
    putRegions(regs);
  }
  // A region from a link: kept in this browser's regions under its name. If you already
  // have a different shape by that name, the shared one is kept as "<name> (shared)".
  // Returns the area to show ('r:<name>'), or '' when the shape can't be read.
  function importRegion(name, rg) {
    var poly = decodePoly(rg); if (!poly) return '';
    var mine = getRegions(), same = function (n) { return mine.some(function (g) { return g.name === n && g.poly && encodePoly(g.poly) === rg; }); };
    var taken = function (n) { return mine.some(function (g) { return g.name === n; }); };
    var n = name, i = 1;
    while (taken(n) && !same(n)) n = name + ' (shared' + (i++ > 1 ? ' ' + i : '') + ')';
    if (!same(n)) { addRegion(n, poly); setTimeout(function () { toast('Added the region “' + n + '” from the link to your regions.'); }, 1500); }
    return 'r:' + n;
  }
  function getRegions() { try { return JSON.parse(localStorage.getItem('wgp-regions') || '[]'); } catch (e) { return []; } }
  function putRegions(a) { try { localStorage.setItem('wgp-regions', JSON.stringify(a)); } catch (e) {} }
  function areaOf(v) {
    if (!v) return null;
    var key = v.slice(2);
    if (v.indexOf('c:') === 0) return { label: key, test: function (r) { return (CONT[r.cont] || r.cont) === key; } };
    if (v.indexOf('b:') === 0) return { label: key + ' basin', test: function (r) { return r.basin === key; } };
    if (v.indexOf('r:') === 0) {
      var reg = getRegions().filter(function (x) { return x.name === key; })[0];
      return { label: key, region: reg, box: reg && reg.bbox, test: function (r) { return inRegion(r, reg); } };
    }
    return { label: v, test: function (r) { return (CONT[r.cont] || r.cont) === v; } };   // saved before areas existed
  }
  function areaLabel() { var a = areaOf(RL.st.region); return a ? a.label : ''; }
  // ---- drawing a region on the map (OpenLayers Draw, polygon), and its outline
  var regionLayer = null, drawInt = null, drawnPoly = null;
  function regionSrc() {
    if (!regionLayer) {
      regionLayer = new ol.layer.Vector({ source: new ol.source.Vector(), zIndex: 99970,
        style: new ol.style.Style({ stroke: new ol.style.Stroke({ color: '#7b2cbf', width: 2, lineDash: [6, 4] }), fill: new ol.style.Fill({ color: 'rgba(123,44,191,0.05)' }) }) });
      map.addLayer(regionLayer);
      // Clicks go through the region shape to the features under it (the page shows the
      // info box of the first feature at the click).
      var hitAt = map.forEachFeatureAtPixel.bind(map);
      map.forEachFeatureAtPixel = function (px, cb, opts) {
        opts = Object.assign({}, opts || {});
        var lf = opts.layerFilter;
        opts.layerFilter = function (l) { return l !== regionLayer && (!lf || lf(l)); };
        return hitAt(px, cb, opts);
      };
    }
    return regionLayer.getSource();
  }
  function showRegionOutline(g) {
    var src = regionSrc(); src.clear();
    if (g) src.addFeature(new ol.Feature(new ol.geom.Polygon([(g.poly || [[g.bbox[0], g.bbox[1]], [g.bbox[2], g.bbox[1]], [g.bbox[2], g.bbox[3]], [g.bbox[0], g.bbox[3]], [g.bbox[0], g.bbox[1]]])
      .map(function (c) { return ol.proj.fromLonLat(c); })])));
  }
  function startDraw() {
    stopDraw(); regionSrc().clear(); drawnPoly = null;
    document.getElementById('wgp-rl-saverow').style.display = 'none';
    document.getElementById('wgp-rl-drawhint').style.display = '';
    drawInt = new ol.interaction.Draw({ source: regionSrc(), type: 'Polygon' });
    drawInt.on('drawend', function (e) {
      drawnPoly = e.feature.getGeometry().getCoordinates()[0].map(function (c) { return ol.proj.toLonLat(c).map(function (x) { return +x.toFixed(4); }); });
      setTimeout(stopDraw, 0);
      document.getElementById('wgp-rl-saverow').style.display = '';
      document.getElementById('wgp-rl-regname').focus();
    });
    map.addInteraction(drawInt);
  }
  function stopDraw() {
    if (drawInt) { map.removeInteraction(drawInt); drawInt = null; }
    document.getElementById('wgp-rl-drawhint').style.display = 'none';
  }
  function cancelDraw() {
    stopDraw(); drawnPoly = null;
    document.getElementById('wgp-rl-saverow').style.display = 'none';
    var a = areaOf(RL.st.region); showRegionOutline(a && a.region);
  }
  function fitBox(b) {
    var e = ol.proj.transformExtent(b, 'EPSG:4326', 'EPSG:3857');
    map.getView().fit(e, { padding: [90, 70, (root.classList.contains('open') ? root.clientHeight : 0) + 30, 60], duration: 400 });
  }
  // Search ignores case and how an id's parts are separated: "60443230-711-1",
  // "60443230 711 1" and "poss_td_60443230_711_1" all find "Poss TD - 60443230 - 711 - 1".
  function renderAreaOptions() {
    if (!RL.rows) return;
    var picks = getPicks(), rows = RL.rows;
    var count = function (test) {
      var n = 0, d = 0; rows.forEach(function (r) { if (test(r)) { n++; if (reviewOf(picks[r.id]) !== 'todo') d++; } });
      return { n: n, d: d };
    };
    var opt = function (v, label, c) { return '<option value="' + esc(v) + '">' + esc(label) + (c ? ' ' + c.d + '/' + c.n : '') + '</option>'; };
    var conts = {};
    rows.forEach(function (r) { var c = CONT[r.cont] || r.cont; if (c) conts[c] = 1; });
    var cur = RL.st.region;
    var html = opt('', 'All rivers', count(function () { return true; })) +
      '<optgroup label="Your regions">' + getRegions().map(function (g) { return opt('r:' + g.name, g.name, count(function (r) { return inRegion(r, g); })); }).join('') +
      opt('+draw', '✏ Draw a region…') + '</optgroup>' +
      '<optgroup label="Continents">' + Object.keys(conts).sort().map(function (c) { return opt('c:' + c, c, count(function (r) { return (CONT[r.cont] || r.cont) === c; })); }).join('') + '</optgroup>';
    var sel = document.getElementById('wgp-rl-region');
    sel.innerHTML = html;
    if (cur === 'v') cur = RL.st.region = '';                                   // the old "map view" area
    if (cur && !/^(c:|b:|r:)/.test(cur)) cur = RL.st.region = 'c:' + cur;   // saved before areas existed
    sel.value = cur;
    if (sel.value !== cur) { RL.st.region = ''; sel.value = ''; }
    document.getElementById('wgp-rl-regdel').style.display = /^r:/.test(RL.st.region) ? '' : 'none';
    document.getElementById('wgp-rl-regshare').style.display = /^r:/.test(RL.st.region) ? '' : 'none';
  }
  function chooseArea(v) {
    var sel = document.getElementById('wgp-rl-region');
    if (v === '+draw') { sel.value = RL.st.region; startDraw(); return; }
    stopDraw();
    RL.st.region = v;
    var a = areaOf(v); if (a && a.box) fitBox(a.box);
    showRegionOutline(a && a.region);
    saveListState(); renderAreaOptions(); renderList(); syncList(true);
    if (D) renderProgress();
  }
  // Short description of the active region / pick filters ('' when none)
  function filterLabel() {
    var parts = [];
    if (RL.st.region) parts.push(areaLabel());
    if (RL.st.status) parts.push({ todo: 'not reviewed', done: 'reviewed', confirmed: 'confirmed', corrected: 'corrected' }[RL.st.status] || RL.st.status);
    return parts.join(', ');
  }
  function rowHtml(r, i) {
    var picks = isExplore() ? {} : RL.picks, n = (picks[r.id] || []).length, rv = reviewOf(picks[r.id]), lc = LAKE_SORT[RL.st.sort] && r._lk ? lakeCells(r._lk, RL.st.sort) : null;
    return '<div class="row' + (r.id === currentId ? ' cur' : '') + '" data-i="' + i + '" title="TD ' + esc(r.id) + '">' +
      '<span class="nm">' + esc(r.title) + '</span>' + (lc ? lc[0] : '<span class="km">' + (r.km ? Math.round(r.km) + ' km' : '') + '</span>') +
      '<span class="pk" title="' + REVIEW_LABEL[rv] + (n ? ' (' + n + ' pick' + (n > 1 ? 's' : '') + ')' : '') + '"' + (rv === 'corrected' ? ' style="color:#1a56b0"' : '') + '>' +
      (rv === 'confirmed' ? '✓' : rv === 'corrected' ? '✎' + (n > 1 ? n : '') : '') + '</span>' +
      '<span class="rg">' + esc(r.region || r.id) + '</span>' + (lc ? lc[1] : '<span class="dm">' + (r.dem === '3dep' ? 'USGS 10 m' : r.dem ? 'Copernicus 30 m' : '') + '</span>') + '</div>';
  }
  // Only the rows in view (and a screenful either side) are in the page: thousands of
  // rows rebuilt on every keystroke and every river change were what made the list slow.
  // Rows have one height (CSS), so a row's place is its index times that height.
  var RL_PAD = 20;
  function paintRows(force) {
    var box = document.getElementById('wgp-rl-rows'), N = RL.shown.length, H = RL.rowH;
    if (!N) return;
    var a = Math.max(0, Math.floor(box.scrollTop / H) - RL_PAD), b = Math.min(N, a + Math.ceil(box.clientHeight / H) + 2 * RL_PAD);
    if (!force && RL.win && RL.win[0] === a && RL.win[1] === b) return;
    RL.win = [a, b];
    var html = '<div class="sp" style="height:' + a * H + 'px"></div>';
    for (var i = a; i < b; i++) html += rowHtml(RL.shown[i], i);
    html += '<div class="sp" style="height:' + (N - b) * H + 'px"></div>' + RL.tail;
    var st = box.scrollTop;
    box.innerHTML = html;
    box.scrollTop = st;
  }
  function renderList() {
    if (!RL.rows) return;
    RL.shown = listed();
    RL.picks = getPicks();
    document.getElementById('wgp-rl-n').textContent = RL.shown.length === RL.rows.length ? RL.rows.length + '' : RL.shown.length + ' of ' + RL.rows.length;
    var box = document.getElementById('wgp-rl-rows'), lk = !!LAKE_SORT[RL.st.sort];
    box.classList.toggle('lk', lk);
    RL.rowH = lk ? 57 : 41;
    // Rivers the region / pick filters hide (that match the search): offer to show them.
    var hidden = (RL.st.region || RL.st.status) ? listed(false).length - RL.shown.length : 0;
    RL.tail = hidden > 0 ? '<div class="row more" style="cursor:pointer;color:#257de0;font-weight:600" data-act="showall">' + hidden + ' more ' +
      (RL.st.q.trim() ? 'match' + (hidden === 1 ? 'es' : '') + ' ' : '') + 'outside ' + esc(filterLabel()) + ' — show all</div>' : '';
    if (!RL.shown.length) {
      RL.win = null;
      box.innerHTML = '<div class="row" style="cursor:default;color:#777">No rivers match.</div>' + RL.tail;
      fitListHeight(); return;
    }
    // the open river in view (as scrollIntoView 'nearest' did)
    var ci = RL.shown.findIndex(function (r) { return r.id === currentId; });
    if (ci >= 0 && box.clientHeight) {
      var top = ci * RL.rowH, bot = top + RL.rowH;
      if (top < box.scrollTop) box.scrollTop = top;
      else if (bot > box.scrollTop + box.clientHeight) box.scrollTop = bot - box.clientHeight;
    }
    paintRows(true);
    fitListHeight();
  }
  function fitListHeight() {   // the docked column runs to the bottom of the window
    var foot = rl.querySelector('.foot'); if (foot) foot.style.display = window.innerHeight < 600 ? 'none' : '';
  }

  // The river list is a column docked on the left, below the title box; the map (and the
  // tray inside it) moves over to make room, so nothing on the map is ever under the list.
  var RL_W = 360;
  function showList(on) {
    rl.classList.toggle('open', on); rlBtn.style.display = on ? 'none' : '';
    var tb = document.getElementById('title-box');
    rl.style.top = (tb ? Math.round(tb.getBoundingClientRect().bottom + 8) : 0) + 'px';
    var mapEl = document.getElementById('map');
    if (mapEl) {
      if (on) { mapEl.style.position = 'absolute'; mapEl.style.left = RL_W + 'px'; mapEl.style.top = '0'; mapEl.style.width = 'calc(100% - ' + RL_W + 'px)'; }
      else { mapEl.style.position = ''; mapEl.style.left = ''; mapEl.style.top = ''; mapEl.style.width = ''; }
      if (typeof map !== 'undefined' && map.updateSize) {
        var c = map.getView().getCenter();
        map.updateSize();
        // keep the same place in the middle of the (now narrower or wider) map
        if (c) map.getView().setCenter(c);
      }
    }
    if (on) loadRivers().then(renderList);
    placeMapBadges();
  }
  // The scale bar and the zoom-lock badge sit above the tray's left end, or to the
  // right of the river list when it is open (they were hidden under it).
  function placeMapBadges() {   // the list no longer covers the map: always the tray's left end
    ['wgp-scale', 'wgp-lock'].forEach(function (id) { var e = document.getElementById(id); if (e) e.style.left = '56px'; });
  }
  // Keep the ◀ n / N ▶ counter and the highlighted row in step with the open river.
  function syncList(drawn) {   // drawn: the caller has just drawn the list
    var pos = document.getElementById('wgp-pos'), prev = document.getElementById('wgp-prev'), next = document.getElementById('wgp-next');
    loadRivers().then(function () {
      if (!RL.shown.length || RL.shown.length !== listed().length) RL.shown = listed();
      var i = RL.shown.findIndex(function (r) { return r.id === currentId; });
      pos.textContent = (i >= 0 ? (i + 1) + ' / ' + RL.shown.length : RL.shown.length ? '– / ' + RL.shown.length : '') +
        (filterLabel() ? ' · ' + filterLabel() : '');
      pos.title = filterLabel() ? 'The list is filtered to ' + filterLabel() + '. Change it under ☰ List.' : '';
      prev.disabled = !RL.shown.length || i === 0; next.disabled = !RL.shown.length || i === RL.shown.length - 1;
      var rb = document.getElementById('wgp-rv-back'), rf = document.getElementById('wgp-rv-fwd');
      var nb = function (j) { var r = RL.shown[j]; return r ? ': ' + r.title : ''; };
      if (rb) { rb.disabled = prev.disabled; rb.setAttribute('data-tip', 'Previous river in the list' + nb(i < 0 ? RL.shown.length - 1 : i - 1) + ' (key P)'); rb.removeAttribute('title'); }
      if (rf) { rf.disabled = next.disabled; rf.setAttribute('data-tip', 'Next river in the list' + nb(i < 0 ? 0 : i + 1) + ' (key N)'); rf.removeAttribute('title'); }
      if (rl.classList.contains('open') && !drawn) renderList();
    });
  }
  function step(d) {
    loadRivers().then(function () {
      var L = RL.shown.length ? RL.shown : listed(); if (!L.length) return;
      var i = L.findIndex(function (r) { return r.id === currentId; });
      var j = i < 0 ? (d > 0 ? 0 : L.length - 1) : i + d;
      if (j < 0 || j >= L.length) { toast(d > 0 ? 'That was the last river in the list.' : 'This is the first river in the list.'); return; }
      go(L[j].id, lakeState(L[j]));
    });
  }
  // Open a river from the list or ◀ ▶: the drawer replaces the info box, and the
  // address bar follows (so Back returns to the previous river and links can be shared).
  // Sorted by lake: open the river plugged at that lake (its automatic plug size).
  function lakeState(r) { return LAKE_SORT[RL.st.sort] && r && r._lk ? { km: r._lk.km } : null; }
  function go(id, st) {
    hidePopup(); open(id, st); syncBack();
    var url = tdLink(id, st);
    if (url !== location.href) history.pushState({ td: id }, '', url);
  }
  // The review pane's ◀ P / ▶ N are the list's ◀ ▶ too (your earlier reviews: Sort:
  // recently reviewed, with the Reviewed filter).
  function syncBack() { if (typeof syncList === 'function') syncList(); }
  document.getElementById('wgp-rv-back').addEventListener('click', function () { step(-1); });
  document.getElementById('wgp-rv-fwd').addEventListener('click', function () { step(1); });
  window.addEventListener('popstate', function () {
    var id = new URLSearchParams(location.search).get('td');
    if (id && manifest && manifest[id]) { hidePopup(); open(id, linkState()); } else if (!id) close();
  });
  function saveListState() { try { localStorage.setItem('wgp-list', JSON.stringify({ region: RL.st.region, status: RL.st.status, sort: RL.st.sort })); } catch (e) {} }
  rlBtn.addEventListener('click', function () { showList(true); });
  document.getElementById('wgp-rl-x').addEventListener('click', function () { showList(false); });
  document.getElementById('wgp-listbtn').addEventListener('click', function () { showList(!rl.classList.contains('open')); });
  applyLinkUi();
  document.getElementById('wgp-prev').addEventListener('click', function () { step(-1); });
  document.getElementById('wgp-next').addEventListener('click', function () { step(1); });
  document.getElementById('wgp-rl-rows').addEventListener('click', function (ev) {
    if (ev.target.closest('[data-act=showall]')) {
      RL.st.region = ''; RL.st.status = '';
      renderAreaOptions(); document.getElementById('wgp-rl-status').value = '';
      saveListState(); renderList(); syncList(true); return;
    }
    var row = ev.target.closest('.row[data-i]'); if (row) go(RL.shown[+row.dataset.i].id, lakeState(RL.shown[+row.dataset.i]));
  });
  var rlRaf = 0;
  document.getElementById('wgp-rl-rows').addEventListener('scroll', function () {
    if (!rlRaf) rlRaf = requestAnimationFrame(function () { rlRaf = 0; paintRows(false); });
  });
  // Search as you type, once typing pauses (syncList redraws the list when it is open).
  var rlQ = document.getElementById('wgp-rl-q'), rlT = 0;
  rlQ.addEventListener('input', function () {
    clearTimeout(rlT);
    rlT = setTimeout(function () { RL.st.q = rlQ.value; renderList(); syncList(true); }, 150);
  });
  ['status', 'sort'].forEach(function (k) {
    var el = document.getElementById('wgp-rl-' + k);
    el.value = RL.st[k];
    el.addEventListener('change', function () { RL.st[k] = el.value; saveListState(); renderList(); syncList(true); });
  });
  document.getElementById('wgp-rl-region').addEventListener('change', function (e) { chooseArea(e.target.value); });
  document.getElementById('wgp-rl-regcancel').addEventListener('click', cancelDraw);
  document.getElementById('wgp-rl-drawcancel').addEventListener('click', cancelDraw);
  // Esc while drawing cancels the drawing (and doesn't close the tray)
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && (drawInt || document.getElementById('wgp-rl-saverow').style.display !== 'none')) { e.stopImmediatePropagation(); cancelDraw(); }
  }, true);
  // no info pop-ups from clicks made while drawing
  var popTries = 0, popT = setInterval(function () {
    if (typeof map === 'undefined' || !map.on) { if (++popTries > 100) clearInterval(popT); return; }
    clearInterval(popT);
    map.on('singleclick', function () { if (drawInt) setTimeout(hidePopup, 0); });
  }, 200);
  var saveRegion = function () {
    var name = document.getElementById('wgp-rl-regname').value.trim(); if (!name || !drawnPoly) return;
    addRegion(name, drawnPoly); drawnPoly = null;
    document.getElementById('wgp-rl-saverow').style.display = 'none'; document.getElementById('wgp-rl-regname').value = '';
    chooseArea('r:' + name);
  };
  document.getElementById('wgp-rl-regsave').addEventListener('click', saveRegion);
  document.getElementById('wgp-rl-regname').addEventListener('keydown', function (e) { if (e.key === 'Enter') saveRegion(); if (e.key === 'Escape') document.getElementById('wgp-rl-regcancel').click(); });
  document.getElementById('wgp-rl-regshare').addEventListener('click', function () {
    var rg = regionParam(RL.st.region); if (!rg) return;
    var q = new URLSearchParams(); q.set('list', '1'); q.set('area', RL.st.region); q.set('rg', rg);
    var url = location.origin + location.pathname + '?' + q.toString().replace(/\+/g, '%20'), btn = this;
    var done = function () { toast('Copied a link to the region “' + RL.st.region.slice(2) + '”: whoever opens it gets the region in their list.'); };
    var manual = function () {
      var inp = document.getElementById('wgp-rl-regurl');
      if (!inp) { inp = document.createElement('input'); inp.id = 'wgp-rl-regurl'; inp.readOnly = true; inp.style.cssText = 'width:100%;font-size:11px;margin-top:4px'; btn.parentNode.insertAdjacentElement('afterend', inp); }
      inp.value = url; inp.select();
    };
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(url).then(done, manual); else manual();
  });
  document.getElementById('wgp-rl-regdel').addEventListener('click', function () {
    if (!/^r:/.test(RL.st.region)) return;
    var name = RL.st.region.slice(2);
    putRegions(getRegions().filter(function (g) { return g.name !== name; }));
    chooseArea('');
    toast('Deleted the region “' + name + '”.');
  });
  loadRivers().then(function () { renderAreaOptions(); var a = areaOf(RL.st.region); if (a && a.region) showRegionOutline(a.region); });
  document.addEventListener('keydown', function (ev) {
    if (ev.target && /^(INPUT|SELECT|TEXTAREA)$/.test(ev.target.tagName)) return;
    if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
    if (ev.key === '[' || ev.key === ']') { if (!root.classList.contains('open') && !rl.classList.contains('open')) return; ev.preventDefault(); step(ev.key === ']' ? 1 : -1); }
    if (!D || !root.classList.contains('open')) return;
    var k = ev.key, c = cand.list[cand.i];
    // Review keys act once per press, and only on a river that has been on screen a
    // moment: a held key (auto-repeat), or one still down from the address bar or the
    // previous river, must not pick or move on for a river you haven't seen yet.
    if (isExplore() && /^( |Delete|Backspace)$/.test(k)) return;   // no picking in Explore
    if (/^([0-9]|Enter| |Delete|Backspace|n|N|p|P)$/.test(k)) {
      if (ev.repeat || currentId !== D.id || cand.id !== D.id || Date.now() - openedAt < 500) { ev.preventDefault(); return; }
    }
    // Explore has no reviewing: Enter (and Shift+Enter) just go on to the next river in the list.
    if (isExplore() && k === 'Enter') { ev.preventDefault(); step(1); return; }
    if (k === 'ArrowDown' || k === 'ArrowUp') { ev.preventDefault(); showCand(cand.i < 0 ? 0 : cand.i + (k === 'ArrowDown' ? 1 : -1)); }
    else if (/^[0-9]$/.test(k)) {   // 0 = the published pour point, 1-9 = outlet with that rank
      ev.preventDefault();
      if (+k < cand.list.length) showCand(+k); else toast('No candidate #' + k + ' on this river.');
    }
    else if (k === ' ') {           // add only: Delete removes
      ev.preventDefault();
      if (c && !candPicked(c)) togglePick(candPick(c));
      else if (c) toast('Already picked. Delete (or Backspace) removes it.');
    }
    else if (k === 'Delete' || k === 'Backspace') { ev.preventDefault(); if (c && candPicked(c)) togglePick(candPick(c)); }
    else if (k === 'Enter' && ev.shiftKey) { ev.preventDefault(); publishedRight(); }
    else if (k === 'Enter') { ev.preventDefault(); doneRiver(); }
    else if (k === 'n' || k === 'N') { ev.preventDefault(); step(1); }
    else if (k === 'p' || k === 'P') { ev.preventDefault(); step(-1); }
    else if (k === 'z' || k === 'Z') { ev.preventDefault(); closeUp(mapMode !== 'close'); }
    else if (k === 'ArrowRight' || k === 'ArrowLeft') { ev.preventDefault(); stepAlong(k === 'ArrowRight' ? 1 : -1); }
    else if (k === 'l' || k === 'L') {
      ev.preventDefault();
      if (mapMode === 'close') {   // lock the close-up's scale as it is (don't go back first)
        mapMode = 'shared';
        document.getElementById('wgp-closeup').classList.remove('on');
        setLock(map.getView().getResolution());
      } else setLock(zoomLock ? null : map.getView().getResolution());
    }
  });
  window.addEventListener('resize', function () { fitListHeight(); placeMapBadges(); });
  // Picks change the ✓ column (and the "not picked yet" filter).
  var _put = putPicks; putPicks = function (all) { _put(all); if (rl.classList.contains('open')) { renderList(); renderAreaOptions(); } syncList(); };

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
