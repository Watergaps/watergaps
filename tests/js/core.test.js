// Unit tests for wgp-core.js (the page's pure logic). Run: node --test tests/js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../../wgp-core.js');

// ---------------------------------------------------------------- helpers
test('niceTicks: round steps covering the range', () => {
  assert.deepEqual(C.niceTicks(0, 100, 5), [0, 20, 40, 60, 80, 100]);
  assert.deepEqual(C.niceTicks(237, 412, 4), [250, 300, 350, 400]);
  assert.deepEqual(C.niceTicks(5, 5, 4), [5]);
});

test('esc and the river name', () => {
  assert.equal(C.esc('<a href="x">&</a>'), '&lt;a href=&quot;x&quot;&gt;&amp;&lt;/a&gt;');
  assert.equal(C.riverName(null, null, 'Ural'), 'Tributary of the Ural');
  assert.equal(C.riverName('Sakay', 'Sakaỳ', 'X'), 'Sakay');
  assert.equal(C.riverName(null, 'From OSM', null), 'From OSM');
  assert.equal(C.riverName(null, null, null), 'Unnamed river');
});

// ---------------------------------------------------------------- regions
test('region shapes survive a link: encode, decode, same shape', () => {
  const poly = [[43.9, -11.1], [47.6, -11.9], [54.2, -21.2], [49.0, -26.7], [44.3, -27.4]];
  const s = C.encodePoly(poly);
  assert.equal(s, '43900,-11100,3700,-800,6600,-9300,-5200,-5500,-4700,-700');
  assert.deepEqual(C.decodePoly(s), poly);
  assert.equal(C.encodePoly(C.decodePoly(s)), s);        // stable: the shared shape is recognised as the same
});

test('decodePoly rejects what is not a shape', () => {
  for (const bad of ['', '1,2,3,4', '1,2,3,4,5', '1,2,x,4,5,6', 'NaN,1,2,3,4,5']) assert.equal(C.decodePoly(bad), null, bad);
});

test('inside a region: bounding box, then the drawn shape (ray casting)', () => {
  const L = [[0, 0], [10, 0], [10, 10], [5, 3], [0, 10]];   // concave: a notch from the top
  const g = { bbox: C.polyBox(L), poly: L };
  assert.deepEqual(g.bbox, [0, 0, 10, 10]);
  assert.equal(C.inRegion({ lon: 2, lat: 2 }, g), true);
  assert.equal(C.inRegion({ lon: 5, lat: 8 }, g), false);  // in the notch
  assert.equal(C.inRegion({ lon: 11, lat: 2 }, g), false); // outside the box
  assert.equal(C.inRegion({ lon: 2, lat: 2 }, null), false);
});

// ---------------------------------------------------------------- search
test('search ignores how id parts are separated', () => {
  const id = C.searchText('70598017 - 1');
  for (const q of ['70598017-1', '70598017 1', '70598017_1', '70598017']) assert.ok(id.includes(C.searchText(q)), q);
});

// ---------------------------------------------------------------- links
test('a river link carries the view and survives parsing', () => {
  const url = C.riverLink('http://x/map/?rivers=out/', '70598017 - 1', { sea: 120, x: '10.0,40.5', list: 1, sort: 'drop', u: 'ft', td: '70598017 - 1 - 3 - Poss TD' });
  const q = new URL(url).searchParams;
  assert.equal(q.get('river'), '70598017 - 1');
  assert.equal(q.get('rivers'), 'out/');                 // other parameters stay
  assert.ok(!url.includes('+'), url);                    // spaces as %20
  assert.deepEqual(C.parseLink(new URL(url).search), { x: [10, 40.5], sea: 120, td: '70598017 - 1 - 3 - Poss TD' });
});

test('state the link no longer carries is removed; bad values ignored', () => {
  const url = C.riverLink('http://x/?river=a&sea=50&x=1,2&list=1&td=a%20-%201', 'b', { sea: 10 });
  const q = new URL(url).searchParams;
  assert.deepEqual([q.get('river'), q.get('sea'), q.get('x'), q.get('list'), q.get('td')], ['b', '10', null, null, null]);
  assert.deepEqual(C.parseLink('?x=5,2&sea=abc'), { x: null, sea: null, td: null });
  assert.deepEqual(C.parseLink('?sea=-30'), { x: null, sea: -30, td: null });           // below today's sea level
  assert.deepEqual(C.parseLink('?sea=0'), { x: null, sea: 0, td: null });
  assert.deepEqual(C.parseLink('?x=a,b'), { x: null, sea: null, td: null });
});

// ---------------------------------------------------------------- the sea level
test('the slider reaches a little above the highest ground, in round steps', () => {
  assert.equal(C.seaTop(0), 20);                         // a river at sea level: 0 to 20 m
  assert.equal(C.seaTop(100), 130);                      // 105 + 20 = 125, to 10 m
  assert.equal(C.seaTop(843), 950);                      // 905: to 50 m
  assert.equal(C.seaTop(4236), 4500);                    // 4468: to 100 m
  assert.equal(C.seaTop(null), 20);
});

test('the sea starts at 0, or at the river\'s lowest point when that is below sea level', () => {
  assert.equal(C.seaFloor([843, 400, 12, 0, null]), 0);
  assert.equal(C.seaFloor([114, 60, -12.4, -30.2, null]), -31);
  assert.equal(C.seaFloor([]), 0);
});

test('profile file names match the pipeline\'s (rivers.slug)', () => {
  // the same ids as tools/wgprofile/tests/test_rivers.py: slug("1 - 1") == "r_1_1"
  assert.equal(C.slug('1 - 1'), 'r_1_1');
  assert.equal(C.slug('70598017 - 1'), 'r_70598017_1');
  assert.equal(C.slug('20490321 - 28'), 'r_20490321_28');
});

test('links: a huge or tiny sea level is kept in range; a zoom outside the river shows all of it', () => {
  assert.equal(C.parseLink('?sea=1e9').sea, C.SEA_MAX);
  assert.equal(C.parseLink('?sea=-5000').sea, -500);
  assert.deepEqual(C.viewFor([0, 10, 20], [5, 15]), [5, 15]);
  assert.deepEqual(C.viewFor([0, 10, 20], [30, 40]), [0, 20]);              // outside: the whole river
  assert.deepEqual(C.viewFor([0, 10, 20], [-5, 25]), [0, 20]);              // wider: clipped
  assert.deepEqual(C.viewFor([0, 10, 20], null), [0, 20]);
  // without a river: the map's address, the river's state gone
  assert.equal(C.riverLink('http://x/?river=a&sea=5&list=1', null, { list: 1 }), 'http://x/?list=1');
});

test('expand: a compact profile (format 2) as the page draws it', () => {
  const d = C.expand({ station_m: 200, lon: [0, 0, 0, 0], summary: { len_km: 0.55 }, bed: [90, 80, 70, 60] });
  assert.deepEqual(d.s_km, [0, 0.2, 0.4, 0.55]);                          // the last station at the length
  assert.deepEqual(C.expand({ s_km: [0, 1.5], lon: [0, 0] }).s_km, [0, 1.5]);   // format 1 as it was
});

test('the land around: the bed\'s median along each segment plus its relative elevation; the slider reaches it', () => {
  const d = { s_km: [0, 2, 4, 6, 8, 10, 12], bed: [500, 480, 900, 460, 300, null, 280], summary: { len_km: 12, top: 500 },
    td: { seg_km: 5, rel: [120, null, 40], tr: [0, 0, 0] } };
  const L = C.landLine(d);
  assert.deepEqual(L.map(q => [q.s, q.z]), [[2.5, 620], [7.5, null], [11, 320]]);   // median 500 (the spike of 900 ignored) + 120
  assert.equal(C.landTop(d), 620);                                                   // above the bed's top (500)
  assert.equal(C.landTop({ s_km: [0, 1], bed: [10, 5], summary: { len_km: 1, top: 10 } }), 10);   // no segments: the bed
});

test('our swath line where the dataset has none: every km to the end, its height between points, whose it is', () => {
  const d = { s_km: [0, 1, 2, 2.5], bed: [300, 290, 280, 275], summary: { len_km: 2.5, top: 300 },
    td: { seg_km: 10, rel: [null], tr: [0] }, swath: { step_km: 1, d_km: 20, z: [400, 380, 360, 350] } };
  assert.deepEqual(C.landLine(d).map(q => [q.s, q.z]), [[0, 400], [1, 380], [2, 360], [2.5, 350]]);   // the last at the river's end
  assert.equal(C.swathSource(d), 'ours');
  assert.equal(C.swathAt(d, 1.5), 370);
  assert.equal(C.landTop(d), 400);                                                   // the slider reaches it
  const theirs = { ...d, td: { seg_km: 10, rel: [50], tr: [0] } };                    // the dataset's numbers win
  assert.equal(C.swathSource(theirs), 'dataset');
  assert.equal(C.swathAt(theirs, 1.5), null);
  assert.equal(C.landLine(theirs).length, 1);
  assert.equal(C.swathSource({ ...d, swath: undefined }), null);
});

// a river falling 2 m a station, with DEM noise, a 2-station spike (+60, +40 m) and a 150 m pit
const NOISY = () => { const b = Array.from({ length: 40 }, (_, i) => 1000 - 2 * i + (i % 3 - 1) * 1.5); b[12] += 60; b[13] += 40; b[25] -= 150; return b; };

test('the bed smoothed: never rises, ignores a spike, a lone pit does not drag it down, gaps kept', () => {
  const bed = NOISY(), f = C.fallingFit(bed);
  for (let i = 1; i < f.length; i++) assert.ok(f[i] <= f[i - 1] + 1e-9);
  assert.ok(f[12] <= 981 && f[13] <= 981);                 // the spike: ignored
  assert.ok(f[25] > 940 && f[30] > 935);                   // the pit: the line stays near the river (a running minimum: 800)
  const s = C.smoothBed(bed.concat([null, null]), 200);
  for (let i = 1; i < 40; i++) assert.ok(s[i] <= s[i - 1] + 1e-9);
  assert.equal(s[40], null); assert.equal(s[41], null);    // no data there: none drawn
});

test('a river profile is smoothed once on load, the raw bed kept; a lake profile is left alone', () => {
  const raw = NOISY();
  const d = C.expand({ kind: 'river', lon: raw.map(() => 0), station_m: 200, bed: raw.slice(), summary: { len_km: 7.8, top: 1035 } });
  assert.deepEqual(d.bed_raw, raw);
  assert.ok(Math.max(...d.bed) <= 1000 && C.landTop(d) <= 1000);   // the top: the smoothed bed's, not the spike's
  assert.equal(C.expand(d).bed_raw, d.bed_raw);                    // not again
  const l = C.expand({ kind: 'lake', lon: [0, 1], station_m: 200, bed: [5, 9], bed_raw: [5, 9], summary: {} });
  assert.deepEqual(l.bed, [5, 9]);
});

test('segments on a traced river: their ends from seg_edges, not k x seg_km', () => {
  const td = { seg_km: 10, rel: [5, 6, 7], tr: [0, 1, 0], seg_edges: [0, 12, 23.5, 36] };
  assert.deepEqual(C.segments(td, 35).map(s => [s.from, s.to]), [[0, 12], [12, 23.5], [23.5, 35]]);
  assert.equal(C.segmentAt(td, 20, 35).rel, 6);
});

test('TDs on a river: segments from the source, the reach at a km', () => {
  const td = { seg_km: 10, rel: [31, -2, 60], tr: [0, 0, 1],
    reaches: [{ id: '7 - 1 - 3 - Poss TD', from: 20, to: 30, pp: 25, method: 'x' }] };
  assert.deepEqual(C.segments(td, 25).map(s => [s.k, s.from, s.to, s.rel, s.tr]),
    [[1, 0, 10, 31, false], [2, 10, 20, -2, false], [3, 20, 25, 60, true]]);   // the last cut at the river's end
  assert.equal(C.segmentAt(td, 12, 25).rel, -2);
  assert.equal(C.segmentAt(td, 40, 25), null);
  assert.equal(C.reachAt(td, 21).id, '7 - 1 - 3 - Poss TD');
  assert.equal(C.reachAt(td, 19), null);
  assert.equal(C.reachAt(td, 19, 1.5).id, '7 - 1 - 3 - Poss TD');            // near enough to point at
  assert.deepEqual(C.segments(null), []);
  assert.equal(C.tdName('70814357 - 18 - 15 - Poss TD'), '70814357 - 18 - 15');
  assert.equal(C.tdName('Poss TD - 60001814 - 1 - 1'), '60001814 - 1 - 1');
});

test('TD labels: centred on their reach, a second row when they collide, short when nothing else fits', () => {
  const w = (s) => s.length * 5;                                    // 5 px a character
  const L = C.placeLabels([{ x: 100, full: 'AAAAAAAAAA', short: 'A' }, { x: 120, full: 'BBBBBBBBBB', short: 'B' },
                           { x: 140, full: 'CCCCCCCCCC', short: 'C' }, { x: 990, full: 'DDDDDDDDDD', short: 'D' }], w, 2, 4, 0, 1000);
  const by = Object.fromEntries(L.map((l) => [l.item.full[0], l]));
  assert.deepEqual([by.A.text, by.A.x, by.A.row], ['AAAAAAAAAA', 75, 0]);
  assert.deepEqual([by.B.text, by.B.row], ['BBBBBBBBBB', 1]);          // collides with A: the next row
  assert.deepEqual([by.C.text, by.C.row], ['C', 0]);                   // no room in full: short, where it fits
  assert.equal(by.D.x, 950);                                           // kept within the chart
});

test('the map view: which rivers cross it, also across the antimeridian', () => {
  const amur = { lon: 127, lat: 50, bb: [108.5, 42.4, 140.6, 53.6] };
  assert.equal(C.inView(amur, [130, 45, 135, 48]), true);                    // its midpoint is off-screen, it isn't
  assert.equal(C.inView(amur, [10, 45, 20, 48]), false);
  assert.equal(C.inView({ lon: 5, lat: 5 }, [0, 0, 10, 10]), true);           // no extent: its midpoint
  assert.equal(C.inView(amur, null), true);
  assert.deepEqual(C.viewBox(170, 0, 190, 10), [170, 0, -170, 10]);           // spans the antimeridian
  assert.equal(C.inView({ bb: [-179, 1, -178, 2] }, C.viewBox(170, 0, 190, 10)), true);
  assert.equal(C.inView({ bb: [100, 1, 101, 2] }, C.viewBox(170, 0, 190, 10)), false);
  assert.deepEqual(C.viewBox(-300, -80, 300, 80), [-180, -80, 180, 80]);
});

test('the name sort puts named rivers first, then tributaries, then numbers', () => {
  assert.deepEqual(['Amur', 'Tributary of the Nile', '60001814 - 1 - 195', 'Unnamed river'].map(C.nameRank), [0, 1, 2, 2]);
});

// ---------------------------------------------------------------- the flood test's results
// A river of 10 stations; spill depth and lake area at each (one plug size, 500 m).
function profile(depth, area, extra = {}) {
  return { s_km: depth.map((_, j) => j), bed: depth.map(() => 100),
    spill: { i: depth.map((_, j) => j), radii_m: [500, 1000], step_m: 1000, no_escape: 9999,
      depth: { 500: depth }, lake_km2: { 500: area }, ...extra } };
}
const BASIN = { detect: 'basin', bSmin: 20, bAmin: 3, bRatio: 0.1 };

test('basin outlets: stretches, their biggest lake, ranked by spill x area', () => {
  const d = profile([0, 30, 30, 5, 60, 60, 0, 25, 9999, null], [0, 10, 20, 1, 50, 40, 0, 2, 900, null]);
  const Q = C.spillSeries(d, BASIN, '500');
  assert.deepEqual(Q.runs, [{ a: 1, b: 2 }, { a: 4, b: 5 }]);   // 7 fails lake >= 3; 8 never closes
  assert.equal(Q.preds[0].k, 4);                                 // 60 x 50 beats 30 x 20
  assert.deepEqual(Q.others.map(o => o.k), [2]);
  assert.deepEqual(C.rankedOutlets(d, Q, '500', 'basin').map(o => [o.k, o.predicted]), [[4, true], [2, false]]);
});

test('no basin outlet: the best local peaks, marked weak', () => {
  const d = profile([0, 10, 5, 15, 0, 0, 0, 0, 0, 0], [0, 1, 1, 2, 0, 0, 0, 0, 0, 0]);
  const out = C.rankedOutlets(d, C.spillSeries(d, BASIN, '500'), '500', 'basin');
  assert.deepEqual(out.map(o => [o.k, o.weak]), [[3, true], [1, true]]);
});

test('high-spill stretches: start, end or deepest, at least minRun long', () => {
  const d = profile([0, 60, 80, 70, 0, 55, 0, 0, 0, 0], new Array(10).fill(null));
  const opt = r => ({ detect: 'spill', th: 50, minRun: 2, rule: r });
  assert.deepEqual(C.spillSeries(d, opt('end'), '500').runs, [{ a: 1, b: 3 }]);  // 5 is too short
  assert.equal(C.spillSeries(d, opt('start'), '500').preds[0].s, 0.5);
  assert.equal(C.spillSeries(d, opt('end'), '500').preds[0].s, 3.5);
  assert.equal(C.spillSeries(d, opt('max'), '500').preds[0].k, 2);
});

test('auto plug: the pipeline\'s stored choice wins; else 1.5 x the valley floor', () => {
  const xsec = { offsets_m: [0, 200, 400, 600, 800], rows: [{ i: 0, l: [100, 102, 104, 120, 140], r: [100, 101, 130, 140, 150] }] };
  const d = { bed: [100], xsec, spill: { radii_m: [500, 1000, 1500] } };
  // floor half-width: left reaches offset 600 (index 3) -> 300, right offset 400 -> 200: 500 m; x1.5 = 750
  assert.deepEqual(C.autoPlug(d), { idx: 1, floorHalfM: 500 });
  d.spill.auto_plug_m = 1500;
  assert.equal(C.autoPlug(d).idx, 2);
});

// ---------------------------------------------------------------- the lake on the map
// A 60 x 60 grid (100 m cells): plateau 100 m, a basin floor at 10 m (rows 10-40,
// cols 5-40), the river along row 25 leaving east in a channel at 5 m.
function grid(notch) {
  const w = 60, h = 60, z = new Int32Array(w * h).fill(100);
  for (let r = 10; r <= 40; r++) for (let c = 5; c <= 40; c++) z[r * w + c] = 10;
  for (let c = 40; c < w; c++) z[25 * w + c] = 5;
  if (notch) {      // a low way round: north rim at row 9, col 30, down to the channel past the plug
    for (let r = 3; r <= 9; r++) z[r * w + 30] = notch;
    for (let c = 30; c <= 55; c++) z[3 * w + c] = notch;
    for (let r = 3; r <= 25; r++) z[r * w + 55] = notch;
  }
  const rc = []; for (let c = 0; c < w; c++) rc.push([25, c]);
  return { w, h, z, rc, g: { res_m: 100 } };
}

test('floodLake: the basin behind a plug in its outlet', () => {
  const res = C.floodLake(grid(), 45, 60, 500, 50);
  assert.equal(res.reached, false);
  assert.equal(res.edge, false);
  assert.equal(res.cells, 31 * 36 - 1);       // the basin floor, less the one corner cell inside the plug disc
  assert.ok(Math.abs(res.vol - 31 * 36 * 1e4 * 40 / 1e9) < 0.01);              // ~0.45 km³
  assert.deepEqual(res.box.slice(0, 2), [10, 40]);
});

test('floodLake: above a low way round, the water reaches the river below the plug', () => {
  assert.equal(C.floodLake(grid(30), 45, 60, 500, 25).reached, false);
  assert.equal(C.floodLake(grid(30), 45, 60, 500, 35).reached, true);
});

test('floodLake: flooding one grid again and again gives what a fresh grid gives', () => {
  // The fill reuses the grid's buffers: a high lake, then a low one, then a way round,
  // must each match a fresh grid cell for cell (nothing left over from the fill before).
  const G = grid(30), key = (r) => [r.cells, r.reached, r.edge, r.box.join(), Array.from(r.mask).join('')];
  for (const level of [35, 50, 12, 25, 35, 11]) {
    assert.deepEqual(key(C.floodLake(G, 45, 60, 500, level)), key(C.floodLake(grid(30), 45, 60, 500, level)), 'level ' + level);
  }
});

test('heldLevel: the fullest lake that stays behind the plug, just below the spill level', () => {
  // floor 10 m: a spill level of 40 m above the bed holds at 0.5 m below
  assert.deepEqual(C.heldLevel(grid(), 45, 60, 500, 10, 40), { above: 39.5, leaked: false, sea: false });
  // a way round at 30 m: 0.5, 1 and 2 m below the spill (at +40) all get around: bisect below 30 m
  const h = C.heldLevel(grid(30), 45, 60, 500, 10, 40);
  assert.equal(h.leaked, true);
  assert.ok(h.above < 20 && h.above > 19, h.above);            // just below the notch (30 m = +20)
  assert.equal(C.floodLake(grid(30), 45, 60, 500, 10 + h.above).reached, false);
});

test('bedAt fills a gap in the bed from its neighbours', () => {
  const d = { bed: [100, null, null, 94, null] };
  assert.equal(C.bedAt(d, 0), 100);
  assert.equal(C.bedAt(d, 1), 98);
  assert.equal(C.bedAt(d, 4), 94);
  assert.equal(C.bedAt({ bed: [null, null] }, 0), null);
});

test('fmtVol: million m³ below 0.01 km³', () => {
  assert.equal(C.fmtVol(0.0042), '4.2 million m³');
  assert.equal(C.fmtVol(3.214), '3.21 km³');
  assert.equal(C.fmtVol(null), '–');
});

test('alignLake: a lake profile cut from this river by its river_i, an older one by position', () => {
  const river = { id: 'r1', lon: [0, 0.01, 0.02, 0.03, 0.04], lat: [0, 0, 0, 0, 0] };
  assert.deepEqual(C.alignLake({ river: 'r1', river_i: [2, 3, 4, 9], lon: [0, 0, 0, 0], lat: [0, 0, 0, 0] }, river), [2, 3, 4, 4]);
  assert.deepEqual(C.alignLake({ lon: [0.031, 0.009, 0.0201], lat: [0.001, 0, 0] }, river), [3, 1, 2]);
});

test('riverBase: the lowest bed within ±half a km (a spike does not lift it); null without a bed', () => {
  const s = [0, 0.2, 0.4, 0.6, 0.8, 1.0, 3.0];
  assert.deepEqual(C.riverBase([10, 9, 40, 8, 7, 6, null], s, 0.5), [9, 8, 7, 6, 6, 6, null]);
});

test('riverBase: never rises downstream; a wide spike is averaged into a level stretch', () => {
  const s = [0, 1, 2, 3, 4, 5];
  assert.deepEqual(C.riverBase([10, 8, 12, 12, 6, 5], s, 0.1), [10.5, 10.5, 10.5, 10.5, 6, 5]);
});

test('riverAnchors: one per stretch, at its middle station, with its lowest water line', () => {
  const s = [0, 0.5, 1, 1.5, 2, 2.5], lon = [0, 1, 2, 3, 4, 5], lat = [0, 0, 0, 0, 0, 0];
  const A = C.riverAnchors(lon, lat, [5, 4, null, null, 2, 3], s, 1, (lo, la) => [lo * 10, la]);
  assert.deepEqual(A, { x: [0, 40], y: [0, 0], z: [4, 2] });   // the middle stretch has no bed
});

test('aboveRiver: elevation minus the nearest anchor\'s water line, NaN beyond the radius', () => {
  // a 20×1 strip of 100 m cells from x 0; anchors at x 50 (water line 10) and x 1050 (20)
  const elev = new Float32Array(20).fill(30); elev[3] = NaN;
  const out = C.aboveRiver(elev, 20, 1, 0, 0, 100, { x: [50, 1050], y: [-50, -50], z: [10, 20] }, 500);
  assert.equal(out[0], 20); assert.equal(out[5], 20);               // nearest: the first
  assert.ok(Number.isNaN(out[3]));                                 // no elevation
  assert.equal(out[6], 10); assert.equal(out[15], 10);             // nearest: the second
  assert.ok(Number.isNaN(out[16]));                                // 550 m from both
});

test('floodLake / heldLevel: water that reaches the sea (no elevation) runs off there', () => {
  const G = grid(); G.g.z_offset = 1000;
  for (let r = 0; r <= 9; r++) G.z[r * G.w + 20] = r < 3 ? -1000 : 30;   // a channel at 30 to the sea up north
  for (let c = 0; c < G.w; c++) G.z[c] = -1000;
  assert.equal(C.floodLake(G, 45, 60, 500, 25).sea, false);
  const r = C.floodLake(G, 45, 60, 500, 50);
  assert.equal(r.sea, true); assert.ok(r.minZ > -1000);          // the sea is never part of the lake
  const h = C.heldLevel(G, 45, 60, 500, 10, 40);                 // the flood test said +40 (no sea)
  assert.ok(h.sea && h.leaked && h.above < 20 && h.above > 18);   // holds below the channel at 30
});

test('relBars: the dataset\'s segments with their transversity; none where the dataset has no values', () => {
  const S = Array.from({ length: 251 }, (_, i) => i * 0.1);                       // 25 km, a station every 100 m
  const theirs = { s_km: S, bed: S.map(() => 100), summary: { len_km: 25 },
    td: { seg_km: 10, rel: [40, null, -5], tr: [1, 0, 0] } };
  const B = C.relBars(theirs);
  assert.deepEqual(B.map((b) => [b.k, b.from, b.to, b.rel, b.tr]),
    [[1, 0, 10, 40, true], [2, 10, 20, null, false], [3, 20, 25, -5, false]]);
  assert.equal(C.relAt(B, 12).k, 2); assert.equal(C.relAt(B, 99), null);
  // no dataset values (a short river): no bars, even with our own swath line
  assert.deepEqual(C.relBars({ ...theirs, td: { seg_km: 10, rel: [null], tr: [0] }, swath: { step_km: 1, d_km: 20, z: Array(26).fill(300) } }), []);
});
