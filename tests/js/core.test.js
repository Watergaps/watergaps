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
  const url = C.riverLink('http://x/map/?rivers=out/', '70598017 - 1', { sea: 120, x: '10.0,40.5', list: 1, sort: 'drop', u: 'ft' });
  const q = new URL(url).searchParams;
  assert.equal(q.get('river'), '70598017 - 1');
  assert.equal(q.get('rivers'), 'out/');                 // other parameters stay
  assert.ok(!url.includes('+'), url);                    // spaces as %20
  assert.deepEqual(C.parseLink(new URL(url).search), { x: [10, 40.5], sea: 120 });
});

test('state the link no longer carries is removed; bad values ignored', () => {
  const url = C.riverLink('http://x/?river=a&sea=50&x=1,2&list=1', 'b', { sea: 10 });
  const q = new URL(url).searchParams;
  assert.deepEqual([q.get('river'), q.get('sea'), q.get('x'), q.get('list')], ['b', '10', null, null]);
  assert.deepEqual(C.parseLink('?x=5,2&sea=abc'), { x: null, sea: null });
  assert.deepEqual(C.parseLink('?sea=-30'), { x: null, sea: -30 });           // below today's sea level
  assert.deepEqual(C.parseLink('?sea=0'), { x: null, sea: 0 });
  assert.deepEqual(C.parseLink('?x=a,b'), { x: null, sea: null });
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
  const d = C.expand({ station_m: 200, lon: [0, 0, 0, 0], summary: { len_km: 0.55 }, bed: [90, 80, 70, 60],
    xsec: { offsets_m: [100, 200], rows: [{ i: 1, z: 80, l: [5, 20], r: [null, -3] }] } });
  assert.deepEqual(d.s_km, [0, 0.2, 0.4, 0.55]);                          // the last station at the length
  assert.deepEqual([d.xsec.rows[0].l, d.xsec.rows[0].r, 'z' in d.xsec.rows[0]], [[85, 100], [null, 77], false]);
  const old = { s_km: [0, 1], lon: [0, 0], xsec: { rows: [{ i: 0, l: [5], r: [6] }] } };
  assert.deepEqual(C.expand(old).xsec.rows[0].l, [5]);                    // format 1 as it was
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
