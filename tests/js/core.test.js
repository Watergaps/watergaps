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

test('fmtVol: small volumes in million m³', () => {
  assert.equal(C.fmtVol(null), '–');
  assert.equal(C.fmtVol(0.0005), '0.50 million m³');
  assert.equal(C.fmtVol(0.005), '5.0 million m³');
  assert.equal(C.fmtVol(2.345), '2.35 km³');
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
  const id = C.searchText('Poss TD - 60443230 - 711 - 1');
  for (const q of ['60443230-711-1', '60443230 711 1', 'poss_td_60443230_711_1', 'POSS TD']) {
    assert.ok(id.includes(C.searchText(q)), q);
  }
});

// ---------------------------------------------------------------- links
test('a link carries the view and survives parsing', () => {
  const link = C.buildLink('https://site.example/?td=OLD&km=3&profiles=https://x/&foo=1#h', 'Poss TD - 1 - 2 - 3',
    { km: '40.0', plug: 500, lvl: 228, x: '10.0,20.0', map: 'close', list: 1 });
  const u = new URL(link);
  assert.equal(u.searchParams.get('td'), 'Poss TD - 1 - 2 - 3');
  assert.ok(link.includes('td=Poss%20TD%20-%201%20-%202%20-%203'));     // spaces as %20, not +
  assert.equal(u.searchParams.get('profiles'), 'https://x/');           // other parameters kept
  assert.equal(u.hash, '');
  assert.deepEqual(C.parseLink(u.search), { km: 40, plug: 500, lvl: 228, x: [10, 20], map: 'close' });
});

test('state the link no longer carries is removed; bad values ignored', () => {
  const link = C.buildLink('https://s.example/?td=A&km=3&lvl=9&mode=explore', 'B', { km: 7 });
  const q = new URL(link).searchParams;
  assert.equal(q.get('km'), '7'); assert.equal(q.get('lvl'), null); assert.equal(q.get('mode'), null);
  assert.equal(C.parseLink('?td=A'), null);
  assert.deepEqual(C.parseLink('?map=1,2,3'), { km: null, plug: null, lvl: null, x: null, map: [1, 2, 3] });
  assert.equal(C.parseLink('?x=1,2,3&map=nope&km=abc'), null);
});

test('share page link: same parameters, without td, next to the profiles', () => {
  const link = 'https://site.example/?td=Poss%20TD%20-%201&km=40.0&area=r%3AMadagascar&rg=1%2C2';
  assert.equal(C.shareUrlFor(link, 'poss_td_1', 'https://cdn.example/profiles/v1/', 'https://site.example/'),
    'https://cdn.example/profiles/v1/r/poss_td_1.html?km=40.0&area=r%3AMadagascar&rg=1%2C2');
  assert.equal(C.shareUrlFor('https://site.example/?td=A', 'a', 'profiles/v1/', 'https://site.example/map/'),
    'https://site.example/map/profiles/v1/r/a.html');                    // relative base, no parameters left
});

// ---------------------------------------------------------------- picks
test('picks at the same spot, and review status', () => {
  const pub = { source: C.PUB }, a = { source: 'outlet #1', s_km: 10.0 }, b = { source: 'outlet #2', s_km: 10.5 };
  assert.equal(C.samePick(a, b), true);
  assert.equal(C.samePick(a, { source: 'x', s_km: 10.7 }), false);
  assert.equal(C.samePick(pub, { source: C.PUB }), true);
  assert.equal(C.samePick(pub, a), false);
  assert.equal(C.reviewOf([]), 'todo');
  assert.equal(C.reviewOf([pub]), 'confirmed');
  assert.equal(C.reviewOf([pub, a]), 'corrected');
});

// ---------------------------------------------------------------- lakes in the river list
test('bestLake: the biggest by the sorted number, published included, missing skipped', () => {
  const r = { lakes: { c: [{ km: 1, a: 10, d: 50, v: null, f: '' }, { km: 2, a: 30, d: 20, v: 1, f: '' }],
    p: { km: 3, a: 5, d: 90, v: 2, f: '' } } };
  assert.equal(C.bestLake(r, 'la').km, 2);
  assert.equal(C.bestLake(r, 'ld').km, 3);
  assert.equal(C.bestLake(r, 'ld').pub, true);
  assert.equal(C.bestLake(r, 'lv').km, 3);
  assert.equal(C.bestLake({}, 'la'), null);
});

test('lakeCells marks minimums (≥) and rough numbers (~) per number', () => {
  // reservoir + coarse: area rough (~), depth and volume only minimums (≥)
  const [main, line] = C.lakeCells({ km: 48, a: 238614.7, d: 232, v: 34883.8, f: 'wc' }, 'la');
  assert.ok(main.includes('~238,615 km²'));
  assert.ok(line.includes('≥232 m deep') && line.includes('≥34,884 km³'));
  assert.ok(line.includes('>reservoir<') && line.includes('>coarse<'));
  const plain = C.lakeCells({ km: 1, a: 5.5, d: 40, v: 0.12, f: '' }, 'ld');
  assert.ok(plain[0].includes('40 m deep') && !plain[0].includes('≥') && !plain[1].includes('~'));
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

test('a terrain gap makes every lake number a minimum', () => {
  const [main, line] = C.lakeCells({ km: 5, a: 120, d: 60, v: 3.2, f: 'g' }, 'la');
  assert.ok(main.includes('≥120 km²') && line.includes('≥60 m deep') && line.includes('≥3.20 km³'));
  assert.ok(line.includes('>terrain gap<'));
});

test('heldLevel: the fullest lake that stays behind the plug, just below the spill level', () => {
  // floor 10 m: a spill level of 40 m above the bed holds at 0.5 m below
  assert.deepEqual(C.heldLevel(grid(), 45, 60, 500, 10, 40), { above: 39.5, leaked: false });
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
