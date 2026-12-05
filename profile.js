/* River profiles for the public map.
 *
 * A list of the rivers with a TD (rivers.json, from `wgprofile rivers`), and
 * for the river you open, a tray along the bottom of the map: its elevation profile from
 * source to mouth, and a sea level you can raise to see what would go under (on the map
 * and the profile). Data comes from
 * static JSON made by tools/wgprofile. No libraries; needs the page's global `map`
 * (OpenLayers).
 *
 * Hidden (?lab=1): the flood test of each TD and the pour points it discovers, from the lake
 * pass (`wgprofile rivers --lakes`); see "lab" below. The review tools are on the
 * elevation_profile_lakes branch.
 */
(function () {
  'use strict';
  // The pure logic lives in wgp-core.js (loaded first; unit-tested in tests/js).
  var C = window.WGPCore;
  var niceTicks = C.niceTicks, riverName = C.riverName, esc = C.esc, searchText = C.searchText,
    encodePoly = C.encodePoly, decodePoly = C.decodePoly, inRegion = C.inRegion;

  // Where the rivers live, first match wins:
  //   ?rivers=<url>                        explicit override, for testing
  //   tools/wgprofile/out_rivers/          on localhost: the local pipeline output
  //   <meta name="wgp-rivers" content>     a site's own setting (e.g. a test site's bucket)
  //   R2 bucket rivers/v1/                 the published set
  var qp = new URLSearchParams(location.search).get('rivers');
  // this machine, or one on the local network (a phone trying the page served from a laptop):
  // the pipeline's output beside the page
  var LOCAL = /^(localhost|127\.0\.0\.1|\[::1\]|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|[\w-]+\.local)$/.test(location.hostname);
  var META = document.querySelector('meta[name="wgp-rivers"]');
  var R2 = 'https://pub-cd860c4a373e4093b459558baa5eb15f.r2.dev/rivers/v1/';
  var candidates = qp ? [qp] : LOCAL ? ['tools/wgprofile/out_rivers/']
    : (META && META.content ? [META.content] : []).concat([R2]);
  candidates = candidates.map(function (b) { return /\/$/.test(b) ? b : b + '/'; });
  var BASE = candidates[0];

  // manifest.json is a few bytes: the data's version (on every profile's URL, so a changed
  // profile is never served from a cache) and how many rivers there are. The list itself
  // (rivers.json, ~2 MB) loads only when it is wanted.
  var manifest = null;
  function loadManifest(i) {
    if (i >= candidates.length) return Promise.reject(new Error('no manifest found'));
    return fetch(candidates[i] + 'manifest.json', { cache: 'no-cache' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (m) {
        BASE = candidates[i];
        manifest = { version: m.version || '', count: m.count != null ? m.count : Object.keys(m.profiles || {}).length };
      })
      .catch(function () { return loadManifest(i + 1); });
  }
  var manifestReady = loadManifest(0)
    .catch(function (e) { manifest = { version: '', count: 0 }; console.warn('[rivers] no rivers found in ' + candidates.join(', '), e); });

  // ------------------------------------------------------------ styles + DOM
  var SEA_FILL = '#3b8fd9', SEA_LINE = '#1a5fa8';
  // TDs on the profile: the reach shaded, the pour point a hollow ring (approximate), and the swath average
  // (each segment's relative elevation over the bed there) a line
  // The profile's palette: the ground light tan with a dark brown bed line; the TD reach as the
  // map draws it, red (a line with a white halo along the bed, the ground under it tinted);
  // water blue.
  var TD_RED = '#d6452f', TD_TINT = '#e9b9a6', BED_LINE = '#6b4a2b', LAND_LINE = '#5c5247';
  // the river's elevation a blue line (as on the dataset's own site); the relative elevation's
  // bars red where the dataset calls the segment transverse, grey where not
  var RIVER_BLUE = '#2f6fb3', BAR_TR = '#e0715d', BAR_NOT = '#b4b4b4';
  var NO_REL = 'The dataset has no relative elevation for this river (only for rivers of about 200 km and longer)';
  var css = `
  #wgp { position:fixed; left:0; right:0; bottom:0; height:min(46vh, 430px); min-height:180px; box-sizing:border-box; z-index:3000;
    background:#fff; border-top:1px solid #ccc; box-shadow:0 -2px 10px rgba(0,0,0,.15);
    font-family:'Segoe UI',Tahoma,Geneva,Verdana,sans-serif; color:#191919; display:none; flex-direction:column;
    --river:#dccbaa; --land:#d8cfbf; --grid:#e6e4df; --t2:#666; }
  #wgp.open { display:flex; }
  #wgp .wgp-nav { display:inline-flex; align-items:center; gap:2px; }
  #wgp .wgp-nav button { border:1px solid #ccc; background:#fff; border-radius:3px; padding:2px 7px; font-size:11px; cursor:pointer; color:#333; }
  #wgp .wgp-nav button:disabled { color:#bbb; cursor:default; }
  #wgp .wgp-nav #wgp-pos { min-width:54px; text-align:center; color:var(--t2); font-size:11px; }
  #wgp-rl-open { position:absolute; left:8px; top:170px; z-index:2990; border:1px solid #bbb; background:#fff; border-radius:4px;
    padding:5px 9px; font:600 12px 'Segoe UI',Tahoma,sans-serif; cursor:pointer; box-shadow:0 1px 4px rgba(0,0,0,.2); }
  #wgp-rl { position:fixed; left:0; top:0; bottom:0; width:300px; z-index:2995; background:#fff; border-right:1px solid #ccc;
    box-shadow:2px 0 8px rgba(0,0,0,.12); display:none; flex-direction:column; font:12px 'Segoe UI',Tahoma,Geneva,Verdana,sans-serif; color:#191919; }
  #wgp-rl.open { display:flex; }
  #wgp-rl .hd { display:flex; align-items:center; gap:8px; padding:6px 8px; border-bottom:1px solid #eee; }
  #wgp-rl .hd b { font-size:13px; } #wgp-rl .hd .sp { flex:1; }
  #wgp-rl .hd button { border:0; background:none; font-size:14px; cursor:pointer; color:#888; }
  #wgp-rl .ctl { display:flex; flex-wrap:wrap; gap:6px; padding:6px 8px; border-bottom:1px solid #eee; }
  #wgp-rl .ctl input { flex:1 1 100%; box-sizing:border-box; padding:4px 6px; border:1px solid #ccc; border-radius:3px; font-size:12px; }
  #wgp-rl .ctl select { font-size:11px; padding:2px; border:1px solid #ccc; border-radius:3px; max-width:150px; }
  /* where the rivers come from: a switch, In map view | the area dropdown (Everywhere or an area) | ✎ */
  #wgp-rl-ivseg { display:flex; flex:0 0 auto; margin:6px 8px 0; border:1px solid #c9d3df; border-radius:6px; overflow:hidden; }
  #wgp-rl-ivseg button { flex:1 1 0; border:0; background:#fff; padding:5px 6px; font-size:12px; color:#333; cursor:pointer; white-space:nowrap; font-variant-numeric:tabular-nums; }
  #wgp-rl-ivseg select { flex:1 1 0; min-width:0; max-width:none; border:0; border-left:1px solid #c9d3df; border-radius:0; background:#fff; padding:5px 4px; font-size:12px; color:#333; cursor:pointer; }
  #wgp-rl-ivseg button.on, #wgp-rl-ivseg select.on { background:#257de0; color:#fff; font-weight:600; }
  #wgp-rl-ivseg select option, #wgp-rl-ivseg select optgroup { background:#fff; color:#333; font-weight:400; }
  #wgp-rl-ivseg #wgp-rl-regedit { flex:0 0 auto; border:0; border-left:1px solid #c9d3df; border-radius:0; background:#fff; padding:5px 8px; font-size:12px; margin:0; }
  #wgp-rl-ivseg #wgp-rl-regedit.on { background:#e6effa; }
  #wgp-rl .mini { font-size:11px; padding:1px 6px; border:1px solid #ccc; background:#fff; border-radius:3px; cursor:pointer; }
  #wgp-rl .rows { flex:1 1 auto; min-height:60px; overflow-y:auto; }
  #wgp-rl .row { display:flex; align-items:center; gap:6px; padding:0 4px 0 8px; border-bottom:1px solid #f2f2f2; cursor:pointer; }
  /* one height per row (the list draws only the rows in view, placed by index) */
  #wgp-rl .row[data-i] { box-sizing:border-box; height:28px; overflow:hidden; }
  #wgp-rl .row .nm { flex:1 1 auto; min-width:0; }
  #wgp-rl .row .inf { flex:0 0 auto; color:#1a64b8; font-size:14px; line-height:1; padding:4px 5px; border-radius:50%; cursor:help; }
  #wgp-rl .row .inf:hover { background:#e6effa; }
  #wgp-rl .row:hover { background:#f5f8fc; }
  #wgp-rl .row.cur { background:#e6effa; box-shadow:inset 3px 0 0 #257de0; }
  #wgp-rl .row .nm { font-weight:500; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  #wgp-rl .row .km { color:#333; text-align:right; white-space:nowrap; font-variant-numeric:tabular-nums; }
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
  /* Profile | Details; the TD chosen on the map, in the header */
  /* desktop: in the tray's header bar (as a bottom panel's tabs are), full height, the bar on its edge */
  #wgp-tabs { display:flex; align-self:stretch; margin:-6px 0; gap:2px; }
  #wgp-tabs button { flex:0 0 auto; display:flex; align-items:center; gap:5px; border:0; border-bottom:3px solid transparent; border-top:3px solid transparent;
    background:none; padding:0 10px; font-size:13px; font-weight:500; color:#555; cursor:pointer; white-space:nowrap; }
  #wgp-tabs button:hover { color:#191919; background:#f4f6f9; }
  #wgp-tabs button.on { color:#1a64b8; font-weight:600; border-bottom-color:#257de0; }
  #wgp-tabs .ic { font-size:14px; line-height:1; }
  #wgp.no-prof #wgp-tabs button[data-v=prof], #wgp.no-prof #wgp-tabs button[data-v=notes] { display:none !important; }
  #wgp.tab-det .body, #wgp.tab-notes .body, #wgp.no-prof .body, #wgp.picking .body, #wgp.picking #wgp-tabs { display:none; }
  #wgp-notes { display:none; flex:1 1 auto; min-height:0; overflow:auto; padding:10px 16px 14px; font-size:12.5px; line-height:1.55; color:#333; }
  #wgp-notes h4 { margin:0 0 6px; font-size:13px; }
  #wgp-notes p { margin:0 0 8px; max-width:900px; }
  #wgp.tab-notes #wgp-notes { display:block; }
  #wgp.picking #wgp-notes, #wgp.no-prof #wgp-notes { display:none; }
  #wgp-det, #wgp-pick { display:none; flex:1; min-height:0; overflow-y:auto; padding:6px 12px 10px; font-size:12px; }
  #wgp.tab-det #wgp-det, #wgp.no-prof #wgp-det { display:block; }
  #wgp.picking #wgp-det { display:none; }
  #wgp.picking #wgp-pick { display:block; }
  #wgp-td { display:none; border:1px solid #e3b3aa; background:#fdf0ed; color:#a8321f; border-radius:10px; padding:1px 8px; font-size:11px; font-weight:600;
    cursor:pointer; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; min-width:0; flex-shrink:1; }
  #wgp-td.on { display:inline-block; }
  html.wgp-phone #wgp-td { font-size:11px; padding:1px 6px; flex-shrink:0; }
  html.wgp-phone #wgp header h2 { min-width:60px; }
  /* Details: a summary in plain words, the feedback link beside it, the database's fields folded
     away below in as many columns as fit */
  #wgp-det .top { display:flex; align-items:flex-start; gap:8px 20px; flex-wrap:wrap; }
  #wgp-det .sum { flex:1 1 360px; min-width:0; line-height:1.55; }
  #wgp-det .sum .l1 { font-size:13px; }
  #wgp-det .sum .l1 .td { color:#a8321f; font-weight:600; }
  #wgp-det .sum .l2 { color:#333; }
  #wgp-det .sum .k { color:#777; }
  #wgp-det .fb { flex:0 0 auto; display:inline-block; background:#2ea44f; color:#fff; padding:5px 10px; border-radius:4px; text-decoration:none; font-size:11px; font-weight:600; }
  #wgp-det .fb:hover { background:#2c974b; }
  #wgp-det .note { color:#777; font-style:italic; margin:4px 0 0; }
  #wgp-det details { margin-top:6px; }
  #wgp-det summary { cursor:pointer; color:#257de0; font-size:12px; width:max-content; }
  #wgp-det h4 { margin:6px 0 2px; font-size:11px; color:#333; text-transform:uppercase; letter-spacing:.03em; }
  #wgp-det .attrs { display:grid; grid-template-columns:repeat(auto-fill, minmax(320px, 1fr)); gap:0 24px; font-size:11px; }
  #wgp-det .attrs > div { display:flex; gap:8px; padding:2px 0; border-bottom:1px solid #f2f2f2; min-width:0; }
  #wgp-det .attrs b { flex:0 0 118px; color:#666; font-weight:600; overflow:hidden; text-overflow:ellipsis; }
  #wgp-det .attrs span { min-width:0; overflow-wrap:anywhere; }
  #wgp-pick .hd { font-weight:600; margin:2px 0 6px; display:flex; align-items:center; gap:10px; }
  #wgp-pick .hd button { border:1px solid #ccc; background:#fff; border-radius:3px; padding:2px 8px; font-size:11px; cursor:pointer; font-weight:normal; }
  #wgp-pick .opt { display:block; width:100%; max-width:640px; text-align:left; border:1px solid #ddd; background:#fff; border-radius:4px; padding:6px 10px; margin:0 0 6px; cursor:pointer; font-size:12px; }
  #wgp-pick .opt:hover { background:#f5f8fc; border-color:#257de0; }
  #wgp-pick .opt b { color:#a8321f; }
  #wgp-pick .opt span { display:block; color:#777; font-size:11px; }
  #wgp .main { flex:3; display:flex; flex-direction:column; min-width:0; min-height:0; position:relative; }
  /* the side column: only the lab's info box (a lake picked on the profile) */
  #wgp .side { flex:0 0 260px; display:flex; flex-direction:column; border-left:1px solid #eee; min-height:0; overflow-y:auto; overflow-x:hidden; }
  #wgp .side:not(.has-info) { display:none; }
  #wgp svg { display:block; width:100%; font-size:10.5px; user-select:none; min-height:0; }
  #wgp .panes { flex:1 1 auto; display:flex; min-height:80px; position:relative; }
  #wgp .panes svg { flex:1 1 0; min-width:0; width:auto; height:100%; }
  #wgp.ab-a #wgp-rel { display:none; }
  #wgp.ab-b #wgp-rel { border-left:1px solid #eee; }
  html.wgp-phone #wgp.ab-b .panes { flex-direction:column; }
  html.wgp-phone #wgp.ab-b #wgp-rel { border-left:0; border-top:1px solid #eee; }
  #wgp svg text.wgp-axt { font-size:12.5px; fill:#555; }
  #wgp svg text.wgp-rax { fill:#2f6fb3; }
  /* the layout being shown (A / B): the toggle, and a letter in the chart's corner */
  #wgp .legrow { display:flex; align-items:flex-start; gap:8px; }
  #wgp .legrow .legend { flex:1 1 auto; min-width:0; }
  #wgp .ab { flex:0 0 auto; display:inline-flex; align-items:stretch; border:2px solid #1a64b8; border-radius:6px; overflow:hidden; margin:2px 10px 2px 0; font-size:11px; }
  #wgp .ab .lbl { padding:3px 7px; background:#eef4fb; color:#1a64b8; font-weight:700; }
  #wgp .ab button { border:0; border-left:1px solid #c9d7ea; background:#fff; color:#333; padding:3px 9px; font-size:11px; cursor:pointer; }
  #wgp .ab button b { font-size:12px; margin-right:3px; }
  #wgp .ab button.on { background:#1a64b8; color:#fff; font-weight:600; }
  #wgp-abtag { position:absolute; left:4px; top:2px; width:22px; height:22px; border-radius:50%; background:#1a64b8; color:#fff;
    font:700 13px/22px 'Segoe UI',Tahoma,sans-serif; text-align:center; opacity:.85; pointer-events:auto; }
  /* a phone: the layout toggle in the ⋯ menu; B's two charts stacked, in a taller tray */
  html.wgp-phone #wgp .ab { display:none; }
  html.wgp-phone #wgp.ab-b { height:calc(30vh + 124px); }
  #wgp svg text { fill:var(--t2); }
  /* the TD IDs can be selected and copied (the chart under them can't: dragging there zooms) */
  #wgp svg text.wgp-tdl { fill:#a8321f; font-size:10px; font-weight:600; cursor:text; user-select:text; -webkit-user-select:text; }
  #wgp svg text.wgp-tdl::selection { fill:#fff; background:#a8321f; }
  #wgp .grid line { stroke:var(--grid); }
  #wgp .cap { font-size:11px; color:var(--t2); padding:2px 10px; }
  #wgp .legend { display:flex; gap:12px; flex-wrap:wrap; font-size:11px; padding:2px 10px 4px; color:#333; }
  #wgp .legend i { display:inline-block; width:14px; height:9px; margin-right:4px; vertical-align:-1px; border-radius:2px; }
  #wgp .tools { display:flex; align-items:center; gap:10px; font-size:11px; color:#333; padding:0 10px 2px; }
  #wgp .tools input[type=range] { width:220px; accent-color:#f47230; }
  #wgp .tools > input[type=range] { flex:0 1 220px; min-width:90px; }
  #wgp .tools b { min-width:58px; display:inline-block; }
  #wgp .tools .sp { flex:1 1 0; min-width:0; }
  #wgp .tools button { border:1px solid #ccc; background:#fff; border-radius:3px; padding:2px 8px; font-size:11px; cursor:pointer; }
  #wgp .tools button:hover { background:#f2f2f2; }
  #wgp #wgp-sea-row button, #wgp #wgp-rise-row button { min-width:26px; font-weight:700; }
  #wgp #wgp-sea-v { display:inline-block; min-width:125px; }
  #wgp .tools > * { flex-shrink:0; white-space:nowrap; }
  #wgp .tools > .zoom { display:inline-flex; align-items:center; gap:6px; }
  #wgp .zoom .hint { color:#888; font-style:italic; white-space:nowrap; }
  /* the slider gives way first; on a row too narrow for the hint too, the hint goes (never cut off) */
  #wgp #wgp-sea-row { container-type:inline-size; }
  @container (max-width: 600px) { #wgp .zoom .hint { display:none; } }
  #wgp .zoom .grp { display:inline-flex; flex-shrink:0; }
  #wgp .zoom .grp button { border-radius:0; margin-left:-1px; width:28px; height:22px; padding:0; display:inline-flex; align-items:center; justify-content:center; color:#333; }
  #wgp .zoom .grp button:first-child { border-radius:3px 0 0 3px; margin-left:0; }
  #wgp .zoom .grp button:last-child { border-radius:0 3px 3px 0; }
  #wgp .zoom .grp button:disabled { color:#bbb; cursor:default; background:#fff; }
  #wgp .keys { border:1px solid #ccc; background:#fff; border-radius:3px; padding:2px 7px; font-size:11px; cursor:pointer; color:#333; }
  #wgp-keys { position:fixed; inset:0; z-index:100001; display:none; align-items:center; justify-content:center; background:rgba(0,0,0,.25); }
  #wgp-keys.open { display:flex; }
  #wgp-keys .box { background:#fff; border-radius:8px; box-shadow:0 6px 24px rgba(0,0,0,.25); padding:14px 18px 16px; min-width:340px;
    font:12px/1.5 'Segoe UI',Tahoma,sans-serif; color:#191919; }
  #wgp-keys .hd { display:flex; align-items:center; margin-bottom:6px; } #wgp-keys .hd b { font-size:14px; flex:1; }
  #wgp-keys .hd button { border:0; background:none; font-size:16px; color:#888; cursor:pointer; }
  #wgp-keys h4 { margin:10px 0 4px; font-size:11px; text-transform:uppercase; letter-spacing:.04em; color:#777; }
  #wgp-keys table { border-collapse:collapse; } #wgp-keys td { padding:2px 14px 2px 0; vertical-align:top; }
  #wgp-keys td:first-child { white-space:nowrap; }
  #wgp-keys kbd { display:inline-block; min-width:14px; text-align:center; padding:0 5px; border:1px solid #ccc; border-bottom-width:2px;
    border-radius:4px; background:#f7f7f7; font:11px/1.6 ui-monospace,Menlo,monospace; }
  #wgp-toast { position:fixed; left:50%; transform:translateX(-50%); z-index:100000; background:#222; color:#fff; font-size:12px;
    padding:7px 12px; border-radius:6px; box-shadow:0 2px 10px rgba(0,0,0,.25); display:none; gap:10px; align-items:center; }
  #wgp-toast .act { margin-left:12px; border:0; background:none; color:#8cc4ff; font-weight:700; font-size:12px; cursor:pointer; padding:0; }
  #wgp-rl-saverow .k { color:#333; }
  #wgp-rl-saverow .acts { flex:1 1 100%; display:flex; gap:6px; flex-wrap:wrap; }
  #wgp-rl-saverow .acts .sp { flex:1; }
  #wgp-rl-regshape.on { background:#257de0; color:#fff; border-color:#257de0; }
  #wgp-rl-regedit.on { background:#e6effa; }
  #wgp-resize { position:absolute; left:0; right:0; top:-4px; height:8px; cursor:ns-resize; z-index:2; }
  #wgp-resize:hover { background:linear-gradient(#257de0, #257de0) center/60px 3px no-repeat; }
  #wgp.tighter #wgp-legend { display:none !important; }
  #wgp-tt { position:fixed; z-index:100002; display:none; max-width:340px; background:#222; color:#fff; font:11.5px/1.4 'Segoe UI',Tahoma,sans-serif;
    padding:6px 9px; border-radius:5px; box-shadow:0 2px 8px rgba(0,0,0,.25); pointer-events:none; white-space:pre-line; }
  #wgp-scale { position:absolute; left:56px; top:-34px; pointer-events:none; }
  #wgp-scale .ol-scale-line { position:static; background:rgba(255,255,255,.85); border-radius:3px; padding:2px 4px; }
  #wgp-scale .ol-scale-line-inner { border:2px solid #333; border-top:none; color:#333; font-size:11px; }
  #wgp .tip { position:absolute; pointer-events:none; background:rgba(255,255,255,.97); border:1px solid #ccc;
    border-radius:3px; padding:6px 8px; font-size:11px; line-height:1.45; box-shadow:0 2px 6px rgba(0,0,0,.12); display:none; width:200px; }
  #wgp .tip .k { color:var(--t2); }
  #wgp .msg { padding:20px; color:var(--t2); font-size:12px; }
  /* ---- touch screens (html.wgp-touch): the tray's top edge is a handle to drag */
  html.wgp-touch #wgp-resize { top:-20px; height:34px; touch-action:none;
    background:linear-gradient(#a9a9a9, #a9a9a9) center 21px/48px 5px no-repeat; }
  /* a long press on a touch screen selects text and opens the Copy / Look Up menu, which got
     in the way of the handle and the chart: no selecting in the tray, the list or the map's
     panels (the search box and the list's search still take text) */
  html.wgp-touch body, html.wgp-touch #wgp, html.wgp-touch #wgp * { -webkit-user-select:none; user-select:none; -webkit-touch-callout:none; }
  html.wgp-touch #wgp svg text.wgp-tdl { -webkit-user-select:none; user-select:none; }
  html.wgp-touch input, html.wgp-touch textarea { -webkit-user-select:text; user-select:text; }
  html.wgp-touch #wgp-prof { touch-action:none; -webkit-user-select:none; }
  html.wgp-phone.wgp-touch #wgp-title { touch-action:none; }
  /* ---- phones (html.wgp-phone: a narrow screen, or a short touch screen in landscape).
     Tablets keep the desktop layout. */
  #wgp-more, #wgp-menu { display:none; }
  html.wgp-phone #wgp { height:calc(17vh + 124px); min-height:0; }
  html.wgp-phone.wgp-land #wgp { height:64vh; }
  html.wgp-phone #wgp header { gap:6px; padding:4px 8px; }
  html.wgp-phone #wgp header .sub, html.wgp-phone #wgp #wgp-pos, html.wgp-phone #wgp #wgp-share,
    html.wgp-phone #wgp #wgp-units, html.wgp-phone #wgp #wgp-keysbtn { display:none; }
  html.wgp-phone #wgp header h2 { font-size:13px; min-width:0; }
  html.wgp-phone #wgp .wgp-nav { gap:4px; }
  html.wgp-phone #wgp .wgp-nav button { padding:5px 10px; font-size:13px; }
  html.wgp-phone #wgp-more { display:inline-block; border:1px solid #ccc; background:#fff; border-radius:3px; padding:4px 10px;
    font-size:15px; line-height:1; cursor:pointer; color:#333; }
  html.wgp-phone #wgp .x { font-size:20px; padding:2px 4px; }
  html.wgp-phone #wgp-menu.open { display:flex; position:absolute; right:6px; top:40px; z-index:6; flex-direction:column; gap:8px;
    background:#fff; border:1px solid #ccc; border-radius:6px; box-shadow:0 4px 14px rgba(0,0,0,.2); padding:10px 12px; font-size:13px; min-width:210px; }
  #wgp-menu .mi { display:flex; align-items:center; justify-content:space-between; gap:10px; }
  #wgp-menu button.act { border:1px solid #ccc; background:#fff; border-radius:3px; padding:6px 10px; font-size:13px; cursor:pointer; text-align:left; }
  #wgp-menu .seg button { padding:5px 10px; font-size:12px; }
  #wgp-legend .none { color:#777; font-style:italic; }
  #wgp-rel .wgp-norel { fill:#777; font-style:italic; }
  html.wgp-phone #wgp #wgp-legend { display:none; }
  html.wgp-phone #wgp.legend-on #wgp-legend { display:flex; }
  html.wgp-phone #wgp .tools { gap:6px; padding:4px 8px 2px; }
  html.wgp-phone #wgp #wgp-sea-row > span:first-child, html.wgp-phone #wgp .tools > .sp, html.wgp-phone #wgp .zoom .hint { display:none; }
  html.wgp-phone #wgp #wgp-sea-v { min-width:0; }
  html.wgp-phone #wgp .tools > input[type=range] { flex:1 1 auto; min-width:60px; width:auto; }
  html.wgp-phone #wgp #wgp-sea-row button { min-width:32px; height:28px; }
  html.wgp-phone #wgp .zoom .grp button { width:32px; height:28px; }
  html.wgp-phone #wgp .body { flex-direction:column; }
  html.wgp-phone.wgp-land #wgp .body { flex-direction:row; }
  html.wgp-phone #wgp .main { flex:1 1 0; }
  html.wgp-phone #wgp .side { flex:0 0 auto; max-height:40%; min-width:0; border-left:0; border-top:1px solid #eee; }
  html.wgp-phone.wgp-land #wgp .side { border-top:0; border-left:1px solid #eee; }
  html.wgp-phone #wgp #wgp-foot { display:none; }
  /* a phone: a row of its own, equal tabs on a grey band */
  html.wgp-phone #wgp-tabs { margin:0; gap:0; background:#f1f3f6; border-bottom:1px solid #e2e5ea; }
  html.wgp-phone #wgp-tabs button { flex:1 1 0; justify-content:center; gap:4px; height:40px; padding:0 2px; font-size:13px; min-width:0; }
  html.wgp-phone #wgp-tabs .ic { font-size:13px; }
  html.wgp-phone #wgp-tabs button:hover { background:none; }
  html.wgp-phone #wgp-tabs button.on { background:#fff; }
  html.wgp-phone #wgp .tip { width:170px; font-size:10.5px; padding:4px 6px; }
  html.wgp-phone #wgp-rl { width:auto; right:0; top:0 !important; z-index:3500; }
  html.wgp-phone #wgp-rl .hd { padding:8px 10px; }
  html.wgp-phone #wgp-rl .hd button { font-size:22px; padding:0 4px; }
  html.wgp-phone #wgp-rl .ctl input { font-size:16px; padding:6px 8px; }
  html.wgp-phone #wgp-rl .ctl select { font-size:13px; padding:4px; max-width:none; flex:1 1 40%; }
  html.wgp-phone #wgp-rl-open { top:80px; padding:7px 11px; font-size:13px; }
  html.wgp-phone.wgp-land #wgp-rl-open { top:10px; left:auto; right:120px; }
  html.wgp-phone #wgp-keys .box { min-width:0; max-width:calc(100vw - 32px); }
  `;
  var style = document.createElement('style'); style.textContent = css; document.head.appendChild(style);

  var root = document.createElement('div'); root.id = 'wgp';
  root.innerHTML = `
    <div id="wgp-resize" title="Drag to resize the tray"></div>
    <header>
      <span class="wgp-nav" title="Step through the river list (N / P, or ] [ )"><button id="wgp-prev" title="Previous river in the list (P)">◀</button><span id="wgp-pos"></span><button id="wgp-next" title="Next river in the list (N)">▶</button><button id="wgp-listbtn" title="Show the list of rivers">☰ List</button></span>
      <h2 id="wgp-title">River profile</h2><span id="wgp-td" data-tip="The TD chosen on the map (or with ← →): it is marked on the profile. Click to clear."></span><span class="sub" id="wgp-sub"></span><span class="sp"></span>
      <button id="wgp-share" title="Copy a link to this river as you see it: sea level, profile zoom, river list, tray height and units">🔗 Copy link</button>
      <span class="seg" id="wgp-units"><button data-v="m" class="on">m</button><button data-v="ft">ft</button></span>
      <button class="keys" id="wgp-keysbtn" title="Keyboard shortcuts and mouse tips (?)">⌨ ?</button>
      <button id="wgp-more" aria-label="More" aria-haspopup="true">⋯</button>
      <button class="x" id="wgp-close" title="Close (Esc)">✖</button>
      <div id="wgp-menu" role="menu">
        <button class="act" data-act="share">🔗 Copy link</button>
        <div class="mi"><span>Units</span><span class="seg" id="wgp-menu-units"><button data-v="m">m</button><button data-v="ft">ft</button></span></div>
        <div class="mi"><span>Layout</span><span class="seg" id="wgp-menu-ab"><button data-v="a">A one chart</button><button data-v="b">B two</button></span></div>
        <div class="mi"><span>Key</span><span class="seg" id="wgp-menu-key"><button data-v="0">hidden</button><button data-v="1">shown</button></span></div>
      </div>
    </header>
    <div id="wgp-tabs" role="tablist"><button data-v="prof" class="on" role="tab"><span class="ic" aria-hidden="true">📈</span>Profile</button><button data-v="det" role="tab"><span class="ic" aria-hidden="true">📋</span>Details</button><button data-v="notes" role="tab"><span class="ic" aria-hidden="true">📝</span>Notes</button></div>
    <div id="wgp-pick"></div>
    <div id="wgp-det"></div>
    <div id="wgp-notes">
      <h4>Notes on the data</h4>
      <p><b>River lines.</b> The dataset's rivers come from HydroSHEDS, a global river network at about 450 m resolution. Its lines step across meanders and can climb over valley sides and ridges. For the profile, each river is traced again along the valley floor in the elevation data, so its length can differ from the dataset's by a few percent, and neither line may match the river on a basemap exactly.</p>
      <p><b>Elevation data.</b> Outside the United States: Copernicus GLO-30, a 30 m surface model. It measures the top of whatever is there, so forest and buildings add metres. A few areas are read at about 120 m. In the United States: USGS 3DEP, about 10 m, bare earth. The data used is named under each profile.</p>
      <p><b>Narrow gorges.</b> A gorge narrower than the data's cells (a slot a few metres wide in rock) can read as a solid wall across the valley. Where the river has to pass through such a wall, its trace cuts through, and the bed is drawn as a straight line across.</p>
      <p><b>The river bed.</b> The elevation data reads high in places (trees, bridges, buildings, narrow gorges), and a river never runs uphill. The bed drawn is the closest line to the data that never rises, following its lower values, lightly smoothed. Rapids and small steps are smoothed out; waterfalls and lakes remain.</p>
      <p><b>Relative elevation.</b> The average elevation of a swath 20 km wide centred on the river, minus the river's elevation, per 10 km segment. For rivers of about 200 km and longer it comes from the dataset, which also classifies each segment as transverse (red) or not (grey). The dataset has none for shorter rivers, so those show only the river's elevation. Negative values (the swath lower than the river) usually come from the data rather than the landscape: the dataset's coarse river line can sit on a terrace or a ridge above the real channel, the swath can take in a lower neighbouring basin, and the dataset's elevations come from coarser data than ours.</p>
      <p><b>Pour points.</b> Approximate: placed by the dataset, sometimes 10 km or more from where the river actually enters the transverse drainage.</p>
      <p><b>Segments along the river.</b> The dataset measures its segments along its own line. On the traced river they are placed by location, so their kilometres can shift a little against the dataset's.</p>
    </div>
    <div class="body">
      <div class="main">
        <div class="legrow"><div class="legend" id="wgp-legend"></div>
          <span class="ab" id="wgp-ab" role="group" aria-label="Layout" data-tip="Two layouts of the profile, to compare. A: one chart with two y axes (relative elevation left, river elevation right). B: two charts side by side."><span class="lbl">Layout</span><button data-v="a"><b>A</b> one chart, two axes</button><button data-v="b"><b>B</b> two charts</button></span></div>
        <div class="tools" id="wgp-sea-row">
          <span>Sea level</span>
          <button id="wgp-sea-dn" aria-label="Lower the sea level" data-tip="Lower the sea level by 10 (Shift: by 1). Keys: ↓, Shift+↓">−</button>
          <input type="range" id="wgp-sea" min="0" max="500" step="0.1" value="0">
          <button id="wgp-sea-up" aria-label="Raise the sea level" data-tip="Raise the sea level by 10 (Shift: by 1). Keys: ↑, Shift+↑">+</button>
          <b id="wgp-sea-v"></b>
          <span class="sp"></span>
          <span class="zoom">
            <span class="hint" id="wgp-zhint">Drag over the chart to zoom</span>
            <span class="grp">
              <button id="wgp-zin" aria-label="Zoom in" title="Zoom in (or drag across the profile)"><svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><circle cx="6.5" cy="6.5" r="4.8" fill="none" stroke="currentColor" stroke-width="1.6"/><line x1="10" y1="10" x2="14.5" y2="14.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="M4.2 6.5h4.6M6.5 4.2v4.6" stroke="currentColor" stroke-width="1.5"/></svg></button>
              <button id="wgp-zout" aria-label="Zoom out" title="Zoom out"><svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><circle cx="6.5" cy="6.5" r="4.8" fill="none" stroke="currentColor" stroke-width="1.6"/><line x1="10" y1="10" x2="14.5" y2="14.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="M4.2 6.5h4.6" stroke="currentColor" stroke-width="1.5"/></svg></button>
              <button class="wgp-zoomout" id="wgp-zall" aria-label="Whole river" title="The whole river (or double-click the profile)"><svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4" fill="none" stroke="currentColor" stroke-width="1.6"/></svg></button>
            </span>
          </span>
        </div>
        <div class="panes"><svg id="wgp-prof"></svg><svg id="wgp-rel"></svg><span id="wgp-abtag"></span></div>
        <div class="tip" id="wgp-tip"></div>
        <div class="cap" id="wgp-foot" style="padding-bottom:6px"></div>
      </div>
      <div class="side"></div>
    </div>`;
  (document.getElementById('map') || document.body).appendChild(root);

  // ------------------------------------------------------------ map layer
  var mapLayer = null, mapSrc = null, haloSrc = null;
  function ensureMapLayer() {
    if (mapLayer || typeof ol === 'undefined' || typeof map === 'undefined') return;
    mapSrc = new ol.source.Vector();
    mapLayer = new ol.layer.Vector({
      source: mapSrc, zIndex: 99990,
      style: function (f) {
        var k = f.wgpKind;  // kept off the feature's properties, which the popup lists
        return new ol.style.Style({ image: new ol.style.Circle({ radius: 6, fill: new ol.style.Fill({ color: '#257de0' }), stroke: new ol.style.Stroke({ color: '#fff', width: 2 }) }) });
      }
    });
    map.addLayer(mapLayer);
    clickThrough(mapLayer);
    watchMapHover();
    // The open river, marked as with a highlighter pen under the dataset's own lines (they
    // draw the river): a muted, see-through yellow with flat ends. Plain blending: multiply
    // went muddy on brown terrain, and hard-light vanished on the pale close-up basemap.
    // Zoomed far out (below HALO_MIN_ZOOM, ~200 km scale bar and wider) the dataset's lines
    // crowd it out, so instead a narrower yellow line with a dark border goes on top of them.
    var HALO_MIN_ZOOM = 5;
    haloSrc = new ol.source.Vector();
    var halo = new ol.layer.Vector({ source: haloSrc, zIndex: 0.5, minZoom: HALO_MIN_ZOOM,
      style: new ol.style.Style({ stroke: new ol.style.Stroke({ color: 'rgba(255,208,0,.55)', width: 18, lineCap: 'butt', lineJoin: 'round' }) }) });
    var haloFar = new ol.layer.Vector({ source: haloSrc, zIndex: 99980, maxZoom: HALO_MIN_ZOOM,
      style: [new ol.style.Style({ stroke: new ol.style.Stroke({ color: 'rgba(70,55,10,.85)', width: 8, lineCap: 'round', lineJoin: 'round' }) }),
              new ol.style.Style({ stroke: new ol.style.Stroke({ color: '#f7dc4a', width: 5, lineCap: 'round', lineJoin: 'round' }) })] });
    map.addLayer(halo); map.addLayer(haloFar);
    clickThrough(halo); clickThrough(haloFar);
  }
  // Clicks go through our own map layers (the river line, a region's shape) to the
  // dataset's features under them: the page shows the info box of the first feature hit,
  // and ours have no attributes (an empty "Unnamed Reach" box otherwise).
  var ours = [];
  function clickThrough(layer) {
    ours.push(layer);
    if (map.__wgpClickThrough) return;
    map.__wgpClickThrough = true;
    var hitAt = map.forEachFeatureAtPixel.bind(map);
    map.forEachFeatureAtPixel = function (px, cb, opts) {
      opts = Object.assign({}, opts || {});
      var lf = opts.layerFilter;
      opts.layerFilter = function (l) { return ours.indexOf(l) < 0 && (!lf || lf(l)); };
      return hitAt(px, cb, opts);
    };
  }

  // ------------------------------------------------------------ state
  // the lab view (?lab=1): see the lab section below
  var LAB = new URLSearchParams(location.search).get('lab') === '1';
  try { localStorage.removeItem('wgp-lab'); } catch (e) {}   // an earlier version remembered it
  var D = null, ft = false, view = null, trayH = null;
  var PHONE_MQ = matchMedia('(max-width: 600px), (max-height: 480px) and (pointer: coarse)');
  function isPhone() { return PHONE_MQ.matches; }
  function isTouch() { return matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0; }
  var TRAY_MIN = 180;   // px: the header, the sea row and a profile still worth reading (the legend goes first)
  var restore = null;   // a shared link's view ({x}) waiting for its river to load
  var NS = 'http://www.w3.org/2000/svg';
  function el(tag, attrs, parent) { var e = document.createElementNS(NS, tag); for (var k in attrs) e.setAttribute(k, attrs[k]); if (parent) parent.appendChild(e); return e; }
  function V(name) { return getComputedStyle(root).getPropertyValue(name).trim(); }
  function conv(m) { return ft ? m * 3.28084 : m; }
  function fmt(m) { return m == null ? '–' : Math.round(conv(m)).toLocaleString() + (ft ? ' ft' : ' m'); }
  function fmtKm(km) { return km == null ? '–' : ft ? Math.round(km * 0.621371).toLocaleString() + ' mi' : Math.round(km).toLocaleString() + ' km'; }
  function fmtGrad(g) { return g == null ? '–' : ft ? (g * 5.28).toFixed(g * 5.28 < 10 ? 1 : 0) + ' ft/mi' : g.toFixed(g < 10 ? 1 : 0) + ' m/km'; }
  function nearestIdx(s) { var S = D.s_km, lo = 0, hi = S.length - 1; while (hi - lo > 1) { var m = (lo + hi) >> 1; if (S[m] < s) lo = m; else hi = m; } return (s - S[lo] < S[hi] - s) ? lo : hi; }
  function title(r) { return riverName(r.name, null, r.main); }
  var toastEl = document.createElement('div'); toastEl.id = 'wgp-toast'; document.body.appendChild(toastEl);
  var toastTimer = 0;
  function toast(msg, act) {   // act: { label, fn }, a button on the toast (e.g. Undo)
    toastEl.textContent = msg;
    if (act) {
      var b = document.createElement('button'); b.className = 'act'; b.textContent = act.label;
      b.addEventListener('click', function () { toastEl.style.display = 'none'; act.fn(); });
      toastEl.appendChild(b);
    }
    toastEl.style.display = 'flex';
    toastEl.style.bottom = (root.classList.contains('open') ? root.clientHeight + 16 : 24) + 'px';
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { toastEl.style.display = 'none'; }, act ? 7000 : 3500);
  }

  // ------------------------------------------------------------ open/close
  var seq = 0, currentId = null;  // latest request wins if clicks outrun the network
  function open(id, st) {
    if (!id) return;
    var my = ++seq; currentId = id; restore = st || null; ppSel = null;
    var wasOpen = root.classList.contains('open') && !!D;
    if (!root.classList.contains('open') || (st && st.keepMap)) trayFull();
    root.classList.remove('no-prof', 'picking'); if (!(st && st.td) && !(det && det.river === id)) det = null;
    // the sea: a link's level (or Back to one); else the level you set stays while you go from
    // river to river (the map, the list, ◀ ▶), until the profile is closed (seaReset); a river
    // opened afresh starts at today's level
    if (st && st.sea != null) { sea.set = true; sea.level = st.sea; }
    else if (!wasOpen) sea.set = false;
    ensureMapLayer();
    syncList();
    root.classList.add('open');
    document.getElementById('wgp-title').textContent = 'River profile';
    document.getElementById('wgp-sub').textContent = 'loading…';
    clearSvgs(); document.getElementById('wgp-tip').style.display = 'none'; syncSel();
    manifestReady.then(function () { return fetch(BASE + 'rivers/' + C.slug(id) + '.json?v=' + manifest.version); }).then(function (r) {
      if (r.status === 404) throw new Error('there is no profile for river ' + id + ' (only rivers with a TD have one)');
      if (!r.ok) throw new Error('HTTP ' + r.status); return r.json();
    }).then(function (d) {
      if (my !== seq) return;
      D = C.expand(d); BARS = C.relBars(D);
      var ui = restore; restore = null;
      view = C.viewFor(D.s_km, ui && ui.x);       // the link's profile zoom, if it is within the river
      ppSel = ui && ui.td ? ppFor(ui.td) : null;   // the TD tapped on the map (or the link's)
      var m = d.meta || {};
      document.getElementById('wgp-title').textContent = riverName(m.RIVER_NAME || m.NAME, null, m.MAIN_RIV_NAME);
      setSub();
      hints();
      seaRiver(); riseRiver(); syncSel();
      drawMapRiver(); labLoad(); requestAnimationFrame(function () { drawAll(); if (!(ui && ui.keepMap)) fitMap(); });   // a tap on the map leaves it where it is
    }).catch(function (e) {
      if (my !== seq) return;
      if (mapSrc) { mapSrc.clear(); haloSrc.clear(); } hoverDot = null;
      D = null;
      document.getElementById('wgp-sub').textContent = '';
      document.getElementById('wgp-prof').innerHTML = '';
      root.querySelector('.main').insertAdjacentHTML('afterbegin', '<div class="msg">Could not load this river (' + esc(e.message) + ').</div>');
    });
  }
  function setSub() {   // the river's summary under the title (in the units shown)
    var sm = (D && D.summary) || {};
    if (D) document.getElementById('wgp-sub').textContent = fmtKm(sm.len_km) + ', from ' + fmt(sm.src) + ' at the source to ' + fmt(sm.mouth) +
      (sm.endo ? ' where it ends inland' : ' at the mouth') + ' · flowing left → right';
  }
  // A slider used with the mouse gives the keyboard back afterwards, or it keeps focus
  // and swallows the shortcuts. Used from the keyboard (Tab, then arrows) it keeps focus.
  (function () {
    var byPointer = false, sel = '#wgp input[type=range], #wgp select, #wgp-rl select';
    document.addEventListener('pointerdown', function (e) { byPointer = !!(e.target.matches && e.target.matches(sel)); }, true);
    document.addEventListener('keydown', function () { byPointer = false; }, true);
    var release = function (e) { if (byPointer && e.target.matches && e.target.matches(sel)) { e.target.blur(); byPointer = false; } };
    document.addEventListener('change', release, true);
    document.addEventListener('pointerup', function (e) { if (e.target.matches && e.target.matches('#wgp input[type=range]')) release(e); }, true);
  })();
  function close(fromHistory) {
    if (!fromHistory && currentId && new URLSearchParams(location.search).get('river')) {
      var u = riverLink(null, rl.classList.contains('open') ? { list: 1 } : null);
      if (u !== location.href) history.pushState({ river: null }, '', u);
    }
    seq++; currentId = null; restore = null;
    // the river stays marked on the map (until another opens): only the readout's dot and line go
    root.classList.remove('open', 'no-prof', 'picking'); syncList(); if (mapSrc) mapSrc.clear(); hoverDot = null; D = null;
    ppSel = null; det = null;
    if (LAB) { lab.seq++; lab.items = []; labClear(); labTrace(); }
    seaReset(); riseShow();
  }
  // The tray at its full (CSS) height: a height dragged for the last river isn't kept.
  function trayFull() {
    if (new URLSearchParams(location.search).get('h') && !root.classList.contains('open') && trayH) return;   // a link's height, on its first river
    root.style.height = ''; trayH = null;
  }
  function clearSvgs() { ['wgp-prof', 'wgp-rel'].forEach(function (k) { var e = document.getElementById(k); if (e) e.innerHTML = ''; }); var m = root.querySelector('.msg'); if (m) m.remove(); }
  function ourFeature(kind, geom) {
    var f = new ol.Feature({});
    if (geom) f.setGeometry(geom);
    f.wgpKind = kind;
    return f;
  }
  function drawMapRiver() {
    if (!mapSrc) return;
    mapSrc.clear(); hoverDot = null;
    var coords = D.lon.map(function (lo, i) { return ol.proj.fromLonLat([lo, D.lat[i]]); });
    D._xy = coords;
    haloSrc.clear(); haloSrc.addFeature(ourFeature('river', new ol.geom.LineString(coords)));
  }
  // The other way: the pointer over the open river on the map moves the profile's crosshair and
  // card to that spot (within MAP_HOVER_PX of the river, on the stretch the profile shows).
  var MAP_HOVER_PX = 12, mapHovering = false;
  function watchMapHover() {
    map.on('pointermove', function (e) {
      if (e.dragging) return;
      var ok = D && D._xy && root.classList.contains('open') && curTab === 'prof' && !root.classList.contains('picking'), best = -1;
      if (ok) {
        var c = e.coordinate, tol = MAP_HOVER_PX * map.getView().getResolution(), d2 = tol * tol;
        for (var i = 0; i < D._xy.length; i++) {
          var dx = D._xy[i][0] - c[0], dy = D._xy[i][1] - c[1], q = dx * dx + dy * dy;
          if (q < d2) { d2 = q; best = i; }
        }
        if (best >= 0 && (D.s_km[best] < view[0] || D.s_km[best] > view[1])) best = -1;   // off the stretch shown
      }
      if (best >= 0) { mapHovering = true; showAt(best); }
      else if (mapHovering) { mapHovering = false; hoverOff(); }
    });
    // off the map (onto a panel, the tray): the card goes too
    map.getViewport().addEventListener('pointerleave', function () { if (mapHovering) { mapHovering = false; hoverOff(); } });
    map.getViewport().addEventListener('pointerover', function (e) {
      if (mapHovering && e.target !== map.getViewport() && !e.target.closest('canvas, .ol-layers, .ol-layer')) { mapHovering = false; hoverOff(); }
    });
  }
  function mapPad() { return isPhone() ? [60, 20, root.clientHeight + 16, 20] : [90, 70, root.clientHeight + 30, 60]; }
  function fitMap() {
    if (!mapSrc || typeof map === 'undefined' || !D) return;
    var a = nearestIdx(view[0]), b = nearestIdx(view[1]);
    var coords = []; for (var i = a; i <= b; i++) coords.push(ol.proj.fromLonLat([D.lon[i], D.lat[i]]));
    ourMove(); map.getView().fit(ol.extent.boundingExtent(coords), { padding: mapPad(), duration: 400, maxZoom: 13 });
  }
  var hoverDot = null, plugTimer = 0;
  function mapHover(i) {
    if (!mapSrc || !D) return;
    if (!hoverDot) { hoverDot = ourFeature('dot'); mapSrc.addFeature(hoverDot); }
    hoverDot.setGeometry(new ol.geom.Point(ol.proj.fromLonLat([D.lon[i], D.lat[i]])));
  }

  // ------------------------------------------------------------ sea level
  // Raise the sea and see what goes under. The map shades everything lower than the level
  // ("bathtub": inland basins below it too), from global elevation tiles coloured in the
  // browser (WebGL), so it follows the slider live; the profile shows the sea over the
  // river bed.
  // level: m asl. It starts at today's sea level (0), or at the river's lowest point when that is
  // below it (Chott Melrhir: -30 m), so nothing is flooded until you raise it; min: that
  // floor; set: you (or a link) chose the level, for this river (the next one starts at its floor).
  var sea = { level: 0, min: 0, set: false, top: 500, layer: null, raf: 0 };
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
  // The map's sea: only while the tray is open and the level is above its start, or the
  // layer would download terrain tiles for every view to shade nothing.
  function seaShow() {
    var on = root.classList.contains('open') && !!D && sea.level > sea.min, L = on ? seaLayer() : sea.layer;
    if (L) L.setVisible(on);
  }
  // The slider's top: a little above the highest of the river bed and the land-around line.
  function seaRiver() {
    sea.top = Math.max(C.seaTop(C.landTop(D)), sea.top0 || 0);
    sea.top0 = 0;                                // a link's level stretches the first river's slider only
    sea.min = C.seaFloor(D.bed);
    sea.level = sea.set ? Math.max(sea.level, sea.min) : sea.min;
    seaApply(true);
  }
  // Show the level (slider, readout, map) and redraw the charts, once per frame.
  function seaApply(now) {
    var sl = document.getElementById('wgp-sea');
    sl.min = sea.min;
    sl.max = Math.max(sea.top, Math.ceil(sea.level));
    sl.value = sea.level;
    var v = document.getElementById('wgp-sea-v');
    v.textContent = isPhone() ? (sea.level < 0 ? '−' + fmt(-sea.level) : '+' + fmt(sea.level))
      : sea.level < 0 ? fmt(-sea.level) + ' below today' : '+' + fmt(sea.level) + ' above today';
    v.setAttribute('data-tip', 'Sea level ' + (sea.level < 0 ? fmt(-sea.level) + ' below' : fmt(sea.level) + ' above') + ' today\'s (' + fmt(sea.level) + ' asl). ' +
      'On the map, blue is everything lower than that, including low ground inland the sea might not reach. ' +
      (sea.min < 0 ? 'This river ends ' + fmt(-sea.min) + ' below sea level, in a closed basin: the slider starts there, dry. ' : '') +
      'The slider goes to ' + fmt(+sl.max) + ', above the highest ground along this river.');
    // At the starting level nothing is shaded: the map's elevation tiles (mostly SRTM) and
    // the river's own lowest point (Copernicus, on the river line) don't agree to the metre,
    // and ground beside the river can be lower still (the flats of Chott Melrhir), which
    // would show as sea before you had raised it.
    seaShow();
    if (sea.layer) sea.layer.updateStyleVariables({ level: sea.level });
    if (!D) return;
    cancelAnimationFrame(sea.raf);
    var draw = function () { drawProfile(); };
    if (now) draw(); else sea.raf = requestAnimationFrame(draw);
  }
  // A closed profile (or a feature without one) takes the sea back to today's level, so the
  // next river or stream doesn't open with the last one's.
  function seaReset() {
    sea.set = false; sea.level = 0; sea.min = 0;
    if (sea.layer) sea.layer.updateStyleVariables({ level: 0 });
    seaShow();
  }
  // From the river's floor up; + can go past the slider's top (the slider then grows with it).
  function setSea(v) { sea.set = true; sea.level = Math.max(sea.min, Math.min(C.SEA_MAX, v)); seaApply(); }
  (function () {
    var sl = document.getElementById('wgp-sea');
    sl.addEventListener('input', function () { setSea(+sl.value); });
    // − / +: 10 m (Shift: 1 m), or 10 / 1 ft in feet; held down, they repeat
    [['wgp-sea-dn', -1], ['wgp-sea-up', 1]].forEach(function (b) {
      var btn = document.getElementById(b[0]), hold = 0, rep = 0;
      var step1 = function (ev) { setSea(sea.level + b[1] * (ev.shiftKey ? 1 : 10) * (ft ? 0.3048 : 1)); };
      var stop = function () { clearTimeout(hold); clearInterval(rep); };
      btn.addEventListener('pointerdown', function (ev) {
        step1(ev); stop();
        hold = setTimeout(function () { rep = setInterval(function () { step1(ev); }, 90); }, 400);
      });
      ['pointerup', 'pointerleave', 'pointercancel'].forEach(function (e) { btn.addEventListener(e, stop); });
      btn.addEventListener('click', function (ev) { if (ev.detail === 0) step1(ev); });   // the keyboard (Enter / Space)
    });
    // ↑ / ↓: the same steps as − / + (Shift: 1). On the slider itself too (its own arrows
    // would move it by its 0.1 m step); elsewhere while a river is open, but not in a text
    // box, a menu or the map (its arrows pan it).
    var seaKey = function (ev) {
      var d = { ArrowUp: 1, ArrowDown: -1, ArrowRight: 1, ArrowLeft: -1 }[ev.key];
      if (!d || ev.metaKey || ev.ctrlKey || ev.altKey) return false;
      ev.preventDefault(); setSea(sea.level + d * (ev.shiftKey ? 1 : 10) * (ft ? 0.3048 : 1)); return true;
    };
    sl.addEventListener('keydown', seaKey);
    document.addEventListener('keydown', function (ev) {
      if (!D || !root.classList.contains('open') || (ev.key !== 'ArrowUp' && ev.key !== 'ArrowDown')) return;
      var t = ev.target;
      if (t && (/^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName) || t.isContentEditable || (t.closest && t.closest('.ol-viewport')))) return;
      seaKey(ev);
    });
    var q = C.parseLink(location.search).sea;
    if (q != null) { sea.level = q; sea.set = true; sea.top0 = q; }
    seaApply(true);
  })();

  // ------------------------------------------------------------ drawing
  // Two layouts, to compare (A/B, the toggle in the legend row; &ab= in a link):
  //   A  one chart, two y axes: the relative elevation as bars (left axis) and the river's
  //      elevation as a line (right axis), as the dataset's own site draws them;
  //   B  two charts side by side (stacked on a phone): the river's elevation (a line, the
  //      transverse segments shaded) and the relative elevation (bars). One zoom, one crosshair.
  var AB = (function () {
    var q = new URLSearchParams(location.search).get('ab');
    if (q === 'a' || q === 'b') return q;
    try { var v = localStorage.getItem('wgp-ab'); if (v === 'a' || v === 'b') return v; } catch (e) {}
    return 'b';
  })();
  var BARS = [];      // the open river's relative elevation per segment (wgp-core relBars)
  var REL = null;     // layout B: the relative-elevation chart's geometry (see drawRel)
  function setAB(v) {
    AB = v; try { localStorage.setItem('wgp-ab', v); } catch (e) {}
    syncAB();
    if (D) requestAnimationFrame(function () { drawAll(); });
  }
  function syncAB() {
    root.classList.toggle('ab-a', AB === 'a'); root.classList.toggle('ab-b', AB === 'b');
    document.querySelectorAll('#wgp-ab button').forEach(function (b) { b.classList.toggle('on', b.dataset.v === AB); b.setAttribute('aria-pressed', b.dataset.v === AB); });
    var t = document.getElementById('wgp-abtag');
    if (t) { t.textContent = AB.toUpperCase(); t.setAttribute('data-tip', AB === 'a' ? 'Layout A: one chart, two y axes' : 'Layout B: two charts side by side'); }
  }

  document.getElementById('wgp-ab').addEventListener('click', function (e) {
    var b = e.target.closest('button[data-v]'); if (b && b.dataset.v !== AB) setAB(b.dataset.v);
  });
  syncAB();

  function drawAll() { drawProfile(); legend(); }
  function barColor(b) { return b.tr ? BAR_TR : BAR_NOT; }
  function legend() {
    var reaches = D && D.td && D.td.reaches && D.td.reaches.length;
    var anyTr = BARS.some(function (b) { return b.tr === true && b.rel != null; }), anyNot = BARS.some(function (b) { return b.tr === false && b.rel != null; });
    var bar = function (c) { return '<i style="background:' + c + ';width:8px;height:11px;vertical-align:-2px"></i>'; };
    var REL_TIP = 'Relative elevation: the average elevation of a swath 20 km wide centred on the river, minus the river\'s elevation, per 10 km segment. ';
    document.getElementById('wgp-legend').innerHTML =
      '<span data-tip="The river\'s elevation from its source (left) to its mouth (right): the lowest ground within 90 m of the river, every 200 m or so, from the elevation data named under the chart. Smoothed so it never runs uphill (see Notes).' + (AB === 'a' ? ' Right axis.' : '') + '">' +
      '<i style="background:' + RIVER_BLUE + ';height:2.5px;vertical-align:3px"></i>River elevation</span>' +
      (reaches ? '<span data-tip="The stretch of the river the dataset identifies as a transverse drainage: where the river cuts across a ridge or mountain range instead of flowing around it. Its ID is above the chart.">' +
                 '<i style="background:' + TD_RED + ';height:3px;vertical-align:3px"></i>TD reach</span>' +
                 '<span data-tip="Where the dataset places the pour point into the transverse drainage. Approximate: it can be 10 km or more from where the river actually enters it."><i style="background:' + TD_RED + ';border-radius:50%;width:7px;height:7px;vertical-align:0"></i>Pour point (approx.)</span>' : '') +
      (AB === 'b' && anyTr ? '<span data-tip="The segments of the river the dataset classifies as transverse, shaded on the river\'s elevation."><i style="background:' + TD_RED + ';opacity:.22"></i>Transverse segment</span>' : '') +
      (anyTr ? '<span data-tip="' + REL_TIP + 'Red: segments the dataset classifies as transverse.' + (AB === 'a' ? ' Left axis.' : '') + '">' + bar(BAR_TR) + 'Transverse relative elev.</span>' : '') +
          (anyNot ? '<span data-tip="' + REL_TIP + 'Grey: segments the dataset classifies as not transverse.' + (AB === 'a' ? ' Left axis.' : '') + '">' + bar(BAR_NOT) + 'Non-transverse relative elev.</span>' : '') +
      (D && !hasBars() ? '<span class="none" data-tip="' + NO_REL + '.">No relative elevation (river under ~200 km)</span>' : '') +
      '<span data-tip="The sea at the level set with the Sea level slider (0 m: today\'s sea level). Wherever the river is lower than that, it would be under the sea.">' +
      '<i style="background:' + SEA_FILL + '"></i>Sea at the chosen level</span>' + labLegend() +
      (riseOn() ? '<span data-tip="Lab: water the chosen height above the river all along it (its bed\'s lowest point within ±0.5 km)"><i style="background:' + RISE_FILL + ';opacity:.6"></i>Water above the river</span>' : '');
  }

  var X, Y, M = { l: 56, r: 24, t: 12, b: 20 }, W, H, i0, i1;
  // Hover (over either chart, or the river on the map) = crosshair in each chart, the info card
  // and the map's dot; drag = zoom both to that stretch; double-click = the whole river.
  var hov = null;
  function sAt(px) { return view[0] + (px - M.l) / (W - M.l - M.r) * (view[1] - view[0]); }
  // the elevation chart as a pane (the relative chart is one too: REL)
  function elevPane() { return { svg: document.getElementById('wgp-prof'), l: M.l, r: M.r, w: W, X: X, sAt: sAt }; }
  function hoverLayer(svg, base) {
    hov = { cross: el('line', { y1: M.t, y2: base, stroke: '#191919', visibility: 'hidden' }, svg),
            dot: el('circle', { r: 4, fill: RIVER_BLUE, stroke: '#fff', 'stroke-width': 2, visibility: 'hidden' }, svg) };
    interact(elevPane(), M.t, base);
  }
  function tipAt(i) {
    var b = D.bed[i], dd = b == null ? null : sea.level - b, s = D.s_km[i];
    var bar = C.relAt(BARS, s), reach = C.reachAt(D.td, s);
    var span = view[1] - view[0], pp = D.td && (D.td.reaches || []).find(function (r) { return r.pp != null && Math.abs(r.pp - s) <= span / 150; });
    return '<b>km ' + s.toFixed(1) + '</b> from the source<br><span class="k">River elevation</span> ' + fmt(b) + ' asl' +
      (dd == null ? '' : '<br>' + (dd > 0 ? '<span class="k">Under the sea by</span> ' + fmt(dd) : '<span class="k">Above the sea by</span> ' + fmt(-dd))) +
      (bar && bar.rel != null ? '<br><span class="k">Relative elevation</span> ' + (bar.rel >= 0 ? '+' : '−') + fmt(Math.abs(bar.rel)) +
        '<br><span class="k">Segment ' + bar.k + '</span> ' + (bar.tr ? '<b style="color:' + TD_RED + '">transverse</b>' : 'not transverse') : '') +
      (reach ? '<br><span class="k">TD</span> ' + esc(C.tdName(reach.id)) : '') +
      (pp ? '<br><b style="color:' + TD_RED + '">Pour point (approx.)</b> of TD ' + esc(C.tdName(pp.id)) : '') + labTip(i) +
      (riseOn() && rise.base[i] != null ? '<br><span class="k">Water above the river</span> ' + fmt(rise.base[i] + rise.h) + ' asl' : '');
  }
  // The readout at station i: the crosshair in each chart, the dot on the river line, the card
  // beside the crosshair in `pane` (where the pointer is; the elevation chart for the map).
  var hovAt = null;   // the readout shown: {i, rel: on the relative chart}, put back after a redraw
  function showAt(i, pane) {
    if (!hov || !D) return;
    pane = pane || elevPane();
    hovAt = { i: i, rel: pane.svg.id === 'wgp-rel' };
    var S = D.s_km, xx = X(S[i]), tip = document.getElementById('wgp-tip');
    hov.cross.setAttribute('x1', xx); hov.cross.setAttribute('x2', xx); hov.cross.setAttribute('visibility', 'visible');
    if (D.bed[i] != null) { hov.dot.setAttribute('cx', xx); hov.dot.setAttribute('cy', Y(D.bed[i])); hov.dot.setAttribute('visibility', 'visible'); }
    else hov.dot.setAttribute('visibility', 'hidden');
    if (REL) { var rx = REL.X(S[i]); REL.cross.setAttribute('x1', rx); REL.cross.setAttribute('x2', rx); REL.cross.setAttribute('visibility', 'visible'); }
    tip.innerHTML = tipAt(i);
    tip.style.display = 'block';
    var px = pane.X(S[i]), cr = pane.svg.getBoundingClientRect(), pr = (tip.offsetParent || root).getBoundingClientRect();
    var tw = tip.offsetWidth, gap = 16, xR = px + gap, xL = px - gap - tw;
    tip.style.left = (cr.left - pr.left + Math.max(0, xR + tw <= pane.w ? xR : xL)) + 'px';
    tip.style.top = (cr.top - pr.top + M.t + 24) + 'px';
    mapHover(i);
  }
  function hoverAt(px, pane) { pane = pane || elevPane(); showAt(nearestIdx(pane.sAt(px)), pane); }
  function hoverOff() {
    hovAt = null;
    if (!hov) return;
    [hov.cross, hov.dot].concat(REL ? [REL.cross] : []).forEach(function (c) { c.setAttribute('visibility', 'hidden'); });
    document.getElementById('wgp-tip').style.display = 'none';
    mapHover(restIdx());
  }
  function interact(pane, top, base) {
    var svg = pane.svg;
    var sel = el('rect', { y: top, height: Math.max(0, base - top), fill: '#666', 'fill-opacity': 0.12, visibility: 'hidden' }, svg);
    var hit = el('rect', { x: pane.l, y: top, width: Math.max(0, pane.w - pane.l - pane.r), height: Math.max(0, base - top), fill: 'transparent', style: 'cursor:zoom-in' }, svg);
    var drag = null;
    var pxOf = function (ev) { return ev.clientX - svg.getBoundingClientRect().left; };
    hit.addEventListener('mousemove', function (ev) {
      var px = pxOf(ev);
      if (hov) hoverAt(px, pane);
      if (drag != null) { var a = Math.min(drag, px), b = Math.max(drag, px); sel.setAttribute('x', a); sel.setAttribute('width', b - a); sel.setAttribute('visibility', 'visible'); }
    });
    hit.addEventListener('mouseleave', function () { if (hov) hoverOff(); });
    hit.addEventListener('mousedown', function (ev) { drag = pxOf(ev); ev.preventDefault(); });
    hit.addEventListener('mouseup', function (ev) {
      var px = pxOf(ev);
      if (drag != null && Math.abs(px - drag) > 8) { view = [pane.sAt(Math.min(drag, px)), pane.sAt(Math.max(drag, px))]; drawProfile(); fitMap(); }
      else if (drag != null && labOn() && svg.id === 'wgp-prof') {
        // lab: plug the river here, after a short wait (plugging redraws the chart, which
        // would swallow the second click of a double-click: the whole river)
        var s0 = pane.sAt(px); clearTimeout(plugTimer); plugTimer = setTimeout(function () { labPlugAt(s0); }, 250);
      }
      drag = null;
    });
    hit.addEventListener('dblclick', function () { clearTimeout(plugTimer); zoomOut(); });
  }
  // A finger on the profile: touch or slide = the readout there (it stays when you lift the
  // finger, until you touch elsewhere); two fingers = zoom (pinch); double-tap = the whole
  // river; in the lab, a tap plugs the river there. On the svg, not the chart's hit area:
  // the chart is redrawn while pinching. preventDefault on pointerdown keeps the browser's
  // emulated mouse events (the mouse's drag-to-zoom, hover tips) out of it.
  (function () {
    var svg = document.getElementById('wgp-prof'), pts = {}, pinch = null, tap = null, lastTap = 0, raf = 0;
    var pxOf = function (ev) { return ev.clientX - svg.getBoundingClientRect().left; };
    var inPlot = function (px) { return px >= M.l - 4 && px <= W - M.r + 4; };
    var ids = function () { return Object.keys(pts); };
    svg.addEventListener('pointerdown', function (ev) {
      if (ev.pointerType === 'mouse' || !D || !hov) return;
      var px = pxOf(ev); if (!ids().length && !inPlot(px)) return;
      ev.preventDefault();
      try { svg.setPointerCapture(ev.pointerId); } catch (e) {}
      pts[ev.pointerId] = px;
      if (ids().length === 2) {
        var a = pts[ids()[0]], b = pts[ids()[1]];
        pinch = { d0: Math.max(20, Math.abs(a - b)), v0: view.slice(), s: sAt((a + b) / 2) }; tap = null;
        hoverOff(); return;
      }
      tap = { px: px, t: Date.now() };
      hoverAt(Math.max(M.l, Math.min(W - M.r, px)));
    });
    svg.addEventListener('pointermove', function (ev) {
      if (ev.pointerType === 'mouse' || !(ev.pointerId in pts) || !D) return;
      var px = pxOf(ev); pts[ev.pointerId] = px;
      if (pinch) {
        if (ids().length < 2) return;
        var a = pts[ids()[0]], b = pts[ids()[1]], mid = (a + b) / 2;
        var S = D.s_km, lo = S[0], hi = S[S.length - 1];
        var span = Math.max(0.5, Math.min(hi - lo, (pinch.v0[1] - pinch.v0[0]) * pinch.d0 / Math.max(20, Math.abs(a - b))));
        var f = (mid - M.l) / Math.max(1, W - M.l - M.r), v0 = pinch.s - f * span;   // the spot under the fingers stays there
        v0 = Math.max(lo, Math.min(hi - span, v0));
        view = [v0, v0 + span];
        cancelAnimationFrame(raf); raf = requestAnimationFrame(function () { drawProfile(); });
        return;
      }
      if (tap && Math.abs(px - tap.px) > 10) tap = null;
      if (hov) hoverAt(Math.max(M.l, Math.min(W - M.r, px)));
    });
    var up = function (ev) {
      if (ev.pointerType === 'mouse' || !(ev.pointerId in pts)) return;
      var px = pts[ev.pointerId]; delete pts[ev.pointerId];
      if (pinch) { if (!ids().length) { pinch = null; fitMap(); } return; }   // the last finger of a pinch is no tap
      if (ev.type === 'pointerup' && tap && Date.now() - tap.t < 350) {
        var now = Date.now();
        if (now - lastTap < 350) { lastTap = 0; clearTimeout(plugTimer); zoomOut(); tap = null; return; }
        lastTap = now;
        if (labOn()) { var s0 = sAt(px); clearTimeout(plugTimer); plugTimer = setTimeout(function () { labPlugAt(s0); }, 360); }
      }
      tap = null;
    };
    svg.addEventListener('pointerup', up); svg.addEventListener('pointercancel', up);
    // touching anywhere else puts the readout away
    document.addEventListener('pointerdown', function (ev) {
      if (ev.pointerType !== 'mouse' && hov && !svg.contains(ev.target) && !ev.target.closest('#wgp-rel') && document.getElementById('wgp-tip').style.display === 'block') hoverOff();
    }, true);
  })();
  // The zoom buttons, and the hint: how to zoom while the whole river shows, how to get back once zoomed.
  function setZoomOut(full) {
    document.getElementById('wgp-zout').disabled = full;
    document.getElementById('wgp-zall').disabled = full;
    var touch = isTouch() && !matchMedia('(hover: hover)').matches;
    document.getElementById('wgp-zhint').textContent = full ? (touch ? 'Pinch the chart to zoom' : 'Drag over the chart to zoom')
      : (touch ? 'Double-tap: whole river' : 'Double-click: whole river');
  }
  // The relative elevation's range in view (m), 0 always in it: [lo, hi].
  function hasBars() { return BARS.some(function (b) { return b.rel != null; }); }
  function relRange() {
    var lo = 0, hi = 0;
    BARS.forEach(function (b) { if (b.rel != null && b.to >= view[0] && b.from <= view[1]) { lo = Math.min(lo, b.rel); hi = Math.max(hi, b.rel); } });
    if (hi - lo < 10) hi = lo + 10;
    var pad = (hi - lo) * 0.07; return [lo < 0 ? lo - pad : 0, hi + pad];
  }
  // The bars in view, into g, on x(s) and y(m): a bar from 0 to its value, a pixel apart when there's room.
  function drawBars(g, x, y) {
    var y0 = y(0);
    BARS.forEach(function (b) {
      if (b.rel == null || b.to < view[0] || b.from > view[1]) return;
      var a = x(b.from), w = x(b.to) - a, gap = w > 4 ? 1 : 0, yv = y(b.rel);
      el('rect', { class: 'wgp-bar' + (b.tr === true ? ' tr' : ''), x: (a + gap / 2).toFixed(1), width: Math.max(0.8, w - gap).toFixed(1),
        y: Math.min(y0, yv).toFixed(1), height: Math.max(0.5, Math.abs(yv - y0)).toFixed(1), fill: barColor(b) }, g);
    });
  }
  // An axis title along the chart's side (rotated), at x, centred between top and base.
  function axisTitle(svg, x, top, base, text, color) {
    var cy = (top + base) / 2;
    el('text', { class: 'wgp-axt', x: x, y: cy, 'text-anchor': 'middle', transform: 'rotate(-90 ' + x + ' ' + cy + ')', style: color ? 'fill:' + color : '' }, svg).textContent = text;
  }

  function drawProfile() {
    var svg = document.getElementById('wgp-prof'), rsv = document.getElementById('wgp-rel'); svg.innerHTML = ''; rsv.innerHTML = ''; REL = null;
    W = svg.clientWidth; H = svg.clientHeight; if (W < 50 || H < 50 || !D) return;
    var A = AB === 'a' && hasBars(), unit = ft ? 'ft' : 'm';   // A without bars: just the river's axis
    M.l = isPhone() ? 62 : 72; M.r = A ? (isPhone() ? 62 : 72) : (isPhone() ? 12 : 20);   // room for the axis titles, clear of the edges
    var S = D.s_km, BED = D.bed;
    i0 = Math.max(0, nearestIdx(view[0]) - 1); i1 = Math.min(S.length - 1, nearestIdx(view[1]) + 1);
    var lo = Infinity, hi = -Infinity;
    for (var i = i0; i <= i1; i++) if (BED[i] != null) { lo = Math.min(lo, BED[i]); hi = Math.max(hi, BED[i]); }
    if (!isFinite(lo)) { lo = 0; hi = 10; }
    hi = Math.max(hi, sea.level, labTop(), riseTop());
    var pad = (hi - lo) * 0.07 || 10; lo -= pad; hi += pad;
    // The two axes share one zero line (the relative elevation's 0, the river's sea level), as
    // on the dataset's own site: in A on the one chart, in B across the two side by side (stacked
    // on a phone, each keeps its own). The river's axis reaches down to 0 m, and whichever axis
    // has less room below its zero gets more, so both zeros sit at the same height.
    var RR = relRange(), align = A || !isPhone();
    if (align) {
      lo = Math.min(lo, 0); hi = Math.max(hi, 1);
      var fr = -lo / (hi - lo), fb = -RR[0] / (RR[1] - RR[0]), f = Math.max(fr, fb);
      if (fr < f) lo = -f * hi / (1 - f);
      if (fb < f) RR[0] = -f * RR[1] / (1 - f);
    }
    X = function (s) { return M.l + (s - view[0]) / (view[1] - view[0]) * (W - M.l - M.r); };
    // the TD reaches' IDs, above the chart (up to 3 rows; the top margin grows to fit them)
    var REACHES = (D.td && D.td.reaches) || [], LROW = 12;
    var meas = el('text', { class: 'wgp-tdl', visibility: 'hidden' }, svg);
    var width = function (t) { meas.textContent = t; return meas.getComputedTextLength(); };
    var LABELS = C.placeLabels(REACHES.filter(function (r) { return r.to >= view[0] && r.from <= view[1]; }).map(function (r) {
      var name = C.tdName(r.id), last = name.split('-').pop().trim();
      return { x: X((Math.max(r.from, view[0]) + Math.min(r.to, view[1])) / 2), full: name, short: 'TD ' + last, r: r };
    }), width, H < 150 ? 1 : H < 220 ? 2 : 3, 8, M.l, W - M.r);   // fewer rows on a short chart
    meas.remove();
    M.t = 12 + (LABELS.length ? (1 + Math.max.apply(null, LABELS.map(function (l) { return l.row; }))) * LROW : 0);
    LABELS.forEach(function (l) {
      var r = l.item.r;
      el('text', { class: 'wgp-tdl', x: l.x, y: M.t - 4 - l.row * LROW,
        'data-tip': 'TD ' + C.tdName(r.id) + ': km ' + Math.round(r.from).toLocaleString() + '–' + Math.round(r.to).toLocaleString() +
          ' from the source' + (r.pp != null ? ', pour point at about km ' + Math.round(r.pp).toLocaleString() : '') }, svg).textContent = l.text;
    });
    Y = function (v) { return M.t + (1 - (v - lo) / (hi - lo)) * (H - M.t - M.b); };
    var base = H - M.b;
    // y axes: B, the river's on the left; A, the relative elevation's on the left (with the grid)
    // and the river's on the right, in its colour
    var g = el('g', { class: 'grid' }, svg);
    var YR = A ? function (v) { return M.t + (1 - (v - RR[0]) / (RR[1] - RR[0])) * (H - M.t - M.b); } : null;
    niceTicks(conv(A ? RR[0] : lo), conv(A ? RR[1] : hi), 5).forEach(function (t) {
      var yy = A ? YR(ft ? t / 3.28084 : t) : Y(ft ? t / 3.28084 : t);
      el('line', { x1: M.l, x2: W - M.r, y1: yy, y2: yy }, g);
      el('text', { x: M.l - 6, y: yy + 4, 'text-anchor': 'end' }, svg).textContent = t.toLocaleString();
    });
    if (A) niceTicks(conv(lo), conv(hi), 5).forEach(function (t) {
      el('text', { class: 'wgp-rax', x: W - M.r + 6, y: Y(ft ? t / 3.28084 : t) + 4, 'text-anchor': 'start' }, svg).textContent = t.toLocaleString();
    });
    axisTitle(svg, 25, M.t, base, A ? 'Relative elevation (' + unit + ')' : 'River elevation (' + unit + ' asl)');
    if (A) axisTitle(svg, W - 15, M.t, base, 'River elevation (' + unit + ' asl)', RIVER_BLUE);
    var kx = ft ? 0.621371 : 1;
    niceTicks(view[0] * kx, view[1] * kx, Math.max(2, Math.min(8, Math.floor((W - M.l - M.r) / 75)))).forEach(function (t) { el('text', { x: X(t / kx), y: H - 5, 'text-anchor': 'middle' }, svg).textContent = t.toLocaleString() + (ft ? ' mi' : ' km'); });
    var defs = el('defs', {}, svg), cp = el('clipPath', { id: 'wgp-clip' }, defs);
    el('rect', { x: M.l, y: 0, width: Math.max(0, W - M.l - M.r), height: H }, cp);
    var plot = el('g', { 'clip-path': 'url(#wgp-clip)' }, svg);
    labBand(plot, base);
    if (A) {
      // the relative elevation's bars behind the river (its zero line where it is in range)
      drawBars(el('g', {}, plot), X, YR);
      if (RR[0] < 0) el('line', { x1: M.l, x2: W - M.r, y1: YR(0), y2: YR(0), stroke: '#999', 'stroke-width': 0.8 }, plot);
    } else {
      // the transverse segments, shaded behind the river
      BARS.forEach(function (b) {
        if (b.tr !== true || b.to < view[0] || b.from > view[1]) return;
        var a = X(b.from); el('rect', { class: 'wgp-trband', x: a, width: Math.max(1, X(b.to) - a), y: M.t, height: Math.max(0, base - M.t), fill: TD_RED, 'fill-opacity': 0.14 }, plot);
      });
    }
    // the river between stations a and b, as a line
    var bedPath = function (a, b) { var d = ''; for (var j = a; j <= b; j++) if (BED[j] != null) d += (d ? 'L' : 'M') + X(S[j]).toFixed(1) + ',' + Y(BED[j]).toFixed(1); return d; };
    var bedD = bedPath(i0, i1);
    // each TD reach in view: its stations (at least two, so a short one shows)
    var reachIdx = REACHES.filter(function (r) { return r.to >= view[0] && r.from <= view[1]; }).map(function (r) {
      var a = nearestIdx(Math.max(r.from, view[0])), b = nearestIdx(Math.min(r.to, view[1]));
      if (b <= a) { a = Math.max(i0, a - 1); b = Math.min(i1, a + 2); }
      return [a, b];
    });

    // the sea: from the river up to the chosen level, wherever the river is below it
    var yl = Y(sea.level), wd = 'M' + X(S[i0]).toFixed(1) + ',' + yl.toFixed(1) + 'L' + X(S[i1]).toFixed(1) + ',' + yl.toFixed(1);
    for (i = i1; i >= i0; i--) if (BED[i] != null) wd += 'L' + X(S[i]).toFixed(1) + ',' + Y(Math.min(BED[i], sea.level)).toFixed(1);
    var under = false; for (i = i0; i <= i1; i++) if (BED[i] != null && BED[i] < sea.level) { under = true; break; }
    if (under) el('path', { class: 'wgp-sea', d: wd + 'Z', fill: SEA_FILL, 'fill-opacity': 0.55 }, plot);   // none while nothing is under
    el('line', { x1: M.l, x2: W - M.r, y1: yl, y2: yl, stroke: SEA_LINE, 'stroke-width': 1.5 }, plot);
    el('text', { x: W - M.r - 4, y: yl - 4, 'text-anchor': 'end', style: 'fill:' + SEA_LINE + ';font-weight:600' }, svg).textContent = 'sea level ' + fmt(sea.level) + ' asl';
    riseProfile(plot, S, i0, i1);
    // the river's line, and over it each TD reach in red with a white halo (over the sea, so a
    // raised sea doesn't hide them)
    if (bedD) {
      el('path', { d: bedD, fill: 'none', stroke: '#fff', 'stroke-width': 3.5, 'stroke-linejoin': 'round', 'stroke-opacity': 0.8 }, plot);
      el('path', { class: 'wgp-river', d: bedD, fill: 'none', stroke: RIVER_BLUE, 'stroke-width': 1.8, 'stroke-linejoin': 'round' }, plot);
    }
    reachIdx.forEach(function (ab) {
      var d = bedPath(ab[0], ab[1]); if (!d) return;
      el('path', { d: d, fill: 'none', stroke: '#fff', 'stroke-width': 5.5, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, plot);
      el('path', { class: 'wgp-reach', d: d, fill: 'none', stroke: TD_RED, 'stroke-width': 2.6, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, plot);
    });
    // the pour points: small solid red dots on the river (the chosen one larger, ringed)
    REACHES.forEach(function (r) {
      if (r.pp == null || r.pp < view[0] || r.pp > view[1]) return;
      var b0 = BED[nearestIdx(r.pp)]; if (b0 == null) return;
      var on = ppSel && ppSel.kind === 'pp' && ppSel.r.id === r.id;
      if (on) el('circle', { cx: X(r.pp), cy: Y(b0), r: 7.5, fill: 'none', stroke: '#191919', 'stroke-width': 1.2 }, plot);
      el('circle', { class: 'wgp-pp' + (on ? ' on' : ''), cx: X(r.pp), cy: Y(b0), r: on ? 5 : 3.8, fill: TD_RED, stroke: '#fff', 'stroke-width': 1.2 }, plot);
    });
    setZoomOut(view[0] <= S[0] + 1e-6 && view[1] >= S[S.length - 1] - 1e-6);
    hoverLayer(svg, base);
    labMarks(svg);
    if (!A) drawRel(rsv, align ? RR : null);
    if (hovAt && hovAt.i < S.length && document.getElementById('wgp-tip').style.display === 'block') showAt(hovAt.i, hovAt.rel && REL ? REL : null);
  }
  // Layout B's second chart: the relative elevation as bars, on the same stretch (and the same
  // top margin, so the two line up).
  function drawRel(svg, rr) {   // rr: the relative axis's range, set by drawProfile to line up the zeros
    var w = svg.clientWidth, h = svg.clientHeight; if (w < 50 || h < 50 || !D) return;
    var m = { l: isPhone() ? 62 : 72, r: isPhone() ? 12 : 20, t: M.t, b: M.b }, base = h - m.b, unit = ft ? 'ft' : 'm';
    var x = function (s) { return m.l + (s - view[0]) / (view[1] - view[0]) * (w - m.l - m.r); };
    var RR = rr || relRange(), y = function (v) { return m.t + (1 - (v - RR[0]) / (RR[1] - RR[0])) * (base - m.t); };
    var g = el('g', { class: 'grid' }, svg);
    niceTicks(conv(RR[0]), conv(RR[1]), 5).forEach(function (t) {
      var yy = y(ft ? t / 3.28084 : t);
      el('line', { x1: m.l, x2: w - m.r, y1: yy, y2: yy }, g);
      el('text', { x: m.l - 6, y: yy + 4, 'text-anchor': 'end' }, svg).textContent = t.toLocaleString();
    });
    axisTitle(svg, 25, m.t, base, 'Relative elevation (' + unit + ')');
    var kx = ft ? 0.621371 : 1;
    niceTicks(view[0] * kx, view[1] * kx, Math.max(2, Math.min(8, Math.floor((w - m.l - m.r) / 75)))).forEach(function (t) { el('text', { x: x(t / kx), y: h - 5, 'text-anchor': 'middle' }, svg).textContent = t.toLocaleString() + (ft ? ' mi' : ' km'); });
    var defs = el('defs', {}, svg), cp = el('clipPath', { id: 'wgp-rclip' }, defs);
    el('rect', { x: m.l, y: 0, width: Math.max(0, w - m.l - m.r), height: h }, cp);
    var plot = el('g', { 'clip-path': 'url(#wgp-rclip)' }, svg);
    drawBars(plot, x, y);
    if (RR[0] < 0) el('line', { x1: m.l, x2: w - m.r, y1: y(0), y2: y(0), stroke: '#999', 'stroke-width': 0.8 }, plot);
    if (!hasBars())
      el('text', { class: 'wgp-norel', x: (m.l + w - m.r) / 2, y: (m.t + base) / 2, 'text-anchor': 'middle' }, svg).textContent = NO_REL;
    REL = { svg: svg, l: m.l, r: m.r, w: w, X: x, sAt: function (px) { return view[0] + (px - m.l) / (w - m.l - m.r) * (view[1] - view[0]); },
            cross: el('line', { y1: m.t, y2: base, stroke: '#191919', visibility: 'hidden' }, svg) };
    interact(REL, m.t, base);
  }

  // The map's dot rests here when the mouse isn't over the chart: the pour point ← / → went
  // to, while it is in view; else the middle of the stretch shown.
  function restIdx() {
    if (!D) return 0;
    return ppSel && ppSel.s >= view[0] && ppSel.s <= view[1] ? nearestIdx(ppSel.s) : nearestIdx((view[0] + view[1]) / 2);
  }

  // ------------------------------------------------------------ controls
  function seg(id, fn) {
    var s = document.getElementById(id);
    s.addEventListener('click', function (ev) {
      var b = ev.target.closest('button'); if (!b) return;
      s.querySelectorAll('button').forEach(function (x) { x.classList.toggle('on', x === b); });
      fn(b.dataset.v);
      if (D) { drawAll(); seaApply(true); setSub(); }
      if (rl.classList.contains('open')) renderList();
    });
  }
  seg('wgp-units', function (v) { ft = v === 'ft'; if (scaleBar) scaleBar.setUnits(ft ? 'imperial' : 'metric'); syncMenu(); });
  // ---- phones and touch screens. A phone (narrow, or a short touch screen in landscape)
  // gets the compact tray: the ⋯ menu and no legend unless asked.
  // Tablets keep the desktop layout; every touch screen gets the touch gestures.
  var legendOn = false;
  // The tab you chose (Details / Profile) is kept, across rivers, TDs and visits.
  // Until you choose one, everything opens on Profile.
  var tabChosen = (function () { try { var v = localStorage.getItem('wgp-tab'); return ['det', 'prof', 'notes'].indexOf(v) >= 0 ? v : null; } catch (e) { return null; } })();
  var curTab = tabChosen || 'prof';
  function syncMenu() {
    var on = function (id, v) { document.querySelectorAll('#' + id + ' button').forEach(function (b) { b.classList.toggle('on', b.dataset.v === v); }); };
    on('wgp-menu-units', ft ? 'ft' : 'm'); on('wgp-menu-key', legendOn ? '1' : '0'); on('wgp-menu-ab', AB);
    document.querySelectorAll('#wgp-tabs button').forEach(function (b) { b.classList.toggle('on', b.dataset.v === curTab); });
  }
  function layout() {
    var de = document.documentElement, was = de.classList.contains('wgp-phone');
    de.classList.toggle('wgp-phone', isPhone());
    de.classList.toggle('wgp-touch', isTouch());
    de.classList.toggle('wgp-land', window.innerWidth > window.innerHeight);
    // the tabs: in the header bar on a desktop, a row of their own under it on a phone
    var tabs = document.getElementById('wgp-tabs');
    if (isPhone()) { if (tabs.parentNode !== root) root.insertBefore(tabs, document.getElementById('wgp-pick')); }
    else if (tabs.parentNode === root) document.getElementById('wgp-td').insertAdjacentElement('afterend', tabs);
    root.classList.toggle('tab-prof', curTab === 'prof'); root.classList.toggle('tab-det', curTab === 'det'); root.classList.toggle('tab-notes', curTab === 'notes');
    root.classList.toggle('legend-on', legendOn);
    // a height dragged on one layout doesn't carry over to the other
    if (was !== isPhone() && trayH) { root.style.height = ''; trayH = null; }
    if (was !== isPhone() && rl.classList.contains('open')) showList(true);
    syncMenu(); hints(); syncSel(); fitDet();
    if (D) requestAnimationFrame(function () { drawAll(); seaApply(true); });
  }
  // How to read and zoom the profile, for a mouse or a finger.
  function hints() {
    var touch = isTouch() && !matchMedia('(hover: hover)').matches;
    var f = document.getElementById('wgp-foot');
    if (f && D) f.innerHTML = 'Elevation: ' + esc(D.dem) + '. River line: ' + (D.line === 'traced' ? 'the TD dataset\'s stream (' + esc(D.id) + '), traced along the valley floor' : 'the TD dataset\'s stream (' + esc(D.id) + ')') + '. ' +
      (D.bed_raw ? 'River bed: smoothed so it never runs uphill. ' : '') +
      (touch ? 'Touch the profile to read it, pinch it to zoom, double-tap for the whole river.'
             : 'Drag across the profile to zoom in, double-click for the whole river; ? for the keys.');
    var lf = rl && rl.querySelector('.foot');
    if (lf) lf.textContent = touch ? 'Tap a river to open it. ◀ ▶ in the profile step through this list.'
                                   : 'Click a river to open it. ◀ ▶ in the profile (or the [ ] keys) step through this list.';
  }
  (function () {
    var menu = document.getElementById('wgp-menu');
    document.getElementById('wgp-more').addEventListener('click', function (e) { e.stopPropagation(); syncMenu(); menu.classList.toggle('open'); });
    document.addEventListener('pointerdown', function (e) {
      if (menu.classList.contains('open') && !e.target.closest('#wgp-menu, #wgp-more')) menu.classList.remove('open');
    }, true);
    menu.addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return;
      var box = b.parentElement.id;
      if (b.dataset.act === 'share') { menu.classList.remove('open'); document.getElementById('wgp-share').click(); }
      else if (box === 'wgp-menu-units') { var u = document.querySelector('#wgp-units button[data-v=' + b.dataset.v + ']'); if (u) u.click(); }
      else if (box === 'wgp-menu-key') { legendOn = b.dataset.v === '1'; layout(); }
      else if (box === 'wgp-menu-ab') { setAB(b.dataset.v); syncMenu(); }
    });
    document.getElementById('wgp-tabs').addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return;
      curTab = tabChosen = b.dataset.v; try { localStorage.setItem('wgp-tab', curTab); } catch (x) {}
      layout(); if (curTab === 'det') renderDet();
    });
    document.getElementById('wgp-td').addEventListener('click', function () { if (D) selectTD(null); });
  })();
  // ---- tray layout: drag the top edge to resize (remembered)
  (function () {
    var KEY = 'wgp-layout', st = {};
    try { st = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) {}
    var save = function () { try { localStorage.setItem(KEY, JSON.stringify(st)); } catch (e) {} };
    // a height you set lasts while the tray is open: each river opened afresh (from the map, the
    // list or a closed tray) gets the full height, so its key shows (see trayFull)
    var drag = null, grip = document.getElementById('wgp-resize');
    // a phone's sheet: just the header (peek), the usual height (the layout's own, CSS), or
    // nearly the whole screen. Only a drag changes it: a tap on the handle does nothing (as
    // on an iPhone), since one is easily made by mistake next to the map.
    var stops = function () {
      var hd = root.querySelector('header').offsetHeight + 2, vh = window.innerHeight, was = root.style.height;
      root.style.height = ''; var usual = Math.round(root.getBoundingClientRect().height); root.style.height = was;
      return [hd, usual, Math.round(vh * 0.9)];
    };
    // A mouse: pointer events. A finger: touch events (iOS Safari keeps a pointer-event drag
    // of a finger less reliably), on the handle and, on a phone, on the tray's title too.
    var start = function (y) { drag = { y: y, h: root.getBoundingClientRect().height, t: Date.now(), last: y, min: isPhone() ? stops()[0] : TRAY_MIN }; };
    var move = function (y) {
      if (!drag) return;
      drag.last = y;
      root.style.height = Math.max(drag.min, Math.min(window.innerHeight * (isPhone() ? 0.9 : 0.85), drag.h + (drag.y - y))) + 'px';
    };
    grip.addEventListener('pointerdown', function (e) {
      if (e.pointerType === 'touch') return;
      start(e.clientY); e.preventDefault();
      try { grip.setPointerCapture(e.pointerId); } catch (x) {}
    });
    grip.addEventListener('pointermove', function (e) { if (e.pointerType !== 'touch') move(e.clientY); });
    var touchStart = function (e) {
      if (e.touches.length !== 1) return;
      if (e.currentTarget !== grip && !isPhone()) return;
      e.preventDefault(); start(e.touches[0].clientY); drag.title = e.currentTarget !== grip;
    };
    var touchMove = function (e) { if (drag && e.touches.length) { e.preventDefault(); move(e.touches[0].clientY); } };
    var touchEnd = function (e) { if (drag) { e.preventDefault(); end({ clientY: drag.last }); } };
    [grip, document.getElementById('wgp-title')].forEach(function (el) {
      el.addEventListener('touchstart', touchStart, { passive: false });
      el.addEventListener('touchmove', touchMove, { passive: false });
      el.addEventListener('touchend', touchEnd, { passive: false });
      el.addEventListener('touchcancel', touchEnd, { passive: false });
    });
    var end = function (e) {
      if (!drag) return;
      var h = root.getBoundingClientRect().height, moved = Math.abs(e.clientY - drag.y), d0 = drag; drag = null;
      if (moved < 6) { root.style.height = d0.h + 'px'; if (!trayH) root.style.height = ''; return; }   // a tap: nothing
      if (isPhone()) {
        // where you let go (down to near the header: just the header)
        var s = stops(), best = h;
        if (h < s[0] + 50) best = s[0];
        root.style.height = Math.round(best) + 'px'; trayH = Math.round(best);
        return;
      }
      st.h = trayH = Math.round(h); save();
    };
    grip.addEventListener('pointerup', function (e) { if (e.pointerType !== 'touch') end(e); });
    grip.addEventListener('pointercancel', function (e) { if (e.pointerType !== 'touch') end(e); });
  })();
  // ---- hover tips: one JavaScript tooltip instead of the browser's. Any element in the
  // tray or the river list with a title (or data-tip) gets it; the title is moved to
  // data-tip on first hover so the browser's own tooltip never shows.
  (function () {
    var tt = document.createElement('div'); tt.id = 'wgp-tt'; document.body.appendChild(tt);
    var cur = null, timer = 0, lastXY = [0, 0], shownAt = 0;
    var TIP_DELAY_MS = 120, TIP_WARM_MS = 500;   // the wait before a tip; none just after one was showing
    var scope = function (el) { return el && el.closest && el.closest('#wgp, #wgp-rl, #wgp-rl-open, .popup-actions'); };
    var place = function () {
      var x = lastXY[0] + 14, y = lastXY[1] + 18, w = tt.offsetWidth, h = tt.offsetHeight;
      if (x + w > window.innerWidth - 8) x = Math.max(8, lastXY[0] - w - 10);
      if (y + h > window.innerHeight - 8) y = Math.max(8, lastXY[1] - h - 12);
      tt.style.left = x + 'px'; tt.style.top = y + 'px';
    };
    var hide = function () { clearTimeout(timer); if (tt.style.display === 'block') shownAt = Date.now(); cur = null; tt.style.display = 'none'; };
    var touched = 0;   // a finger's tap also sends mouse events: no hover tips from those
    document.addEventListener('pointerdown', function (e) {
      if (e.pointerType === 'mouse') return;
      touched = Date.now();
      // a tap on a label (not a control: a tap there does its job) shows its tip, until the next touch
      var el = e.target && e.target.closest ? e.target.closest('[title], [data-tip]') : null;
      hide();
      if (!el || !scope(el) || (el.closest('button, a, input, select, label, .row') && !el.classList.contains('inf'))) return;
      if (el.hasAttribute('title')) { el.setAttribute('data-tip', el.getAttribute('title')); el.removeAttribute('title'); }
      if (!el.getAttribute('data-tip')) return;
      cur = el; lastXY = [e.clientX, e.clientY];
      tt.textContent = el.getAttribute('data-tip'); tt.style.display = 'block'; place();
    }, true);
    document.addEventListener('mouseover', function (e) {
      if (Date.now() - touched < 1500) return;
      var el = e.target && e.target.closest ? e.target.closest('[title], [data-tip]') : null;
      if (!el || !scope(el)) { if (cur && !(el && el === cur)) hide(); return; }
      if (el.hasAttribute('title')) { el.setAttribute('data-tip', el.getAttribute('title')); el.removeAttribute('title'); }
      if (el === cur) return;
      hide(); cur = el; lastXY = [e.clientX, e.clientY];
      var show = function () {
        if (cur !== el || !el.getAttribute('data-tip')) return;
        tt.textContent = el.getAttribute('data-tip'); tt.style.display = 'block'; place();
      };
      if (Date.now() - shownAt < TIP_WARM_MS) show(); else timer = setTimeout(show, TIP_DELAY_MS);
    });
    document.addEventListener('mousemove', function (e) { if (cur) { lastXY = [e.clientX, e.clientY]; if (tt.style.display === 'block') place(); } });
    document.addEventListener('mouseout', function (e) { if (Date.now() - touched < 1500) return; if (cur && (!e.relatedTarget || !cur.contains(e.relatedTarget))) hide(); });
    document.addEventListener('mousedown', function () { if (Date.now() - touched >= 1500) hide(); }, true);
    document.addEventListener('keydown', hide, true);
  })();
  var scaleBar = null;
  (function () {
    var el2 = document.createElement('div'); el2.id = 'wgp-scale'; root.appendChild(el2);
    var tries = 0, t = setInterval(function () {   // the page creates the map after this script
      if (typeof map === 'undefined' || !map.addControl) { if (++tries > 100) clearInterval(t); return; }
      clearInterval(t);
      scaleBar = new ol.control.ScaleLine({ target: el2, units: 'metric', minWidth: 90 });
      map.addControl(scaleBar);
    }, 200);
  })();
  document.getElementById('wgp-close').onclick = function () { close(); };
  // ---- ? : the keys and mouse tips (⌨ ? in the tray's header)
  var keysPanel = document.createElement('div'); keysPanel.id = 'wgp-keys';
  keysPanel.innerHTML = '<div class="box" role="dialog" aria-label="Keyboard shortcuts"><div class="hd"><b>Keys and mouse</b><button aria-label="Close">✖</button></div>' +
    '<table>' +
    '<tr><td colspan="2"><h4>Rivers</h4></td></tr>' +
    '<tr><td><kbd>]</kbd> or <kbd>N</kbd></td><td>Next river in the list</td></tr>' +
    '<tr><td><kbd>[</kbd> or <kbd>P</kbd></td><td>Previous river in the list</td></tr>' +
    '<tr><td><kbd>Esc</kbd></td><td>Close the profile</td></tr>' +
    '<tr><td><kbd>/</kbd></td><td>Search the map</td></tr>' +
    '<tr><td><kbd>?</kbd></td><td>This list</td></tr>' +
    '<tr><td><kbd>←</kbd> <kbd>→</kbd></td><td>The next pour point upstream / downstream (in the lab view, also the discovered ones)</td></tr>' +
    '<tr><td colspan="2"><h4>Sea level</h4></td></tr>' +
    '<tr><td><kbd>↑</kbd> <kbd>↓</kbd></td><td>Raise / lower by 10 m (10 ft in feet)</td></tr>' +
    '<tr><td><kbd>Shift</kbd> + <kbd>↑</kbd> <kbd>↓</kbd></td><td>By 1</td></tr>' +
    '<tr><td colspan="2"><h4>Profile</h4></td></tr>' +
    '<tr><td>Drag across it</td><td>Zoom in to that stretch</td></tr>' +
    '<tr><td>Double-click</td><td>The whole river</td></tr>' +
    '<tr><td>Hover</td><td>Heights there, and the spot on the map</td></tr>' +
    '<tr><td>Drag the tray\'s top edge</td><td>Make the tray taller or shorter</td></tr></table></div>';
  document.body.appendChild(keysPanel);
  function keysShow(on) { keysPanel.classList.toggle('open', on); }
  keysPanel.addEventListener('click', function (e) { if (e.target === keysPanel || e.target.closest('.hd button')) keysShow(false); });
  document.getElementById('wgp-keysbtn').onclick = function () { keysShow(true); };
  document.addEventListener('keydown', function (e) {   // first (capture): Esc closes this, not the tray
    if (keysPanel.classList.contains('open') && (e.key === 'Escape' || e.key === '?')) { e.preventDefault(); e.stopImmediatePropagation(); keysShow(false); return; }
    if (e.key !== '?' || e.metaKey || e.ctrlKey || e.altKey || (e.target && /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName))) return;
    if (!root.classList.contains('open') && !rl.classList.contains('open')) return;
    e.preventDefault(); keysShow(true);
  }, true);
  function zoomOut() { if (!D) return; view = [D.s_km[0], D.s_km[D.s_km.length - 1]]; drawProfile(); fitMap(); }
  document.querySelectorAll('.wgp-zoomout').forEach(function (b) { b.onclick = zoomOut; });
  // 🔍+ / 🔍−: twice / half as close, around the middle of the stretch shown (kept within the river)
  function zoomBy(f) {
    if (!D) return;
    var a = D.s_km[0], b = D.s_km[D.s_km.length - 1], c = (view[0] + view[1]) / 2, half = Math.max(0.5, (view[1] - view[0]) * f / 2);
    if (2 * half >= b - a) { view = [a, b]; }
    else { var lo = Math.max(a, Math.min(b - 2 * half, c - half)); view = [lo, lo + 2 * half]; }
    drawProfile(); fitMap();
  }
  document.getElementById('wgp-zin').onclick = function () { zoomBy(0.5); };
  document.getElementById('wgp-zout').onclick = function () { zoomBy(2); };
  // Redraw whenever the tray's size settles or changes (first open, window resize).
  var rafId = 0;
  new ResizeObserver(function () {
    cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(function () { if (D) drawAll(); });
  }).observe(document.getElementById('wgp-prof'));
  // When the tray is too short for the profile (at least 120 px), the legend goes.
  (function () {
    var main = root.querySelector('.main'), prof = root.querySelector('.panes'), LEGEND = 22;   // the chart(s)
    new ResizeObserver(function () {
      if (!root.classList.contains('open')) return;
      var tighter = root.classList.contains('tighter');
      var need = main.scrollHeight - prof.getBoundingClientRect().height + 120 + (tighter ? LEGEND : 0);   // with a 120 px profile
      root.classList.toggle('tighter', need > main.clientHeight + 2);
    }).observe(main);
  })();
  document.addEventListener('keydown', function (e) {   // Esc closes the tray, but not from a text box
    if (e.key === 'Escape' && D && !(e.target && /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName))) close();
  });

  // ------------------------------------------------------------ links
  // ?river=<STREAM_INDEX_NO> opens that river. What else a link carries:
  //   &sea=<m>  the sea level   &x=<from>,<to>  the profile zoomed to that stretch (km)
  //   &list=1  the river list open (&area=c:<continent>|r:<drawn region>&rg=<its shape>, &sort=)
  //   &h=<tray height px>   &u=ft  feet   &td=<TD id>  the TD chosen (marked on the profile)
  function riverLink(id, st) { return C.riverLink(location.href, id, st); }
  function linkState() { return C.parseLink(location.search); }
  function applyLinkUi() {   // called once the river list exists
    var q = new URLSearchParams(location.search);
    var h = +q.get('h');
    if (h) { trayH = Math.max(TRAY_MIN, Math.min(window.innerHeight * 0.85, h)); root.style.height = trayH + 'px'; }
    if (q.get('u') === 'ft') { var b = document.querySelector('#wgp-units button[data-v=ft]'); if (b) b.click(); }
    if (q.get('list') === '1') {
      // the sender's filters for this visit. A drawn region only exists in the browser
      // that drew it; a link carries its shape (rg).
      RL.st.region = /^(c|r):/.test(q.get('area') || '') ? q.get('area') : '';
      if (/^r:/.test(RL.st.region) && q.get('rg')) RL.st.region = importRegion(RL.st.region.slice(2), q.get('rg'));
      RL.st.sort = SORTS[q.get('sort')] ? q.get('sort') : SORT0;
      var so = document.getElementById('wgp-rl-sort'); if (so) so.value = RL.st.sort;
      var t = setInterval(function () {   // once the map is there (the list shifts it over)
        if (typeof map === 'undefined' || !map.getView) return;
        clearInterval(t); showList(true);
      }, 100);
    }
  }
  function shareLink() {
    var st = {};
    if (sea.set) st.sea = Math.round(sea.level * 10) / 10;
    if (view && (view[0] > D.s_km[0] + 0.05 || view[1] < D.s_km[D.s_km.length - 1] - 0.05)) st.x = view[0].toFixed(1) + ',' + view[1].toFixed(1);
    if (rl.classList.contains('open')) {
      st.list = 1;
      if (RL.st.region) st.area = RL.st.region;
      var rg = regionParam(RL.st.region); if (rg) st.rg = rg;
      if (RL.st.sort && RL.st.sort !== SORT0) st.sort = RL.st.sort;
    }
    if (trayH) st.h = Math.round(root.getBoundingClientRect().height);   // only a height you chose
    if (ft) st.u = 'ft';
    if (selTD()) st.td = selTD();
    st.ab = AB;
    return riverLink(D.id, st);
  }
  document.getElementById('wgp-share').addEventListener('click', function () {
    if (!D) return;
    var btn = this, url = shareLink();
    if (url !== location.href) history.replaceState(history.state, '', url);
    var u = new URL(url); u.searchParams.delete('lab');            // the lab view isn't shared
    url = u.searchParams.toString() ? u.origin + u.pathname + '?' + u.searchParams.toString().replace(/\+/g, '%20') : u.origin + u.pathname;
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
  var riverParam = new URLSearchParams(location.search).get('river');
  if (riverParam) setTimeout(function () { open(riverParam, linkState()); }, 0);   // once the whole script has run (the list's state below)

  // ------------------------------------------------------------ river list
  // Every river (rivers.json, loaded when the list is first opened), with search, an
  // area filter and sorting. ◀ ▶ in the tray (and the [ ] keys) step through the list as
  // currently filtered and sorted.
  var CONT = { AF: 'Africa', AS: 'Asia', EU: 'Europe', NA: 'North America', SA: 'South America', OC: 'Oceania', AN: 'Antarctica', AU: 'Australia', 'AU-WPAC': 'Australia & W. Pacific' };
  var SORTS = {
    name: function (a, b) { return a.nr - b.nr || a.title.localeCompare(b.title) || a.id.localeCompare(b.id); },   // named first
    region: function (a, b) { return a.region.localeCompare(b.region) || a.title.localeCompare(b.title); },
    km: function (a, b) { return (b.len_km || 0) - (a.len_km || 0); },
    tds: function (a, b) { return (b.tds || 0) - (a.tds || 0) || (b.len_km || 0) - (a.len_km || 0); },
    drop: function (a, b) { return (b.drop || 0) - (a.drop || 0); },
    grad: function (a, b) { return (b.grad || 0) - (a.grad || 0); },
    ns: function (a, b) { return (b.lat || 0) - (a.lat || 0); },
    we: function (a, b) { return (a.lon || 0) - (b.lon || 0); },
  };
  // Defaults: every river, longest first (the ones people know open the list), not only those
  // in the map view. What you choose is kept in this browser.
  var SORT0 = 'km';
  var RL = { rows: null, loading: null, shown: [], view: null, st: { q: '', region: '', sort: SORT0, inview: false, lake: '' } };
  try { var saved = JSON.parse(localStorage.getItem('wgp-rivers-list') || 'null'); if (saved) RL.st = Object.assign(RL.st, saved, { q: '' }); } catch (e) {}
  // Lab: sort by each river's biggest lake (lakes.json: every TD's discovered pour points
  // and its dataset pour point, with area, depth and volume), and list only rivers with a
  // bounded lake (closed all round) or an unbounded one (reaches the edge of the area
  // searched, so its numbers are minimums).
  var LAKE_SORT = { la: 'a', ld: 'd', lv: 'v' };
  if (LAB) Object.keys(LAKE_SORT).forEach(function (s) {
    SORTS[s] = function (a, b) { return (b._lk[LAKE_SORT[s]] || 0) - (a._lk[LAKE_SORT[s]] || 0) || (b.len_km || 0) - (a.len_km || 0); };
  });
  if (!SORTS[RL.st.sort]) RL.st.sort = SORT0;
  if (!LAB) RL.st.lake = '';
  var rl = document.createElement('div'); rl.id = 'wgp-rl';
  rl.innerHTML = '<div class="hd"><b>Rivers</b><span class="k" id="wgp-rl-n"></span><span class="sp"></span><button id="wgp-rl-x" title="Close the list">✖</button></div>' +
    '<div id="wgp-rl-ivseg" role="radiogroup"><button data-v="1" role="radio" data-tip="List only the rivers that cross the part of the map you are looking at. The list follows as you pan and zoom (but not when opening a river moves the map)."></button>' +
    '<select id="wgp-rl-region" title="Area: which rivers to list"></select>' +
    '<button id="wgp-rl-regedit" data-tip="Edit this region: rename, reshape, share or delete it" style="display:none">✎</button></div>' +
    '<div class="ctl"><input id="wgp-rl-q" type="search" autocomplete="off" data-1p-ignore data-lpignore="true" data-form-type="other" placeholder="Search river or basin (e.g. Mangoky)…">' +

    '<select id="wgp-rl-sort" title="Sort"><option value="km">Sort: longest first</option><option value="tds">Sort: most watergaps</option>' +
    '<option value="name">Sort: name</option><option value="region">Sort: region</option>' +
    '<option value="drop">Sort: elevation drop</option><option value="grad">Sort: gradient</option>' +
    '<option value="ns">Sort: north → south</option><option value="we">Sort: west → east</option>' +
    (LAB ? '<optgroup label="Biggest lake first (lab)"><option value="la">Sort: lake area</option><option value="ld">Sort: lake depth</option><option value="lv">Sort: lake volume</option></optgroup>' : '') + '</select>' +
    (LAB ? '<select id="wgp-rl-lake" title="Lab: which lakes count"><option value="">All lakes</option><option value="b">Bounded lakes</option><option value="u">Unbounded lakes</option></select>' : '') +
    '</div>' +
    '<div class="ctl" id="wgp-rl-drawhint" style="display:none"><span style="flex:1 1 auto">✏ Click on the map to outline the region; <b>double-click</b> to finish.</span><button id="wgp-rl-drawcancel" class="mini">Cancel (Esc)</button></div>' +
    '<div class="ctl" id="wgp-rl-saverow" style="display:none"><span class="k" id="wgp-rl-savemsg" style="flex:1 1 100%"></span>' +
    '<input id="wgp-rl-regname" type="text" autocomplete="off" data-1p-ignore data-lpignore="true" data-form-type="other" placeholder="Region name, e.g. Western Madagascar" style="flex:1 1 auto">' +
    '<button id="wgp-rl-regsave" class="mini">Rename</button>' +
    '<span class="acts"><button id="wgp-rl-regshape" class="mini" data-tip="Change the outline on the map: drag a corner to move it, drag the middle of an edge to add a corner, Alt+click a corner to remove it">✥ Reshape</button>' +
    '<button id="wgp-rl-regshare" class="mini" data-tip="Copy a link to this region (its name and shape), to share it">🔗 Share</button>' +
    '<button id="wgp-rl-regdel" class="mini" data-tip="Delete this region (you can undo it for a few seconds)">🗑 Delete</button><span class="sp"></span>' +
    '<button id="wgp-rl-regcancel" class="mini">Done</button></span>' +
    '<span class="k" id="wgp-rl-shapehint" style="display:none;flex:1 1 100%">✥ Drag the corners on the map; drag the middle of an edge to add one; Alt+click a corner to remove it. The list follows.</span></div>' +
    '<div class="rows" id="wgp-rl-rows"></div><div class="foot">Click a river to open it. ◀ ▶ in the profile (or the [ ] keys) step through this list.</div>';
  var rlBtn = document.createElement('button'); rlBtn.id = 'wgp-rl-open'; rlBtn.textContent = '☰ Rivers';
  rlBtn.title = 'List the rivers';
  var host = document.getElementById('map') || document.body;
  document.body.appendChild(rl); host.appendChild(rlBtn);   // the list is a docked column beside the map
  manifestReady.then(function () {
    var n = manifest.count;
    if (!n) rlBtn.style.display = 'none'; else rlBtn.textContent = '☰ Rivers (' + n.toLocaleString() + ')';
  });

  function loadRivers() {
    if (RL.rows) return Promise.resolve(RL.rows);
    if (RL.loading) return RL.loading;
    RL.loading = manifestReady.then(function () {
      return fetch(BASE + 'rivers.json', { cache: 'no-cache' }).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); });
    }).then(function (j) {
      var rows = j.rivers || [];
      rows.forEach(function (r) {
        r.title = title(r); r.nr = C.nameRank(r.title);
        r.region = [CONT[r.cont] || r.cont, r.basin ? r.basin + ' basin' : null].filter(Boolean).join(' · ');
        r.hay = searchText(r.title + ' ' + r.region + ' ' + r.id + ' ' + (r.main || ''));
      });
      RL.rows = rows;
      renderAreaOptions();
      if (LAB) rlLakes();
      return rows;
    }).catch(function (e) { RL.loading = null; throw e; });
    return RL.loading;
  }
  function listed(filters) {
    var st = filters === false ? { q: RL.st.q, region: '', sort: RL.st.sort } : filters || RL.st, q = searchText(st.q.trim());
    var area = areaOf(st.region), v = st.inview ? RL.view : null;
    var out = (RL.rows || []).filter(function (r) {
      if (q && r.hay.indexOf(q) < 0) return false;
      if (area && !area.test(r)) return false;
      if (v && !C.inView(r, v)) return false;
      // only once the lakes are in: while they load, or if they can't, the list stays whole
      if (LAB && RL.lakesIn && (LAKE_SORT[st.sort] || st.lake)) { r._lk = bestLake(r, st.sort, st.lake); if (!r._lk) return false; }
      return true;
    });
    var by = SORTS[st.sort] || SORTS.name;
    if (LAB && !RL.lakesIn && LAKE_SORT[st.sort]) by = SORTS[SORT0];   // no lake numbers yet: the usual order
    return out.sort(by);
  }
  function lakeOpen(k) { return (k.f || '').indexOf('e') >= 0; }
  // The river's biggest lake by the sort's measure (area if not a lake sort), of those the
  // filter lets count; null: none.
  function bestLake(r, sort, which) {
    var key = LAKE_SORT[sort] || 'a', best = null;
    (r.lakes || []).forEach(function (k) {
      if (which === 'b' && lakeOpen(k) || which === 'u' && !lakeOpen(k)) return;
      if (!best || (k[key] || 0) > (best[key] || 0)) best = k;
    });
    return best;
  }
  // lakes.json (by TD) onto the list's rivers, through td_rivers.json (the river each TD is on)
  function rlLakes() {
    if (RL.lakes) return RL.lakes;
    RL.lakes = labManifest().then(function () {
      return Promise.all([fetch(BASE + 'td_rivers.json', { cache: 'no-cache' }), fetch(lab.base + 'lakes.json', { cache: 'no-cache' })]);
    }).then(function (rs) {
      if (!rs[0].ok || !rs[1].ok) throw new Error('HTTP ' + rs[0].status + '/' + rs[1].status);
      return Promise.all([rs[0].json(), rs[1].json()]);
    }).then(function (js) {
      var on = js[0].td || {}, by = {};
      Object.keys(js[1].lakes || {}).forEach(function (td) {
        var e = js[1].lakes[td], rid = on[td]; if (!rid) return;
        (e.c || []).concat(e.p ? [Object.assign({ pp: 1 }, e.p)] : []).forEach(function (k) { (by[rid] = by[rid] || []).push(Object.assign({ td: td }, k)); });
      });
      RL.rows.forEach(function (r) { r.lakes = by[r.id] || null; });
      RL.lakesIn = true; RL.lakesErr = null;
      renderList();
    }).catch(function (e) { RL.lakesErr = String(e.message || e); renderList(); console.warn('[lab] lakes for the list', e); });
    return RL.lakes;
  }
  // ---- Area: '' (all rivers), 'c:<continent>' or 'r:<saved region>' (a shape drawn on the
  // map: lon/lat polygon and its bounding box, kept in this browser).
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
  // A region from a link: kept in this browser's regions under its name ("<name> (shared)"
  // if you already have a different shape by that name). Returns 'r:<name>', or ''.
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
  // A continent's extent: the boxes of its rivers, taken the narrower way round the globe (so
  // rivers on both sides of the 180° meridian don't make it the whole world). Cached.
  var contBoxes = {};
  function contBox(key, test) {
    if (contBoxes[key] || !RL.rows) return contBoxes[key] || null;
    var s = 90, n = -90, w = 180, e = -180, w2 = 360, e2 = 0, any = false;
    RL.rows.forEach(function (r) {
      if (!test(r)) return;
      var b = r.bb || [r.lon, r.lat, r.lon, r.lat]; if (b[0] == null) return;
      any = true; s = Math.min(s, b[1]); n = Math.max(n, b[3]);
      w = Math.min(w, b[0]); e = Math.max(e, b[2]);
      var a0 = b[0] < 0 ? b[0] + 360 : b[0], a1 = b[2] < 0 ? b[2] + 360 : b[2];   // the 0-360 frame
      w2 = Math.min(w2, a0, a1); e2 = Math.max(e2, a0, a1);
    });
    if (!any) return null;
    return (contBoxes[key] = e2 - w2 < e - w ? [w2, s, e2, n] : [w, s, e, n]);
  }
  function areaOf(v) {
    if (!v) return null;
    var key = v.slice(2);
    if (v.indexOf('c:') === 0) {
      var test = function (r) { return (CONT[r.cont] || r.cont) === key; };
      return { label: key, box: contBox(key, test), test: test };
    }
    if (v.indexOf('r:') === 0) {
      var reg = getRegions().filter(function (x) { return x.name === key; })[0];
      return { label: key, region: reg, box: reg && reg.bbox, test: function (r) { return inRegion(r, reg); } };
    }
    return null;
  }
  // ---- drawing a region on the map (OpenLayers Draw, polygon), and its outline
  var regionLayer = null, drawInt = null, drawnPoly = null, drawEndAt = 0;
  function regionSrc() {
    if (!regionLayer) {
      regionLayer = new ol.layer.Vector({ source: new ol.source.Vector(), zIndex: 99970,
        style: new ol.style.Style({ stroke: new ol.style.Stroke({ color: '#7b2cbf', width: 2, lineDash: [6, 4] }), fill: new ol.style.Fill({ color: 'rgba(123,44,191,0.05)' }) }) });
      map.addLayer(regionLayer);
      clickThrough(regionLayer);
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
    hideRename();
    document.getElementById('wgp-rl-drawhint').style.display = '';
    drawInt = new ol.interaction.Draw({ type: 'Polygon' });   // no source: the outline is drawn once, as the chosen region
    drawInt.on('drawend', function (e) {
      drawnPoly = e.feature.getGeometry().getCoordinates()[0].map(function (c) { return ol.proj.toLonLat(c).map(function (x) { return +x.toFixed(4); }); });
      setTimeout(stopDraw, 0); drawEndAt = Date.now();
      // used and saved straight away, as "Region N"; renaming it is optional
      var n = 1, taken = getRegions().map(function (g) { return g.name; });
      while (taken.indexOf('Region ' + n) >= 0) n++;
      var name = 'Region ' + n;
      addRegion(name, drawnPoly); drawnPoly = null;
      chooseArea('r:' + name);
      showRename(name, true);
    });
    map.addInteraction(drawInt);
  }
  // after drawing: the region is saved and listed; offer to rename it
  // The edit row for a region (✎ Edit, or right after drawing one): rename, reshape, share, delete.
  var renaming = null, modifyInt = null;
  function showRename(name, drawn) {
    renaming = name;
    document.getElementById('wgp-rl-savemsg').textContent = drawn ? '✓ Saved as “' + name + '”; the list shows its rivers. Rename it if you like:' : 'Region name:';
    var inp = document.getElementById('wgp-rl-regname');
    inp.value = name; document.getElementById('wgp-rl-saverow').style.display = '';
    document.getElementById('wgp-rl-regedit').classList.add('on');
    inp.focus(); inp.select();
  }
  function hideRename() {
    renaming = null; reshape(false);
    document.getElementById('wgp-rl-saverow').style.display = 'none';
    document.getElementById('wgp-rl-regedit').classList.remove('on');
  }
  // Reshape: the outline's corners can be dragged; each change is saved and the list follows.
  function reshape(on) {
    var btn = document.getElementById('wgp-rl-regshape');
    if (modifyInt) { map.removeInteraction(modifyInt); modifyInt = null; }
    btn.classList.toggle('on', !!on); document.getElementById('wgp-rl-shapehint').style.display = on ? '' : 'none';
    if (!on || !renaming) return;
    modifyInt = new ol.interaction.Modify({ source: regionSrc(), deleteCondition: function (e) { return ol.events.condition.altKeyOnly(e) && ol.events.condition.singleClick(e); } });
    modifyInt.on('modifyend', function (e) {
      var f = regionSrc().getFeatures()[0]; if (!f || !renaming) return;
      var poly = f.getGeometry().getCoordinates()[0].map(function (c) { return ol.proj.toLonLat(c).map(function (x) { return +x.toFixed(4); }); });
      addRegion(renaming, poly);
      renderAreaOptions(); renderList(); syncList(true);
    });
    map.addInteraction(modifyInt);
  }
  function stopDraw() {
    if (drawInt) { map.removeInteraction(drawInt); drawInt = null; }
    document.getElementById('wgp-rl-drawhint').style.display = 'none';
  }
  function cancelDraw() {
    stopDraw(); drawnPoly = null; hideRename();
    var a = areaOf(RL.st.region); showRegionOutline(a && a.region);
  }
  function fitBox(b) {
    var e = ol.proj.transformExtent(b, 'EPSG:4326', 'EPSG:3857');
    ourMove(); map.getView().fit(e, { padding: [90, 70, (root.classList.contains('open') ? root.clientHeight : 0) + 30, 60], duration: 400 });
  }
  function renderAreaOptions() {
    if (!RL.rows) return;
    var rows = RL.rows;
    var count = function (test) { var n = 0; rows.forEach(function (r) { if (test(r)) n++; }); return n; };
    var opt = function (v, label, c) { return '<option value="' + esc(v) + '">' + esc(label) + (c != null ? ' (' + c.toLocaleString() + ')' : '') + '</option>'; };
    var conts = {};
    rows.forEach(function (r) { var c = CONT[r.cont] || r.cont; if (c) conts[c] = 1; });
    // where the rivers come from, one choice: In map view (the switch's first part) or this
    // dropdown, its second: Everywhere or an area
    var html = (RL.st.inview ? '<option value="+area" hidden>Area…</option>' : '') +   // map view on: nothing picked here
      opt('', 'Everywhere', rows.length) +
      '<optgroup label="Your regions">' + getRegions().map(function (g) { return opt('r:' + g.name, g.name, count(function (r) { return inRegion(r, g); })); }).join('') +
      opt('+draw', '✏ Draw a region…') + '</optgroup>' +
      '<optgroup label="Continents">' + Object.keys(conts).sort().map(function (c) { return opt('c:' + c, c, count(function (r) { return (CONT[r.cont] || r.cont) === c; })); }).join('') + '</optgroup>';
    var sel = document.getElementById('wgp-rl-region');
    sel.innerHTML = html;
    sel.value = RL.st.region;
    if (sel.value !== RL.st.region) { RL.st.region = ''; sel.value = ''; }
    if (RL.st.inview) sel.value = '+area';
    sel.classList.toggle('on', !RL.st.inview);
    document.getElementById('wgp-rl-regedit').style.display = /^r:/.test(RL.st.region) ? '' : 'none';
  }
  function chooseArea(v) {
    var sel = document.getElementById('wgp-rl-region');
    if (v === '+draw') { sel.value = RL.st.inview ? '+area' : RL.st.region; startDraw(); return; }
    stopDraw();
    if (renaming && v !== 'r:' + renaming) hideRename();
    if (v === '+view') { RL.st.inview = true; RL.st.region = ''; RL.view = mapView(); v = ''; }
    else RL.st.inview = false;
    RL.st.region = v;
    var a = areaOf(v); if (a && a.box) fitBox(a.box);
    showRegionOutline(a && a.region);
    saveListState(); renderAreaOptions(); renderList(); syncList(true);
  }
  function filterLabel() {
    var a = areaOf(RL.st.region);
    return [a ? a.label : '', RL.st.inview ? 'the map view' : ''].filter(Boolean).join(' and ');
  }
  // A row: name and length; region and the rest of the summary (drop, gradient, where
  // it ends, TDs). Whatever doesn't fit the row's width is left off, last first.
  function rowHtml(r, i) {
    var tip = title(r) + ' (' + r.id + ')' + (r.region ? '\n' + r.region : '') + '\n' + fmtKm(r.len_km) + ' long; from ' + fmt(r.src) + ' at the source to ' + fmt(r.mouth) +
      (r.endo ? ', ending inland (endorheic)' : ', at the sea (exorheic)') + '\nDrop ' + fmt(r.drop) + ', on average ' + fmtGrad(r.grad) +
      (r.rank ? '\n' + r.rank : '') + (r.tds ? ' · ' + r.tds + ' transverse drainage' + (r.tds > 1 ? 's' : '') + ' on it' : '');
    var top = fmtKm(r.len_km) + ' · ↓' + fmt(r.drop), k = LAB && r._lk && (LAKE_SORT[RL.st.sort] || RL.st.lake) ? r._lk : null;
    if (k) {
      var ge = lakeOpen(k) ? '≥' : '';
      top = 'lake ' + (RL.st.sort === 'ld' ? (k.d == null ? 'never fills' : ge + fmt(k.d) + ' deep') :
        RL.st.sort === 'lv' ? (k.v == null ? 'volume ?' : ge + C.fmtVol(k.v)) : ge + Math.round(k.a || 0).toLocaleString() + ' km²');
      tip += '\nLab: its biggest lake' + (RL.st.lake === 'b' ? ' (bounded)' : RL.st.lake === 'u' ? ' (unbounded)' : '') + ': TD ' + C.tdName(k.td) +
        (k.pp ? ', at the dataset\'s pour point' : ', a discovered pour point') + ' at km ' + k.km + ' of its window; ' +
        (k.a != null ? ge + Math.round(k.a).toLocaleString() + ' km²' : '') + (k.d != null ? ', ' + ge + k.d + ' m deep' : ', never fills') +
        (k.v != null ? ', ' + ge + C.fmtVol(k.v) : '') + (lakeOpen(k) ? '\nUnbounded: the water reaches the edge of the area searched, so these are minimums' : '');
    }
    // the row: the name, and ⓘ for the rest (hover, or tap); the lab's lake figure when sorting by lakes
    return '<div class="row' + (r.id === currentId ? ' cur' : '') + '" data-i="' + i + '">' +
      '<span class="nm">' + esc(r.title) + '</span>' + (k ? '<span class="km">' + esc(top) + '</span>' : '') +
      '<span class="inf" role="img" aria-label="About this river" data-tip="' + esc(tip) + '">ⓘ</span></div>';
  }
  // Only the rows in view (and a screenful either side) are in the page; rows have one
  // height (CSS), so a row's place is its index times that height.
  var RL_PAD = 20, ROW_H = 28;
  function paintRows(force) {
    var box = document.getElementById('wgp-rl-rows'), N = RL.shown.length;
    if (!N) return;
    var a = Math.max(0, Math.floor(box.scrollTop / ROW_H) - RL_PAD), b = Math.min(N, a + Math.ceil(box.clientHeight / ROW_H) + 2 * RL_PAD);
    if (!force && RL.win && RL.win[0] === a && RL.win[1] === b) return;
    RL.win = [a, b];
    var html = '<div class="sp" style="height:' + a * ROW_H + 'px"></div>';
    for (var i = a; i < b; i++) html += rowHtml(RL.shown[i], i);
    html += '<div class="sp" style="height:' + (N - b) * ROW_H + 'px"></div>' + RL.tail;
    var st = box.scrollTop;
    box.innerHTML = html;
    box.scrollTop = st;
  }
  function renderList() {
    if (!RL.rows) return;
    RL.shown = listed();
    var nEl = document.getElementById('wgp-rl-n'), lk = LAB && (LAKE_SORT[RL.st.sort] || RL.st.lake) && !RL.lakesIn;
    nEl.textContent = (RL.shown.length === RL.rows.length ? RL.rows.length.toLocaleString() : RL.shown.length.toLocaleString() + ' of ' + RL.rows.length.toLocaleString()) +
      (lk ? (RL.lakesErr ? ' · lakes unavailable' : ' · loading lakes…') : '');
    if (lk && RL.lakesErr) nEl.setAttribute('data-tip', "Lab: the lake data for the list didn't load (" + RL.lakesErr + '), so the lake sort and filter are off.'); else nEl.removeAttribute('data-tip');
    var box = document.getElementById('wgp-rl-rows');
    // Rivers the area filter hides (that match the search): offer to show them.
    var hidden = RL.st.region || RL.st.inview ? listed(false).length - RL.shown.length : 0;
    RL.tail = hidden > 0 ? '<div class="row more" style="cursor:pointer;color:#257de0;font-weight:600" data-act="showall">' + hidden + ' more ' +
      (RL.st.q.trim() ? 'match' + (hidden === 1 ? 'es' : '') + ' ' : '') + 'outside ' + esc(filterLabel()) + ' — show all</div>' : '';
    if (!RL.shown.length) {
      RL.win = null;
      box.innerHTML = '<div class="row" style="cursor:default;color:#777">No rivers match.</div>' + RL.tail;
      return;
    }
    var ci = RL.shown.findIndex(function (r) { return r.id === currentId; });
    if (ci >= 0 && box.clientHeight) {
      var top = ci * ROW_H, bot = top + ROW_H;
      if (top < box.scrollTop) box.scrollTop = top;
      else if (bot > box.scrollTop + box.clientHeight) box.scrollTop = bot - box.clientHeight;
    }
    paintRows(true);
    inviewHint();
  }
  // How many rivers cross the map view, on the switch's In map view.
  function viewCount() {
    if (!RL.rows || !RL.view) return null;
    var n = 0; RL.rows.forEach(function (r) { if (C.inView(r, RL.view)) n++; }); return n;
  }
  function inviewHint() {
    if (!RL.rows) return;
    var n = viewCount(), vb = document.querySelector('#wgp-rl-ivseg button[data-v]');
    vb.textContent = 'In map view' + (n == null ? '' : ' (' + n.toLocaleString() + ')');
    vb.classList.toggle('on', !!RL.st.inview); vb.setAttribute('aria-checked', String(!!RL.st.inview));
    document.getElementById('wgp-rl-region').classList.toggle('on', !RL.st.inview);
  }
  // The river list is a column docked on the left, below the title box; the map (and the
  // tray inside it) moves over to make room.
  var RL_W = 300;
  // Beside the list (desktop), the tray still spans the whole window (it is fixed to the
  // window, not the map the list moves over) and the list ends at the tray's top.
  function fitListTray() {
    var side = rl.classList.contains('open') && !isPhone(), sc = document.getElementById('wgp-scale');
    if (sc) sc.style.left = side ? RL_W + 56 + 'px' : '';   // the map's scale bar, over the map, not the list
    rl.style.bottom = side && root.classList.contains('open') ? Math.round(root.getBoundingClientRect().height) + 'px' : '';
  }
  if (window.ResizeObserver) new ResizeObserver(function () { fitListTray(); }).observe(root);
  function showList(on) {
    rl.classList.toggle('open', on); rlBtn.style.display = on ? 'none' : '';
    fitListTray();
    var tb = document.getElementById('title-box');
    rl.style.top = (tb ? Math.round(tb.getBoundingClientRect().bottom + 8) : 0) + 'px';
    var mapEl = document.getElementById('map');
    if (mapEl && isPhone()) { mapEl.style.position = mapEl.style.left = mapEl.style.top = mapEl.style.width = ''; if (typeof map !== 'undefined' && map.updateSize) map.updateSize(); }
    else if (mapEl) {
      if (on) { mapEl.style.position = 'absolute'; mapEl.style.left = RL_W + 'px'; mapEl.style.top = '0'; mapEl.style.width = 'calc(100% - ' + RL_W + 'px)'; }
      else { mapEl.style.position = ''; mapEl.style.left = ''; mapEl.style.top = ''; mapEl.style.width = ''; }
      if (typeof map !== 'undefined' && map.updateSize) {
        var c = map.getView().getCenter();
        map.updateSize();
        if (D) fitMap();                   // the open river, in the map's new width
        else if (c) map.getView().setCenter(c);
      }
    }
    if (on) loadRivers().then(renderList, listFailed);
  }
  function listFailed() {
    document.getElementById('wgp-rl-rows').innerHTML = '<div class="row" style="cursor:default;color:#a1260d">Couldn\'t load the list of rivers. ' +
      'Check your connection, then close and open the list again.</div>';
  }
  // Keep the ◀ n / N ▶ counter and the highlighted row in step with the open river.
  function syncList(drawn) {   // drawn: the caller has just drawn the list
    var pos = document.getElementById('wgp-pos'), prev = document.getElementById('wgp-prev'), next = document.getElementById('wgp-next');
    if (!RL.rows) { pos.textContent = ''; prev.disabled = next.disabled = false; return; }   // not loaded yet: ◀ ▶ load it
    loadRivers().then(function () {
      if (!RL.shown.length || RL.shown.length !== listed().length) RL.shown = listed();
      var i = RL.shown.findIndex(function (r) { return r.id === currentId; });
      pos.textContent = (i >= 0 ? (i + 1).toLocaleString() + ' / ' + RL.shown.length.toLocaleString() : RL.shown.length ? '– / ' + RL.shown.length.toLocaleString() : '') +
        (filterLabel() ? ' · ' + filterLabel() : '');
      pos.title = filterLabel() ? 'The list is filtered to ' + filterLabel() + '. Change it under ☰ List.' : '';
      prev.disabled = !RL.shown.length || i === 0; next.disabled = !RL.shown.length || i === RL.shown.length - 1;
      if (rl.classList.contains('open') && !drawn) renderList();
    }).catch(function () {});
  }
  function step(d) {
    loadRivers().then(function () {
      var L = RL.shown.length ? RL.shown : listed(); if (!L.length) return;
      var i = L.findIndex(function (r) { return r.id === currentId; });
      var j = i < 0 ? (d > 0 ? 0 : L.length - 1) : i + d;
      if (j < 0 || j >= L.length) { toast(d > 0 ? 'That was the last river in the list.' : 'This is the first river in the list.'); return; }
      go(L[j].id);
    }, function () { toast('Couldn\'t load the list of rivers. Check your connection and try again.'); });
  }
  // Open a river from the list or ◀ ▶: the address bar follows (Back returns to the
  // previous river, and links can be shared).
  function go(id, td, keepMap) {
    open(id, td || keepMap ? { td: td || null, keepMap: !!keepMap } : null); syncList();
    var st = sea.set ? { sea: Math.round(sea.level * 10) / 10 } : {};
    if (td) st.td = td;
    var url = riverLink(id, st);
    if (url !== location.href) history.pushState({ river: id }, '', url);
  }
  window.addEventListener('popstate', function () {
    var id = new URLSearchParams(location.search).get('river');
    if (id) open(id, linkState()); else close(true);
  });
  function saveListState() { try { localStorage.setItem('wgp-rivers-list', JSON.stringify({ region: RL.st.region, sort: RL.st.sort, inview: RL.st.inview, lake: RL.st.lake })); } catch (e) {} }
  rlBtn.addEventListener('click', function () { showList(true); });
  document.getElementById('wgp-rl-x').addEventListener('click', function () { showList(false); });
  document.getElementById('wgp-listbtn').addEventListener('click', function () { showList(!rl.classList.contains('open')); });
  applyLinkUi();
  layout();
  (function () {
    var t = 0, again = function () { clearTimeout(t); t = setTimeout(layout, 120); };
    if (PHONE_MQ.addEventListener) PHONE_MQ.addEventListener('change', again);
    window.addEventListener('orientationchange', again);
    var lastLand = window.innerWidth > window.innerHeight;
    window.addEventListener('resize', function () { var l = window.innerWidth > window.innerHeight; if (l !== lastLand) { lastLand = l; again(); } });
  })();
  document.getElementById('wgp-prev').addEventListener('click', function () { step(-1); });
  document.getElementById('wgp-next').addEventListener('click', function () { step(1); });
  document.getElementById('wgp-rl-rows').addEventListener('click', function (ev) {
    if (ev.target.closest('[data-act=showall]')) {
      RL.st.region = ''; RL.st.inview = false; showRegionOutline(null);
      renderAreaOptions(); saveListState(); renderList(); syncList(true); return;
    }
    if (ev.target.closest('.inf')) return;   // ⓘ: its tip (hover, or a tap), not the river
    var row = ev.target.closest('.row[data-i]');
    if (row) { var id = RL.shown[+row.dataset.i].id; if (isPhone()) showList(false); go(id); }
  });
  var rlRaf = 0;
  document.getElementById('wgp-rl-rows').addEventListener('scroll', function () {
    if (!rlRaf) rlRaf = requestAnimationFrame(function () { rlRaf = 0; paintRows(false); });
  });
  // Search as you type, once typing pauses.
  var rlQ = document.getElementById('wgp-rl-q'), rlT = 0;
  rlQ.addEventListener('input', function () {
    clearTimeout(rlT);
    rlT = setTimeout(function () { RL.st.q = rlQ.value; renderList(); syncList(true); }, 150);
  });
  // ---- In map view: the list keeps to the rivers crossing what the map shows. It follows your
  // own panning and zooming, and only that: a move counts as yours when it comes from a drag, a
  // pinch, the wheel, a double-click, the + / − buttons or the arrow keys on the map. Moves the
  // page makes itself (opening a river, ◀ ▶ / N P / [ ], choosing an area, the panels resizing
  // the map) never refilter it, or stepping would reshuffle the list under you.
  var gestureAt = 0, pressAt = null, dragged = false;
  function markGesture() { gestureAt = Date.now(); }
  function userMoving() { return dragged || Date.now() - gestureAt < 1500; }
  function watchGestures() {
    var vp = map.getViewport(), el = map.getTargetElement();
    vp.addEventListener('pointerdown', function (e) { pressAt = [e.clientX, e.clientY]; dragged = false; }, true);
    vp.addEventListener('pointermove', function (e) {
      if (pressAt && e.buttons && Math.abs(e.clientX - pressAt[0]) + Math.abs(e.clientY - pressAt[1]) > 3) { dragged = true; markGesture(); }
    }, true);
    window.addEventListener('pointerup', function () { if (dragged) markGesture(); pressAt = null; dragged = false; }, true);
    window.addEventListener('pointercancel', function () { pressAt = null; dragged = false; }, true);
    vp.addEventListener('wheel', markGesture, { capture: true, passive: true });
    vp.addEventListener('dblclick', function () { if (Date.now() - drawEndAt > 800) markGesture(); }, true);   // not the one that finishes a drawing
    vp.addEventListener('click', function (e) { if (e.target.closest('.ol-zoom, .ol-zoom-extent, .ol-rotate')) markGesture(); }, true);
    document.addEventListener('keydown', function (e) {
      if (el && el.contains(e.target) && /^(Arrow(Up|Down|Left|Right)|\+|-|=)$/.test(e.key)) markGesture();
    }, true);
  }
  function ourMove() { gestureAt = 0; dragged = false; }   // the page is moving the map: not yours
  if (RL.st.inview && RL.st.region) RL.st.inview = false;   // from before they were one choice
  function mapView() {
    if (typeof map === 'undefined' || !map.getView || !map.getSize()) return null;
    var e = ol.proj.transformExtent(map.getView().calculateExtent(map.getSize()), 'EPSG:3857', 'EPSG:4326');
    return C.viewBox(e[0], e[1], e[2], e[3]);
  }
  document.getElementById('wgp-rl-ivseg').addEventListener('click', function (e) {
    var b = e.target.closest('button[data-v]'); if (!b) return;   // not ✎ Edit, which shares the switch
    if (!RL.st.inview) chooseArea('+view');
  });
  var ivTries = 0, ivT = setInterval(function () {
    if (typeof map === 'undefined' || !map.on || !map.getSize()) { if (++ivTries > 100) clearInterval(ivT); return; }
    clearInterval(ivT);
    RL.view = mapView(); watchGestures();
    map.on('moveend', function () {
      if (!userMoving()) {
        // not yours: with In map view on, the list (and its count) keeps the view you chose;
        // off, the count follows every move
        if (!RL.st.inview) { RL.view = mapView(); inviewHint(); }
        return;
      }
      RL.view = mapView();
      if (RL.st.inview && RL.rows) { renderList(); syncList(true); } else inviewHint();
    });
    if (RL.st.inview && RL.rows) { renderList(); syncList(true); } else inviewHint();
  }, 200);
  var rlSort = document.getElementById('wgp-rl-sort');
  rlSort.value = RL.st.sort;
  rlSort.addEventListener('change', function () { RL.st.sort = rlSort.value; saveListState(); renderList(); syncList(true); });
  var rlLake = document.getElementById('wgp-rl-lake');
  if (rlLake) {
    rlLake.value = RL.st.lake || '';
    rlLake.addEventListener('change', function () { RL.st.lake = rlLake.value; saveListState(); renderList(); syncList(true); });
  }
  document.getElementById('wgp-rl-region').addEventListener('change', function (e) { chooseArea(e.target.value); });
  document.getElementById('wgp-rl-regcancel').addEventListener('click', hideRename);
  document.getElementById('wgp-rl-drawcancel').addEventListener('click', cancelDraw);
  // Esc while drawing cancels the drawing (and doesn't close the tray)
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && drawInt) { e.stopImmediatePropagation(); cancelDraw(); }
    else if (e.key === 'Escape' && renaming) { e.stopImmediatePropagation(); hideRename(); }
  }, true);
  var saveRegion = function () {   // rename the region just drawn
    var inp = document.getElementById('wgp-rl-regname'), name = inp.value.trim(), old = renaming;
    if (!old) return;
    if (!name || name === old) { hideRename(); return; }
    var regs = getRegions(), g = regs.filter(function (x) { return x.name === old; })[0];
    if (!g) { hideRename(); return; }
    if (regs.some(function (x) { return x.name === name; })) { toast('You already have a region called “' + name + '”. Pick another name.'); inp.focus(); inp.select(); return; }
    putRegions(regs.filter(function (x) { return x.name !== old; }));
    addRegion(name, g.poly);
    hideRename(); chooseArea('r:' + name);
  };
  document.getElementById('wgp-rl-regsave').addEventListener('click', saveRegion);
  document.getElementById('wgp-rl-regname').addEventListener('keydown', function (e) { if (e.key === 'Enter') saveRegion(); if (e.key === 'Escape') { e.stopPropagation(); hideRename(); } });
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
  document.getElementById('wgp-rl-regedit').addEventListener('click', function () {
    if (renaming) { hideRename(); return; }
    if (/^r:/.test(RL.st.region)) showRename(RL.st.region.slice(2));
  });
  document.getElementById('wgp-rl-regshape').addEventListener('click', function () { reshape(!modifyInt); });
  document.getElementById('wgp-rl-regdel').addEventListener('click', function () {
    var name = renaming || (/^r:/.test(RL.st.region) ? RL.st.region.slice(2) : null); if (!name) return;
    var g = getRegions().filter(function (x) { return x.name === name; })[0]; if (!g) return;
    hideRename();
    putRegions(getRegions().filter(function (x) { return x.name !== name; }));
    chooseArea('');
    toast('Deleted the region “' + name + '”.', { label: 'Undo', fn: function () { addRegion(g.name, g.poly); chooseArea('r:' + g.name); } });
  });

  // the saved region's outline (from this browser's regions: the list itself isn't needed)
  (function () {
    var a = areaOf(RL.st.region); if (!a || !a.region) return;
    var tries = 0, t = setInterval(function () {
      if (typeof map === 'undefined' || !map.addLayer) { if (++tries > 100) clearInterval(t); return; }
      clearInterval(t); showRegionOutline(a.region);
    }, 200);
  })();
  // Keys: [ ] or P / N the previous / next river in the list.
  document.addEventListener('keydown', function (ev) {
    if (ev.target && /^(INPUT|SELECT|TEXTAREA)$/.test(ev.target.tagName)) return;
    if (ev.metaKey || ev.ctrlKey || ev.altKey || ev.repeat) return;
    var k = ev.key;
    if (k === '[' || k === ']' || ((k === 'n' || k === 'N' || k === 'p' || k === 'P') && root.classList.contains('open'))) {
      if (!root.classList.contains('open') && !rl.classList.contains('open')) return;
      ev.preventDefault(); step(k === ']' || k === 'n' || k === 'N' ? 1 : -1);
    }
  });

  // ------------------------------------------------------------ lab: the flood test (hidden)
  // ?lab=1 (only while it is in the address; stepping through rivers keeps it) overlays, for each TD on the open
  // river, the flood test from its lake profile (`wgprofile rivers --lakes`, or the older per-TD
  // pipeline on the elevation_profile_lakes branch): how high water would pond behind a plug at
  // each km (the light band, from the river bed up), the stretches where it ponds into a wide,
  // shallow basin (orange), and the pour points that discovers (numbered diamonds, #1 the best:
  // spill depth x lake area). Click a diamond for its lake on the map. Linked from nowhere: it is
  // for checking the algorithm against the dataset, not for visitors.
  var lab = { hidden: false, plugLayer: null, base: null, manifest: null, ready: null, items: [], seq: 0, sel: null, grids: {}, layer: null, plugSrc: null, canvas: null, status: '' };
  var RISE = '#f47230', LAB_OPT = { detect: 'basin', bSmin: 20, bRatio: 0.1, bAmin: 3 };
  // Where the lake data lives, first match wins: ?lakes=<url>; on localhost the new pipeline's
  // output, then the older one's; <meta name="wgp-lakes">; the test bucket (new, then older).
  function labBases() {
    var q = new URLSearchParams(location.search).get('lakes'), meta = document.querySelector('meta[name="wgp-lakes"]');
    var TEST = 'https://pub-987a115438674a168a01b5bdf0030b09.r2.dev/';
    var list = q ? [q] : LOCAL ? ['tools/wgprofile/out_lakes/', 'tools/wgprofile/out/']
      : (meta && meta.content ? [meta.content] : []).concat([TEST + 'lakes/v1/', TEST + 'profiles/v1/']);
    return list.map(function (b) { return /\/$/.test(b) ? b : b + '/'; });
  }
  function labManifest() {
    if (lab.ready) return lab.ready;
    var bases = labBases();
    var at = function (i) {
      if (i >= bases.length) return Promise.reject(new Error('none in ' + bases.join(', ')));
      return fetch(bases[i] + 'manifest.json', { cache: 'no-cache' })
        .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
        .then(function (m) { if (!m.profiles) throw new Error('not lake data'); lab.base = bases[i]; lab.manifest = m.profiles; })
        .catch(function () { return at(i + 1); });
    };
    lab.ready = at(0);
    lab.ready.catch(function () { lab.ready = null; });   // try again with the next river
    return lab.ready;
  }
  function labStatus(t) { lab.status = t; var e = document.getElementById('wgp-labtag'); if (e) e.setAttribute('data-tip', 'Lab view (on while ?lab=1 is in the address): the flood test and the pour points it discovers. ' + t); }
  function labLoad() {
    if (!LAB || !D) return;
    var my = ++lab.seq, river = D, reaches = (D.td && D.td.reaches) || [];
    labClear(); lab.items = [];
    labManifest().then(function () {
      return Promise.all(reaches.map(function (r) {
        var e = lab.manifest[r.id]; if (!e) return null;
        return fetch(lab.base + 'profiles/' + e.f + '.json?h=' + e.h)
          .then(function (x) { return x.ok ? x.json() : null; })
          .then(function (L) { return L && L.spill ? labItem(L, r, e, river) : null; })
          .catch(function (err) { console.warn('[lab] ' + r.id, err); return null; });
      }));
    }).then(function (items) {
      if (my !== lab.seq || D !== river) return;
      lab.items = items.filter(Boolean);
      labTrace();
      labStatus(lab.items.length + ' of ' + reaches.length + ' TDs on this river have lake data (' + lab.base + ').');
      drawAll();
    }).catch(function (e) { if (my === lab.seq) labStatus('No lake data found: ' + e.message); });
  }
  // One TD's flood test, placed on the river: the plug size (as the pipeline chose it), the
  // discovered pour points (top 3), and the river km of each flood-test station.
  function labItem(L, r, e, river) {
    var at = C.alignLake(L, river), radii = L.spill.radii_m;
    var idx = L.xsec ? C.autoPlug(L).idx : Math.max(0, radii.indexOf(L.spill.auto_plug_m));
    var key = String(radii[idx]), Q = C.spillSeries(L, LAB_OPT, key), NO = L.spill.no_escape;
    var fin = Q.sd.filter(function (v) { return v != null && v !== NO; });
    return { L: L, r: r, h: e.h, key: key, Q: Q, NO: NO, at: at,
      ranked: C.rankedOutlets(L, Q, key, 'basin').slice(0, 3),
      cap: Math.max(100, Math.min(1000, fin.length ? Math.max.apply(null, fin) : 100)),
      S: L.spill.i.map(function (i) { return river.s_km[at[i]]; }) };
  }
  // The water level behind a plug at flood-test station j, m asl (a lake that never closes
  // within the area searched: drawn at the chart's cap, dashed).
  function labLevel(it, j) {
    var v = it.Q.sd[j], b = C.bedAt(it.L, it.L.spill.i[j]);
    if (v == null || b == null) return null;
    return b + (v === it.NO ? it.cap : Math.min(v, it.cap));
  }
  function labTop() {   // the highest lab level in the stretch shown (the chart's y range)
    var hi = -Infinity;
    if (!labOn()) return hi;
    lab.items.forEach(function (it) { it.S.forEach(function (s, j) { if (s >= view[0] && s <= view[1]) { var z = labLevel(it, j); if (z != null) hi = Math.max(hi, z); } }); });
    return hi;
  }
  function labHalf(it) { return Math.max(it.L.spill.step_m, D.station_m || 0) / 2000; }
  function labBand(plot, base) {
    if (!labOn()) return;
    lab.items.forEach(function (it) {
      var half = it.L.spill.step_m / 2000, hi = it.Q.hi || [];
      it.S.forEach(function (s, j) {
        if (s + half < view[0] || s - half > view[1]) return;
        var z = labLevel(it, j); if (z == null) return;
        var a = X(s - half), w = Math.max(1, X(s + half) - a), y = Y(z);
        el('rect', { class: 'wgp-lab-band', x: a, width: w, y: y, height: Math.max(0, base - y), fill: hi[j] ? RISE : V('--land'), 'fill-opacity': hi[j] ? 0.75 : 0.9 }, plot);
        if (it.Q.sd[j] === it.NO) el('line', { x1: a, x2: a + w, y1: y, y2: y, stroke: '#191919', 'stroke-dasharray': '3 2' }, plot);
      });
    });
  }
  function labMarks(svg) {
    if (!labOn()) return;
    labPlugMark(svg);
    var labelled = [];   // label x positions: a number only where it doesn't run into another
    lab.items.forEach(function (it) {
      it.ranked.forEach(function (o, n) {
        var s = it.S[o.k]; if (s == null || s < view[0] || s > view[1]) return;
        var b = D.bed[it.at[it.L.spill.i[o.k]]]; if (b == null) b = C.bedAt(it.L, it.L.spill.i[o.k]);
        var qx = X(s), qy = Y(b), top = n === 0 && !o.weak, on = lab.sel && lab.sel.it === it && lab.sel.k === o.k;
        var g = el('g', { class: 'wgp-lab-cand', style: 'cursor:pointer', 'data-tip': 'Discovered pour point #' + (n + 1) + ' of TD ' + C.tdName(it.r.id) + ' (lab), km ' + s.toFixed(1) +
          (o.weak ? '. No wide basin on this TD: the best local peak of spill x lake area instead' : '') +
          '. Water would pond ' + (o.spill === it.NO ? 'without getting out (within the area searched)' : fmt(o.spill)) + ' above the river behind a ' + (+it.key / 1000) + ' km plug' +
          (o.area != null ? ', a lake of ' + Math.round(o.area).toLocaleString() + ' km²' : '') + '. Click: the lake on the map.' }, svg);
        el('path', { d: 'M' + qx + ',' + (qy - 9) + 'l7,9l-7,9l-7,-9z', fill: top ? '#191919' : '#fff', stroke: on ? RISE : top ? '#fff' : '#191919', 'stroke-width': on ? 3 : 1.5 }, g);
        if (!labelled.some(function (x) { return Math.abs(x - qx) < 20; })) {
          labelled.push(qx);
          el('text', { x: qx, y: qy - 12, 'text-anchor': 'middle', style: 'font-weight:700;fill:#191919;paint-order:stroke;stroke:#fff;stroke-width:3px' }, g).textContent = '#' + (n + 1);
        }
        g.addEventListener('mousedown', function (ev) { ev.stopPropagation(); });
        g.addEventListener('click', function (ev) { ev.stopPropagation(); labPick(it, o.k); });
      });
    });
  }
  function labTip(i) {
    if (!labOn() || !lab.items.length) return '';
    var s0 = D.s_km[i], best = null;
    lab.items.forEach(function (it) {
      var half = labHalf(it) + 0.01;
      it.S.forEach(function (s, j) { var dk = Math.abs(s - s0); if (dk <= half && (!best || dk < best.dk)) best = { it: it, j: j, dk: dk }; });
    });
    if (!best) return '';
    var it = best.it, sp = it.L.spill, j = best.j, v = it.Q.sd[j], a = it.Q.la[j];
    var dep = function (x) { return x == null ? '–' : x === it.NO ? 'never gets out' : '+' + fmt(x); };
    var others = sp.radii_m.filter(function (r) { return String(r) !== it.key; }).map(function (r) { return (r / 1000) + ' km ' + dep(sp.depth[String(r)][j]); }).join(', ');
    return '<br><b style="color:' + RISE + '">Flood test</b> (lab, TD ' + esc(C.tdName(it.r.id)) + ')' +
      '<br><span class="k">Behind a ' + (+it.key / 1000) + ' km plug</span> ' + dep(v) +
      (a != null ? '<br><span class="k">Lake</span> ' + Math.round(a).toLocaleString() + ' km²' : '') +
      (others ? '<br><span class="k">Other plugs</span> ' + others : '') + '<br><span class="k">Click to plug the river here</span>';
  }
  function labLegend() {
    if (!labOn() || !lab.items.length) return '';
    return '<span data-tip="Lab: how high water would pond behind a plug across the valley at each km before it found a way around (the flood test)"><i style="background:' + V('--land') + '"></i>Flood test</span>' +
      '<span data-tip="Lab: where the pond would be a wide, shallow basin (at least 20 m deep and 3 km², area/depth at least 0.1)"><i style="background:' + RISE + ';opacity:.75"></i>Basin behind the plug</span>' +
      '<span data-tip="Lab: the pour points the flood test discovers, best first (spill depth x lake area). Click one for its lake.">◆ Discovered pour point</span>' +
      (lab.items.some(function (it) { return it.L.line && /traced/.test(it.L.line); }) ?
        '<span data-tip="Lab, on the map: the river the flood test used, traced along the valley floor in the elevation data (the dataset\'s line is a ~450 m staircase that cuts across meanders). Where it leaves the dataset\'s line, the profile above is drawn along the dataset\'s line, the flood test along this one."><i style="background:' + TRACE + ';height:3px;vertical-align:3px"></i>Traced river</span>' : '');
  }
  // ---- the lake behind a discovered pour point, on the map
  function utmCode(epsg) {
    var code = 'EPSG:' + epsg;
    if (!proj4.defs(code)) {
      proj4.defs(code, '+proj=utm +zone=' + (epsg % 100) + (epsg >= 32700 ? ' +south' : '') + ' +datum=WGS84 +units=m +no_defs');
      ol.proj.proj4.register(proj4);
    }
    return code;
  }
  // The terrain grid (a PNG: elevation + z_offset in whole metres, red the high byte, green the low).
  function labGrid(it, g) {
    var L = it.L, key = L.id + '|' + g.file;
    if (lab.grids[key]) return lab.grids[key];
    var p = fetch(lab.base + g.file + '?h=' + it.h).then(function (r) { if (!r.ok) throw new Error('terrain HTTP ' + r.status); return r.blob(); })
      .then(function (b) { return createImageBitmap(b, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }); })
      .then(function (bmp) {
        var c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
        var cx = c.getContext('2d'); cx.drawImage(bmp, 0, 0);
        var px = cx.getImageData(0, 0, bmp.width, bmp.height).data, n = bmp.width * bmp.height, z = new Int32Array(n);
        for (var q = 0; q < n; q++) z[q] = (px[4 * q] << 8 | px[4 * q + 1]) - g.z_offset;
        var code = utmCode(g.epsg);
        var rc = L.lon.map(function (lo, i) { var xy = proj4('EPSG:4326', code, [lo, L.lat[i]]); return [Math.round((g.y1 - xy[1]) / g.res_m), Math.round((xy[0] - g.x0) / g.res_m)]; });
        return { g: g, z: z, w: bmp.width, h: bmp.height, rc: rc, code: code };
      });
    p.catch(function () { delete lab.grids[key]; });
    return (lab.grids[key] = p);
  }
  // A pour point measured again on the large-lake pass (a wider, coarser window), if this one was.
  function labBig(it, k) {
    var b = it.L.spill.big; if (!b || !b.outlets) return null;
    return b.outlets.find(function (o) { return o.k === k && String(o.r) === it.key; }) || null;
  }
  function labInfo(html) {
    var e = document.getElementById('wgp-lab-info'); if (!e) return;
    e.innerHTML = html || ''; e.style.display = html && !lab.hidden ? 'block' : 'none';
    var x = e.querySelector('.x'); if (x) x.onclick = function () { labClear(); drawProfile(); };
    root.querySelector('.side').classList.toggle('has-info', !!html && !lab.hidden);
  }
  function labPick(it, k) {
    if (typeof map === 'undefined') return;
    lab.sel = { it: it, k: k, level: null }; drawProfile();
    var L = it.L, kSt = L.spill.i[k], rM = +it.key, big = labBig(it, k), g = big && it.L.spill.big.grid ? it.L.spill.big.grid : L.spill.grid;
    var n = it.ranked.findIndex(function (o) { return o.k === k; }) + 1;
    var head = (n ? '<b>#' + n + '</b> of TD ' : '<b>Plug at km ' + it.S[k].toFixed(1) + '</b>, TD ') + esc(C.tdName(it.r.id)) +
      ' (lab) <button class="x" title="Clear the lake (Esc)">✖</button><br>';
    labInfo(head + 'Loading terrain…');
    labGrid(it, g).then(function (G) {
      if (!lab.sel || lab.sel.it !== it || lab.sel.k !== k) return;
      var bed = C.bedAt(L, kSt), sd = big && big.depth != null ? big.depth : it.Q.sd[k], finite = sd != null && sd !== it.NO;
      var held = C.heldLevel(G, kSt, L.s_km.length, rM, bed, finite ? sd : 300);   // never-fills too: the sea can still drain it
      var res = C.floodLake(G, kSt, L.s_km.length, rM, bed + held.above), m = res.mask, gg = G.g;
      var open = !finite || res.edge || (big && big.status && big.status !== 'bounded');
      if (res.cells) {
        var bx = res.box, bw = bx[3] - bx[2] + 1, bh = bx[1] - bx[0] + 1, col = res.reached ? [214, 39, 40] : [37, 125, 224];
        var c = lab.canvas || (lab.canvas = document.createElement('canvas')); c.width = bw; c.height = bh;
        var cx = c.getContext('2d'), img = cx.createImageData(bw, bh), a = img.data;
        for (var rr = 0; rr < bh; rr++) {
          var q0 = (bx[0] + rr) * G.w + bx[2], o = rr * bw * 4;
          for (var cc = 0; cc < bw; cc++, o += 4) if (m[q0 + cc]) { a[o] = col[0]; a[o + 1] = col[1]; a[o + 2] = col[2]; a[o + 3] = 150; }
        }
        cx.putImageData(img, 0, 0);
        var ext = [gg.x0 + bx[2] * gg.res_m, gg.y1 - (bx[1] + 1) * gg.res_m, gg.x0 + (bx[3] + 1) * gg.res_m, gg.y1 - bx[0] * gg.res_m];
        var src = new ol.source.ImageStatic({ url: c.toDataURL(), imageExtent: ext, projection: G.code });
        if (!lab.layer) { lab.layer = new ol.layer.Image({ source: src, zIndex: 99975 }); map.addLayer(lab.layer); }
        else { lab.layer.setSource(src); lab.layer.setVisible(!lab.hidden); }
      } else if (lab.layer) lab.layer.setVisible(false);
      if (!lab.plugSrc) {
        lab.plugSrc = new ol.source.Vector();
        var disc = new ol.style.Style({ stroke: new ol.style.Stroke({ color: '#191919', width: 2 }), fill: new ol.style.Fill({ color: 'rgba(244,114,48,.55)' }) });
        var hair = [new ol.style.Style({ stroke: new ol.style.Stroke({ color: 'rgba(255,255,255,.9)', width: 3.5 }) }),
          new ol.style.Style({ stroke: new ol.style.Stroke({ color: '#191919', width: 1.5 }) })];
        var pl = new ol.layer.Vector({ source: lab.plugSrc, zIndex: 99985, style: function (f) { return f.wgpKind === 'hair' ? hair : disc; } });
        map.addLayer(pl); clickThrough(pl); lab.plugLayer = pl;
      }
      var plug = ol.geom.Polygon.circular([L.lon[kSt], L.lat[kSt]], rM, 72).transform('EPSG:4326', map.getView().getProjection());
      lab.plugSrc.clear(); lab.plugSrc.addFeature(new ol.Feature(plug));
      // a cross-hair on it: the plug's centre (the river station plugged), reaching past its rim
      var pe = plug.getExtent(), cx = (pe[0] + pe[2]) / 2, cy = (pe[1] + pe[3]) / 2, rx = (pe[2] - pe[0]) * 0.75, ry = (pe[3] - pe[1]) * 0.75;
      [[[cx - rx, cy], [cx + rx, cy]], [[cx, cy - ry], [cx, cy + ry]]].forEach(function (seg) {
        var f = new ol.Feature(new ol.geom.LineString(seg)); f.wgpKind = 'hair'; lab.plugSrc.addFeature(f);
      });
      var fitE = plug.getExtent().slice();
      if (res.cells) ol.extent.extend(fitE, ol.proj.transformExtent(ext, G.code, map.getView().getProjection()));
      ourMove(); map.getView().fit(fitE, { padding: mapPad(), duration: 400, maxZoom: 13 });
      var area = res.cells * gg.res_m * gg.res_m / 1e6, depth = bed + held.above - res.minZ, ge = open ? '≥' : '';
      lab.sel.level = bed + held.above; lab.sel.over = res.reached; drawProfile();   // the water on the profile
      var chip = function (label, val) { return '<span class="wgp-chip">' + label + ' <b>' + val + '</b></span> '; };
      labInfo(head + chip('Plug', (rM / 1000) + ' km') + chip('Water', finite ? '+' + fmt(held.above) : 'never gets out') +
        (res.cells ? chip('Lake', ge + Math.round(area).toLocaleString() + ' km²') + chip('Depth', ge + fmt(depth)) + chip('Volume', ge + C.fmtVol(res.vol)) : '') +
        (open ? '<br>Open: the water reaches the edge of the area searched, so these are minimums.' : '') +
        (held.sea ? '<br>The water reaches the sea (or ground with no elevation) below the flood test\'s level, and runs off there: shown at the highest level that holds. The flood test missed this (data from before the fix); a rerun corrects it.' :
          held.leaked ? '<br>On this terrain the water gets around a little lower: shown at the highest level that holds.' : '') +
        (res.reached ? '<br>Red: the water gets around the plug.' : '') +
        '<br>Elevation: ' + esc(L.dem_key === '3dep' ? 'USGS 3DEP' : L.dem_key === 'cop30' ? 'Copernicus GLO-30' : (L.dem || '?')) + ', ' + gg.res_m + ' m grid.');
    }).catch(function (e) { if (lab.sel && lab.sel.it === it) labInfo(head + 'Could not load the terrain (' + esc(e.message) + ').'); });
  }
  function labClear() {
    lab.sel = null;
    if (lab.layer) lab.layer.setVisible(false);
    if (lab.plugSrc) lab.plugSrc.clear();
    labInfo('');
  }
  function labOn() { return LAB && !lab.hidden; }
  // The traced river of each TD's flood test, on the map (purple over the dataset's lines).
  var TRACE = '#8e3fb0';
  function labTrace() {
    if (typeof map === 'undefined' || typeof ol === 'undefined') return;
    if (!lab.traceLayer) {
      lab.traceSrc = new ol.source.Vector();
      lab.traceLayer = new ol.layer.Vector({ source: lab.traceSrc, zIndex: 99978, style: [
        new ol.style.Style({ stroke: new ol.style.Stroke({ color: 'rgba(255,255,255,0.85)', width: 4.5 }) }),
        new ol.style.Style({ stroke: new ol.style.Stroke({ color: TRACE, width: 2 }) })] });
      map.addLayer(lab.traceLayer); clickThrough(lab.traceLayer);
    }
    lab.traceSrc.clear();
    lab.items.forEach(function (it) {
      var L = it.L; if (!L.line || !/traced/.test(L.line)) return;
      var f = new ol.Feature(new ol.geom.LineString(L.lon.map(function (lo, i) { return ol.proj.fromLonLat([lo, L.lat[i]]); })));
      f.wgpKind = 'trace'; lab.traceSrc.addFeature(f);
    });
    lab.traceLayer.setVisible(!lab.hidden);
  }
  // Click anywhere on the profile (lab): plug the river at the nearest flood-test point and
  // flood its lake, as a diamond does. Only within a TD's lake window (60 km above to 40 km below
  // its pour point): elsewhere there is no flood test.
  function labPlugAt(s0) {
    if (!labOn() || !D) return;
    var best = null;
    lab.items.forEach(function (it) {
      var tol = Math.max(1, (D.station_m || 0) / 1000);
      it.S.forEach(function (s, j) { var d = Math.abs(s - s0); if (d <= tol && it.Q.sd[j] != null && (!best || d < best.d)) best = { it: it, j: j, d: d }; });
    });
    if (!best) { toast(lab.items.length ? 'No flood test here: it covers about 60 km above to 40 km below each pour point' : 'No lake data on this river'); return; }
    ppSel = { s: best.it.S[best.j], kind: 'lab', key: 'lab|' + best.it.r.id + '|' + best.j };   // ← / → go on from here
    labPick(best.it, best.j);
  }
  // The plug on the profile: a line at it, and the lake behind it (its level, from the plug
  // upstream until the river bed rises above it).
  function labPlugMark(svg) {
    var sl = lab.sel; if (!sl || !D) return;
    svg = el('g', { style: 'pointer-events:none' }, svg);   // the chart under it keeps the mouse
    var s = sl.it.S[sl.k]; if (s == null) return;
    var base = H - M.b, col = sl.over ? '#d62728' : BED_LINE;
    if (sl.level != null) {
      var i = nearestIdx(s), a = i;
      while (a > 0 && D.bed[a - 1] != null && D.bed[a - 1] < sl.level) a--;
      var yl = Y(sl.level), d = 'M' + X(D.s_km[a]).toFixed(1) + ',' + yl.toFixed(1) + 'L' + X(s).toFixed(1) + ',' + yl.toFixed(1);
      for (var q = i; q >= a; q--) if (D.bed[q] != null) d += 'L' + X(D.s_km[q]).toFixed(1) + ',' + Y(Math.min(D.bed[q], sl.level)).toFixed(1);
      el('path', { class: 'wgp-lab-water', d: d + 'Z', fill: col, 'fill-opacity': 0.35, 'clip-path': 'url(#wgp-clip)' }, svg);
      el('line', { x1: X(D.s_km[a]), x2: X(s), y1: yl, y2: yl, stroke: col, 'stroke-width': 1.5, 'clip-path': 'url(#wgp-clip)' }, svg);
      el('text', { x: X(s) - 4, y: yl - 4, 'text-anchor': 'end', style: 'fill:' + col + ';font-weight:600;paint-order:stroke;stroke:#fff;stroke-width:3px' }, svg).textContent =
        'lake ' + fmt(sl.level) + ' asl';
    }
    if (s >= view[0] && s <= view[1]) {
      el('line', { class: 'wgp-lab-plug', x1: X(s), x2: X(s), y1: M.t, y2: base, stroke: '#191919', 'stroke-width': 2, 'stroke-dasharray': '4 3' }, svg);
      el('text', { x: X(s) + 4, y: base - 6, style: 'fill:#191919;font-weight:600;paint-order:stroke;stroke:#fff;stroke-width:3px' }, svg).textContent = 'plug';
    }
  }
  // Show / hide everything of the lab view (the flood test, the pour points it discovers, the
  // lake on the map), to compare with the plain profile without leaving it. Key: L.
  function labShow(on) {
    lab.hidden = !on;
    var b = document.getElementById('wgp-labshow');
    if (b) { b.classList.toggle('on', on); b.textContent = on ? 'Lakes: shown' : 'Lakes: hidden'; }
    if (lab.layer) lab.layer.setVisible(on && !!lab.sel);
    if (lab.plugLayer) lab.plugLayer.setVisible(on);
    if (lab.traceLayer) lab.traceLayer.setVisible(on);
    var info = document.getElementById('wgp-lab-info');
    if (info) { info.style.display = on && info.innerHTML ? 'block' : 'none'; root.querySelector('.side').classList.toggle('has-info', on && !!info.innerHTML); }
    var rr = document.getElementById('wgp-rise-row'); if (rr) rr.style.display = on ? '' : 'none';
    riseShow();
    if (D) { drawAll(); seaApply(true); }
  }

  // ------------------------------------------------------------ water above the river (lab)
  // Like the sea level, but measured from the river instead of the sea: water h above the
  // river's water line all along it (its bed's lowest point within ±0.5 km). On the map, the
  // ground lower than that within 30 km of the river, each spot against the nearest point of
  // the river (as the crow flies, not along the valleys), from the same elevation tiles as the
  // sea. At a TD the valleys above and below the ridge fill while the ridge stays dry across
  // the river; in a canyon the water stays one ribbon.
  var RISE_FILL = '#14a3a3', RISE_LINE = '#0b7373', RISE_KM = 30, MERC = 20037508.342789244;
  var rise = { h: 0, top: 300, layer: null, base: null, A: null, raf: 0 };
  function riseOn() { return labOn() && rise.h > 0 && !!D && !!rise.base; }
  function riseTop() {
    var hi = -Infinity; if (!riseOn()) return hi;
    for (var i = 0; i < D.s_km.length; i++) if (D.s_km[i] >= view[0] && D.s_km[i] <= view[1] && rise.base[i] != null) hi = Math.max(hi, rise.base[i] + rise.h);
    return hi;
  }
  function riseRiver() {   // a river opened
    if (!LAB || !D) return;
    rise.base = C.riverBase(D.bed, D.s_km, 0.5);
    rise.A = typeof ol === 'undefined' ? null : C.riverAnchors(D.lon, D.lat, rise.base, D.s_km, 0.5, function (lo, la) { return ol.proj.fromLonLat([lo, la]); });
    if (rise.layer && rise.A) rise.layer.setSource(riseSource());
    riseApply(true);
  }
  function riseSource() {
    var A = rise.A, N = 256;
    return new ol.source.DataTile({
      maxZoom: 15, interpolate: false, wrapX: false,
      attributions: 'Water above the river: elevation from <a href="https://registry.opendata.aws/terrain-tiles/" target="_blank">AWS Terrain Tiles</a>',
      loader: function (z, x, y) {
        var res = 2 * MERC / Math.pow(2, z) / N, x0 = -MERC + x * N * res, y0 = MERC - y * N * res, span = N * res;
        var lat = ol.proj.toLonLat([x0 + span / 2, y0 - span / 2])[1], R = RISE_KM * 1000 / Math.cos(lat * Math.PI / 180);
        var stride = Math.max(1, Math.round(res * 2 / 500)), sub = { x: [], y: [], z: [] }, out = new Uint8Array(N * N * 4);
        for (var k = 0; k < A.x.length; k += stride) {
          if (A.x[k] > x0 - R && A.x[k] < x0 + span + R && A.y[k] < y0 + R && A.y[k] > y0 - span - R) { sub.x.push(A.x[k]); sub.y.push(A.y[k]); sub.z.push(A.z[k]); }
        }
        if (!sub.x.length) return Promise.resolve(out);        // far from the river: nothing to fetch
        return fetch('https://s3.amazonaws.com/elevation-tiles-prod/terrarium/' + z + '/' + x + '/' + y + '.png')
          .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.blob(); })
          .then(function (b) { return createImageBitmap(b, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }); })
          .then(function (bmp) {
            var c = document.createElement('canvas'); c.width = N; c.height = N;
            var cx = c.getContext('2d'); cx.drawImage(bmp, 0, 0, N, N);
            var px = cx.getImageData(0, 0, N, N).data, elev = new Float32Array(N * N);
            for (var q = 0; q < N * N; q++) elev[q] = px[4 * q] * 256 + px[4 * q + 1] + px[4 * q + 2] / 256 - 32768;
            var hh = C.aboveRiver(elev, N, N, x0, y0, res, sub, R);
            for (q = 0; q < N * N; q++) {                       // back to Terrarium, alpha: near the river
              var v = hh[q]; if (!(v === v)) continue;
              v = Math.max(0, Math.min(65535.99, v + 32768)); var iv = Math.floor(v);
              out[4 * q] = iv >> 8; out[4 * q + 1] = iv & 255; out[4 * q + 2] = Math.floor((v - iv) * 256); out[4 * q + 3] = 255;
            }
            return out;
          }).catch(function () { return out; });
      } });
  }
  function riseLayer() {
    if (rise.layer || typeof map === 'undefined' || !ol.layer.WebGLTile || !rise.A) return rise.layer;
    rise.layer = new ol.layer.WebGLTile({ source: riseSource(), zIndex: 99961, visible: false,
      style: { variables: { h: rise.h }, color: ['case', ['all', ['>', ['band', 4], 0], ['<=', SEA_ELEV, ['var', 'h']]], [20, 163, 163, 0.55], [0, 0, 0, 0]] } });
    map.addLayer(rise.layer);
    return rise.layer;
  }
  function riseShow() {
    var on = root.classList.contains('open') && riseOn(), L = on ? riseLayer() : rise.layer;
    if (L) L.setVisible(on);
  }
  function riseApply(now) {
    var sl = document.getElementById('wgp-rise'); if (!sl) return;
    sl.max = Math.max(rise.top, Math.ceil(rise.h)); sl.value = rise.h;
    document.getElementById('wgp-rise-v').textContent = rise.h > 0 ? '+' + fmt(rise.h) : 'off';
    riseShow();
    if (rise.layer) rise.layer.updateStyleVariables({ h: rise.h });
    if (!D) return;
    cancelAnimationFrame(rise.raf);
    var draw = function () { drawProfile(); legend(); };
    if (now) draw(); else rise.raf = requestAnimationFrame(draw);
  }
  function setRise(v) { rise.h = Math.max(0, Math.min(3000, v)); riseApply(); }
  function riseProfile(plot, S, i0, i1) {   // on the profile: the water's line above the bed
    if (!riseOn()) return;
    var B = rise.base, top = '', bot = '';
    for (var i = i0; i <= i1; i++) if (B[i] != null) top += (top ? 'L' : 'M') + X(S[i]).toFixed(1) + ',' + Y(B[i] + rise.h).toFixed(1);
    for (i = i1; i >= i0; i--) if (B[i] != null) bot += 'L' + X(S[i]).toFixed(1) + ',' + Y(B[i]).toFixed(1);
    if (!top) return;
    el('path', { class: 'wgp-rise', d: top + bot + 'Z', fill: RISE_FILL, 'fill-opacity': 0.35 }, plot);
    el('path', { d: top, fill: 'none', stroke: RISE_LINE, 'stroke-width': 1.5 }, plot);
  }
  if (LAB) {
    var tag = document.createElement('span'); tag.id = 'wgp-labtag'; tag.textContent = 'LAB';
    var sub = document.getElementById('wgp-sub'); sub.parentNode.insertBefore(tag, sub);
    var showBtn = document.createElement('button'); showBtn.id = 'wgp-labshow'; showBtn.className = 'on'; showBtn.textContent = 'Lakes: shown';
    showBtn.setAttribute('data-tip', 'Show or hide the lab view: the flood test, the pour points it discovers and the lake on the map (L). Click the profile to plug the river there.');
    showBtn.onclick = function () { labShow(lab.hidden); };
    sub.parentNode.insertBefore(showBtn, sub);
    var rr = document.createElement('div'); rr.className = 'tools'; rr.id = 'wgp-rise-row';
    rr.innerHTML = '<span data-tip="Lab: water this high above the river all along it. On the map, the ground lower than that within 30 km of the river, each spot measured against the nearest point of the river (as the crow flies). At a TD the valleys above and below the ridge fill while the ridge stays dry across the river; in a canyon the water stays one ribbon.">Water above the river</span>' +
      '<button id="wgp-rise-dn" aria-label="Lower the water" data-tip="Lower the water by 10 (Shift: by 1)">−</button>' +
      '<input type="range" id="wgp-rise" min="0" max="300" step="1" value="0">' +
      '<button id="wgp-rise-up" aria-label="Raise the water" data-tip="Raise the water by 10 (Shift: by 1)">+</button><b id="wgp-rise-v">off</b>';
    var seaRow = document.getElementById('wgp-sea-row'); seaRow.parentNode.insertBefore(rr, seaRow.nextSibling);
    document.getElementById('wgp-rise').addEventListener('input', function () { setRise(+this.value); });
    [['wgp-rise-dn', -1], ['wgp-rise-up', 1]].forEach(function (b) {
      var btn = document.getElementById(b[0]), hold = 0, rep = 0;
      var step1 = function (ev) { setRise(rise.h + b[1] * (ev.shiftKey ? 1 : 10) * (ft ? 0.3048 : 1)); };
      var stop = function () { clearTimeout(hold); clearInterval(rep); };
      btn.addEventListener('pointerdown', function (ev) {
        step1(ev); stop();
        hold = setTimeout(function () { rep = setInterval(function () { step1(ev); }, 90); }, 400);
      });
      ['pointerup', 'pointerleave', 'pointercancel'].forEach(function (e) { btn.addEventListener(e, stop); });
      btn.addEventListener('click', function (ev) { if (ev.detail === 0) step1(ev); });
    });
    var info = document.createElement('div'); info.id = 'wgp-lab-info'; info.className = 'cap';
    var side = root.querySelector('.side'); side.insertBefore(info, side.firstChild);
    style.textContent += '#wgp-labtag { background:' + RISE + '; color:#fff; font:700 10px sans-serif; padding:2px 5px; border-radius:3px; margin-right:6px; letter-spacing:.05em; }' +
      '#wgp-labshow { font-size:11px; padding:1px 7px; margin-right:8px; border:1px solid #ccc; border-radius:3px; background:#fff; color:#888; cursor:pointer; }' +
      '#wgp-labshow.on { border-color:' + RISE + '; color:' + RISE + '; font-weight:600; }' +
      '#wgp-lab-info { display:none; padding:6px 0 4px; line-height:1.6; border-bottom:1px solid #eee; }' +
      '#wgp-lab-info .x { border:0; background:none; color:#888; cursor:pointer; float:right; font-size:12px; }' +
      '#wgp-lab-info .wgp-chip { display:inline-block; background:#f3f1ec; border-radius:3px; padding:0 5px; white-space:nowrap; }';
    labStatus('');
    document.addEventListener('keydown', function (e) {   // L: show / hide the lab view
      if ((e.key !== 'l' && e.key !== 'L') || e.metaKey || e.ctrlKey || e.altKey || !root.classList.contains('open')) return;
      if (e.target && (/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) || e.target.isContentEditable)) return;
      e.preventDefault(); labShow(lab.hidden);
    });
    document.addEventListener('keydown', function (e) {   // Esc clears the lake before it closes the tray
      if (e.key === 'Escape' && lab.sel && !lab.hidden && root.classList.contains('open')) { e.preventDefault(); e.stopImmediatePropagation(); labClear(); drawProfile(); }
    }, true);
  }

  // ------------------------------------------------------------ ← / →: from pour point to pour point
  // ← the next pour point upstream, → downstream: the dataset's (red dots) and, in the lab view,
  // the discovered ones (diamonds; going to one floods its lake). The profile pans to keep it in
  // view (at the same zoom), the map centres on it, and the tip shows the heights there.
  var ppSel = null;   // {s, kind: 'pp' | 'lab', key, ...}
  function ppList() {
    var out = [];
    ((D && D.td && D.td.reaches) || []).forEach(function (r) { if (r.pp != null) out.push({ s: r.pp, kind: 'pp', key: 'pp|' + r.id, r: r }); });
    if (labOn()) lab.items.forEach(function (it) {
      it.ranked.forEach(function (o, n) { if (it.S[o.k] != null) out.push({ s: it.S[o.k], kind: 'lab', key: 'lab|' + it.r.id + '|' + o.k, it: it, k: o.k, n: n + 1 }); });
    });
    return out.sort(function (a, b) { return a.s - b.s || (a.kind === 'pp' ? -1 : 1); });
  }
  function stepPP(dir) {
    var list = ppList(); if (!list.length) { toast('No pour points on this river'); return; }
    var j = ppSel ? list.findIndex(function (p) { return p.key === ppSel.key; }) : -1, next;
    if (j >= 0) next = list[j + dir];
    else {
      var from = ppSel ? ppSel.s : (view[0] + view[1]) / 2;
      next = dir > 0 ? list.find(function (p) { return p.s > from + 1e-6; })
                     : list.slice().reverse().find(function (p) { return p.s < from - 1e-6; });
    }
    if (!next) { toast(dir > 0 ? 'No pour point farther downstream' : 'No pour point farther upstream'); return; }
    goPP(next);
  }
  function goPP(p) {
    ppSel = p; syncSel();
    var w = view[1] - view[0], a = D.s_km[0], b = D.s_km[D.s_km.length - 1];
    if (p.s < view[0] + w * 0.05 || p.s > view[1] - w * 0.05) {
      var lo = Math.max(a, Math.min(b - w, p.s - w / 2)); view = [lo, Math.min(b, lo + w)];
    }
    var i = nearestIdx(p.s);
    if (p.kind === 'lab') labPick(p.it, p.k);          // floods its lake and fits the map to it
    else {
      if (LAB) labClear();
      drawProfile();
      if (typeof map !== 'undefined') {
        var v = map.getView();
        ourMove(); v.animate({ center: ol.proj.fromLonLat([D.lon[i], D.lat[i]]), zoom: Math.max(v.getZoom() || 0, 10), duration: 300 });
      }
    }
    if (hov) hoverAt(X(D.s_km[i]));                     // the tip and map dot there
  }
  document.addEventListener('keydown', function (ev) {
    if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
    if (!D || !root.classList.contains('open') || ev.metaKey || ev.ctrlKey || ev.altKey || ev.shiftKey) return;
    var t = ev.target;
    if (t && (/^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName) || t.isContentEditable || (t.closest && t.closest('.ol-viewport')))) return;
    ev.preventDefault(); stepPP(ev.key === 'ArrowRight' ? 1 : -1);
  });

  // ------------------------------------------------------------ the map's features in the tray
  // A click on the map (index.html) hands over what is under it: [{props, layer: its name}].
  // A TD (its reach or its pour point) opens its river on the Profile tab (Details: its
  // attributes) with the TD chosen (marked on the profile);
  // several TDs give a list to choose from first. Another feature opens its river if it has
  // a profile, else the Details tab alone.
  var det = null;   // {td, river, reach, pp} or {river, other}: the attributes of what was tapped
  var KIND = function (title) { return /^TD reach$/.test(title) ? 'reach' : /^Pour points/.test(title) ? 'pp' : 'other'; };
  function clean(p) { var o = {}; for (var k in p) if (k !== 'geometry' && k !== 'id' && p[k] != null && String(p[k]).trim() !== '') o[k] = p[k]; return o; }
  function selTD() { return ppSel && ppSel.kind === 'pp' ? ppSel.r.id : null; }
  function ppFor(td) {
    var r = ((D && D.td && D.td.reaches) || []).find(function (x) { return x.id === td; });
    return r && r.pp != null ? { s: r.pp, kind: 'pp', key: 'pp|' + r.id, r: r } : null;
  }
  function syncSel() {
    var c = document.getElementById('wgp-td'), id = selTD();
    // a phone's header has room for the TD's own number only (its river's id is the river's)
    var short = id && D && C.tdName(id).indexOf(D.id + ' - ') === 0 ? C.tdName(id).slice(D.id.length + 3) : null;
    c.textContent = id ? 'TD ' + (isPhone() && short ? short : C.tdName(id)) : ''; c.classList.toggle('on', !!id);
    c.setAttribute('aria-label', id ? 'TD ' + C.tdName(id) : '');
    renderDet();
  }
  // choose a TD of the open river (null: none), keeping the profile's zoom unless it is out of view
  function selectTD(td) {
    if (!D) return;
    var p = td ? ppFor(td) : null;
    ppSel = p;
    if (p && view && (p.s < view[0] || p.s > view[1])) {
      var w = view[1] - view[0], a = D.s_km[0], b = D.s_km[D.s_km.length - 1], lo = Math.max(a, Math.min(b - w, p.s - w / 2));
      view = [lo, Math.min(b, lo + w)];
    }
    if (LAB) labClear();
    syncSel(); drawAll();
    var u = new URL(location.href);                       // the address bar keeps the TD (a link to it)
    if (u.searchParams.get('river') === D.id) {
      if (selTD()) u.searchParams.set('td', selTD()); else u.searchParams.delete('td');
      var url = u.origin + u.pathname + '?' + u.searchParams.toString().replace(/\+/g, '%20');
      if (url !== location.href) history.replaceState(history.state, '', url);
    }
  }
  function pick(hits) {
    if (drawInt) return;                                 // drawing a region: clicks are its corners
    var groups = {}, order = [], other = null;
    hits.forEach(function (h) {
      var pr = clean(h.props || {}), k = KIND(h.layer || ''), td = pr.TD_INDEX_NO;
      if (k !== 'other' && td) {
        var g = groups[td] || (order.push(td), groups[td] = { td: td, river: pr.STREAM_INDEX_NO });
        g[k] = pr; if (!g.river) g.river = pr.STREAM_INDEX_NO;
      } else if (!other) other = pr;
    });
    if (order.length === 1) return openTD(groups[order[0]]);
    if (order.length > 1) return showPicker(order.map(function (id) { return groups[id]; }));
    if (other) openOther(other);
  }
  function openTD(g) {
    det = g; curTab = tabChosen || 'prof'; root.classList.remove('picking', 'no-prof'); layout();
    if (!g.river) { openInfo(); return; }
    if (D && currentId === g.river) { root.classList.add('open'); selectTD(g.td); return; }
    go(g.river, g.td, true);
  }
  function openOther(pr) {
    var id = pr.STREAM_INDEX_NO;
    det = { river: id, other: pr };
    var has = function (rows) { return id && rows.some(function (r) { return r.id === id; }); };
    loadRivers().then(function (rows) {
      if (det && det.other !== pr) return;               // tapped something else since
      if (!has(rows)) { openInfo(); return; }
      curTab = tabChosen || 'prof'; layout();
      if (D && currentId === id) { root.classList.remove('picking', 'no-prof'); selectTD(null); } else go(id, null, true);
    }, function () { openInfo(); });
  }
  // the Details tab alone: a feature whose river has no profile
  function openInfo() {
    seq++; currentId = null; D = null; ppSel = null; if (mapSrc) mapSrc.clear(); hoverDot = null;
    if (LAB) { lab.seq++; lab.items = []; labClear(); labTrace(); }
    clearSvgs(); root.classList.remove('picking'); root.classList.add('open', 'no-prof');
    var pr = det.other || det.reach || det.pp || {};
    document.getElementById('wgp-title').textContent = riverName(pr.RIVER_NAME || pr.NAME, null, pr.MAIN_RIV_NAME);
    document.getElementById('wgp-sub').textContent = '';
    syncSel(); syncList(); seaReset(); riseShow();
    if (new URLSearchParams(location.search).get('river')) {
      var u = riverLink(null, null); if (u !== location.href) history.pushState({ river: null }, '', u);
    }
  }
  function showPicker(gs) {
    var box = document.getElementById('wgp-pick');
    box.innerHTML = '<div class="hd">' + gs.length + ' TDs here' + (D ? ' <button data-back="1">Back to the profile</button>' : '') + '</div>' +
      gs.map(function (g, n) {
        var pr = g.reach || g.pp || {};
        return '<button class="opt" data-n="' + n + '"><b>TD ' + esc(C.tdName(g.td)) + '</b> · ' + esc(riverName(pr.RIVER_NAME, null, pr.MAIN_RIV_NAME)) +
          '<span>' + esc([pr.ID_METHOD, pr.MAIN_BAS_NAME && pr.MAIN_BAS_NAME + ' basin'].filter(Boolean).join(' · ')) + '</span></button>';
      }).join('');
    box.onclick = function (e) {
      var b = e.target.closest('button'); if (!b) return;
      if (b.dataset.back) { root.classList.remove('picking'); if (D) requestAnimationFrame(drawAll); return; }
      openTD(gs[+b.dataset.n]);
    };
    if (!D && !root.classList.contains('no-prof')) {
      document.getElementById('wgp-title').textContent = 'Choose a TD'; document.getElementById('wgp-sub').textContent = '';
    }
    root.classList.add('open', 'picking');
  }
  // a TD's attributes, from what was tapped or else from the map's layers (loaded there)
  function tdProps(td) {
    if (det && det.td === td) return det;
    var find = function (lyr) {
      var f = typeof lyr !== 'undefined' && lyr && lyr.getSource && lyr.getSource().getFeatures().find(function (x) { return x.get('TD_INDEX_NO') === td; });
      return f ? clean(f.getProperties()) : null;
    };
    return { td: td, reach: find(window.reachLayer), pp: find(window.ppLayer) };
  }
  function table(pr) {
    return '<div class="attrs">' + Object.keys(pr).map(function (k) { return '<div><b title="' + esc(k) + '">' + esc(k) + '</b><span>' + esc(String(pr[k])) + '</span></div>'; }).join('') + '</div>';
  }
  function feedbackUrl(name, id) {
    var title = 'Comment / Correction for Reach: ' + name + ' (' + id + ')';
    var body = '### Reach Comment / Correction / Report Error\n\n' +
      '- **River / Reach Name:** ' + name + '\n' +
      '- **Database Index No / ID:** ' + id + '\n' +
      '- **Feedback Type:** [ ] Comment / General Discussion  [ ] Incorrect Name  [ ] Transverse Classification Error  [ ] Other\n\n' +
      '**Comments / proposed correction:**\n[Please describe your comment or what needs to be changed]\n\n' +
      '--- *Submitted interactively via watergaps.com map*';
    return 'https://github.com/Watergaps/watergaps/issues/new?title=' + encodeURIComponent(title) + '&body=' + encodeURIComponent(body) + '&labels=data-correction';
  }
  // The Details tab: a summary of what was chosen in plain words, then "All attributes" (the
  // dataset's fields as they are), folded unless asked for (remembered while the page is open).
  var allOpen = (function () { try { return localStorage.getItem('wgp-allattrs') === '1'; } catch (e) { return false; } })();
  function renderDet() {
    var box = document.getElementById('wgp-det'); if (!box) return;
    var td = selTD(), name, id, l1 = [], l2 = [], raw = '', note = '';
    var fact = function (k, v) { if (v != null && String(v).trim() !== '') l2.push('<span class="k">' + k + '</span> ' + esc(String(v))); };
    var where = function (pr, rank) {
      var basin = pr.MAIN_BAS_NAME ? pr.MAIN_BAS_NAME + ' basin' : '', cont = pr.CONTINENT ? (CONT[pr.CONTINENT] || pr.CONTINENT) : '';
      rank = rank || pr.STREAM_RANK;
      if (rank === 'Tributary' && pr.MAIN_RIV_NAME) l1.push('tributary of the ' + esc(pr.MAIN_RIV_NAME));
      else if (rank) l1.push(esc(String(rank).toLowerCase()) + ' river');
      if (basin || cont) l1.push(esc([basin, cont].filter(Boolean).join(', ')));
    };
    if (td) {
      var p = tdProps(td), pr = Object.assign({}, p.pp || {}, p.reach || {});
      var r = ppFor(td) && ppFor(td).r;
      name = pr.RIVER_NAME || (D && D.meta && D.meta.RIVER_NAME) || 'Unnamed river'; id = td;
      l1.push('<span class="td">TD ' + esc(C.tdName(td)) + '</span>'); where(pr);
      if (r && r.from != null && r.to != null) fact('Reach', fmtKm(r.to - r.from) + ' (km ' + Math.round(r.from).toLocaleString() + '–' + Math.round(r.to).toLocaleString() + ')');
      if (p.pp && p.pp.ELEVATION != null && isFinite(+p.pp.ELEVATION)) fact('Pour point', fmt(+p.pp.ELEVATION) + ' asl');
      fact('Found by', pr.ID_METHOD || (r && r.method));
      fact('Dam', pr.DAM_NAME);
      fact('Rock', pr.COMB_HYDROL_LITHOL);
      fact('Tectonics', pr.TECTONIC_SETTING);
      if (+pr.ENDORHEIC === 1) l2.push('ends inland');
      if (+pr.GLACIAL === 1) l2.push('glacial');
      raw = (p.reach ? '<h4>TD reach</h4>' + table(p.reach) : '') + (p.pp ? '<h4>Pour point</h4>' + table(p.pp) : '');
      if (!p.reach && !p.pp) note = 'The dataset\'s fields for this TD come from the map: zoom in to it, or click it there.';
    } else if (det && det.other && (!D || det.river === currentId)) {
      var o = det.other; name = o.RIVER_NAME || o.NAME || 'Unnamed'; id = o.DATABASE_INDEX_NO || o.TD_INDEX_NO || o.STREAM_INDEX_NO || '';
      where(o);
      if (!D) note = 'This river has no profile: only rivers with a TD have one.';
      raw = '<h4>Feature</h4>' + table(o);
    } else if (D) {
      var m = clean(Object.assign({ STREAM_INDEX_NO: D.id }, D.meta || {})), sm = D.summary || {};
      name = m.RIVER_NAME || m.NAME || 'Unnamed river'; id = D.id;
      where(m);
      fact('Length', fmtKm(sm.len_km)); fact('From', fmt(sm.src) + ' to ' + fmt(sm.mouth) + (sm.endo ? ', ending inland' : ' at the mouth'));
      fact('TDs', ((D.td && D.td.reaches) || []).length);
      note = 'No TD chosen: click one on the map, or step to one with ← →.';
      raw = '<h4>River</h4>' + table(m);
    } else if (det && (det.reach || det.pp)) {
      var q = Object.assign({}, det.pp || {}, det.reach || {}); name = q.RIVER_NAME || 'Unnamed river'; id = det.td;
      l1.push('<span class="td">TD ' + esc(C.tdName(det.td)) + '</span>'); where(q);
      raw = (det.reach ? '<h4>TD reach</h4>' + table(det.reach) : '') + (det.pp ? '<h4>Pour point</h4>' + table(det.pp) : '');
    }
    if (!name) { box.innerHTML = ''; fitDet(); return; }
    box.innerHTML = '<div class="top"><div class="sum"><div class="l1"><b>' + esc(name) + '</b>' + (l1.length ? ' · ' + l1.join(' · ') : '') + '</div>' +
      (l2.length ? '<div class="l2">' + l2.join(' · ') + '</div>' : '') + (note ? '<p class="note">' + esc(note) + '</p>' : '') + '</div>' +
      '<a class="fb" target="_blank" rel="noopener" href="' + esc(feedbackUrl(name, id)) + '">💬 Comment / Suggest correction / Report error</a></div>' +
      (raw ? '<details' + (allOpen || (!D && !td) ? ' open' : '') + '><summary>All attributes</summary>' + raw + '</details>' : '');
    var dt = box.querySelector('details');
    if (dt) {
      // the choice is kept on the click itself (the toggle event comes later, by when Details may
      // have been drawn again)
      dt.querySelector('summary').addEventListener('click', function () {
        if (D || td) { allOpen = !dt.open; try { localStorage.setItem('wgp-allattrs', allOpen ? '1' : '0'); } catch (x) {} }
      });
      dt.addEventListener('toggle', fitDet);
    }
    fitDet();
  }
  // On a desktop the tray fits Details (no taller than its height on the Profile tab), so the
  // map gets the rest; the Profile tab gets its height back.
  function fitDet() {
    if (isPhone()) return;
    var on = root.classList.contains('open') && (root.classList.contains('tab-det') || root.classList.contains('no-prof')) && !root.classList.contains('picking');
    var full = trayH ? trayH + 'px' : '';
    if (!on) { if (root.dataset.fit) { root.style.height = full; root.style.minHeight = ''; delete root.dataset.fit; } return; }
    root.style.height = full;
    var max = root.getBoundingClientRect().height, box = document.getElementById('wgp-det');
    var last = box.lastElementChild; if (!last) return;
    // what the tray needs: from its top to the end of the content, and the box's bottom padding
    var need = last.getBoundingClientRect().bottom + box.scrollTop - root.getBoundingClientRect().top + 12;
    root.style.minHeight = '0'; root.style.height = Math.round(Math.min(max, need)) + 'px'; root.dataset.fit = '1';
  }

  // ------------------------------------------------------------ public API
  window.WGProfile = {
    /** What is under a click on the map: [{props, layer: the layer's title}] (see pick). */
    pick: pick,
    /** A short notice (the place a search found). */
    notice: function (msg) { toast(msg); },
    link: riverLink,
    open: open,
    close: close,
  };
})();
