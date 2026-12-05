// The river profile tray and the river list, end to end in a real browser (fresh
// profile per test). Data: the synthetic fixture (make_fixture.py): Down River (71 km,
// falling east), Backwards (drawn mouth first in the layer) and a tributary of Down
// River that ends inland.
const { test, expect } = require('@playwright/test');

const DATA = '/tests/e2e/.fixture/out/';
const R1 = '1 - 1', R2 = '2 - 1';
const url = (river, extra = '') => `/?${river ? 'river=' + encodeURIComponent(river) + '&' : ''}rivers=${encodeURIComponent(DATA)}${extra}`;
// A map move of yours: the page counts only moves that come from your gestures, so hold a small
// drag on the map around the move.
async function userMove(page, act) {
  const vp = page.viewportSize(), x = vp.width - 160, y = 160;
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 6, y + 6, { steps: 3 });
  await act(); await page.waitForTimeout(150); await page.mouse.up();
}

test.beforeEach(async ({ page }) => {
  // Waiting for the document is enough: each test then waits for what it checks. The
  // page's full load waits on every map resource, which timed out now and then on a busy machine.
  const goto = page.goto.bind(page);
  page.goto = (u, o) => goto(u, { waitUntil: 'domcontentloaded', ...o });
  // The tray needs none of the site's map layers (FlatGeobuf files of up to 85 MB on R2),
  // the basemap or the elevation tiles: skipping them keeps each test to about a second.
  await page.route(/pub-cd860c4a373e4093b459558baa5eb15f\.r2\.dev|server\.arcgisonline\.com|elevation-tiles-prod/, (r) => r.abort());
  // record what Copy link copies (no clipboard permission needed)
  await page.addInitScript(() => {
    window.__copied = [];
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: (s) => { window.__copied.push(s); return Promise.resolve(); } } });
  });
});

const sub = (page) => page.locator('#wgp-sub');
const copied = async (page) => {
  await page.locator('#wgp-share').click();
  await expect.poll(() => page.evaluate(() => window.__copied.length)).toBeGreaterThan(0);
  return new URL(await page.evaluate(() => window.__copied[window.__copied.length - 1])).searchParams;
};

test('a river opens with its whole profile and summary', async ({ page }) => {
  await page.goto(url(R1));
  await expect(page.locator('#wgp-title')).toHaveText('Down River');
  await expect(sub(page)).toContainText('71 km, from');
  await expect(sub(page)).toContainText('at the mouth');
  await expect(page.locator('#wgp-prof .wgp-river')).toBeVisible();              // the river's elevation: a line
  for (const gone of ['#wgp-xs', '#wgp-strip']) await expect(page.locator(gone)).toHaveCount(0);   // no cross-section
  await expect(page.locator('#wgp-prof .wgp-reach').first()).toBeVisible();      // each TD reach: red along the river
  await expect(page.locator('#wgp-prof .wgp-sea')).toHaveCount(0);               // nothing under the sea at today's level
  await expect(page.locator('#wgp-legend')).not.toContainText('raw');     // the bed drawn smoothed; the raw data not shown
  await expect(page.locator('#wgp .side')).toBeHidden();                     // its column: only for the lab's info
  // nothing of the lake and pour-point tools
  for (const gone of ['#wgp-view', '#wgp-level', '#wgp-outlets', '#wgp-review', '#wgp-plug'])
    await expect(page.locator(gone)).toHaveCount(0);
  await expect(page.locator('#wgp-prof text').filter({ hasText: /pour point|plug/i })).toHaveCount(0);
});

test('the river list: every river by name with ⓘ for its summary, search and sorts', async ({ page }) => {
  await page.goto(url(R1, '&list=1'));
  const rows = page.locator('#wgp-rl .row[data-i]');
  await expect(rows).toHaveCount(3);
  const down = rows.filter({ hasText: 'Down River' }).first();
  await expect(down.locator('.nm')).toHaveText('Down River');      // the row: the name and ⓘ only
  await expect(down).not.toContainText('71 km');
  await down.locator('.inf').hover();                               // the rest in ⓘ's tip
  const tt = page.locator('#wgp-tt');
  for (const t of ['71 km long', 'Drop 356 m', 'm/km', 'at the sea (exorheic)', '2 transverse drainages']) await expect(tt).toContainText(t);
  await page.mouse.move(0, 0);
  await rows.filter({ hasText: 'Tributary of the Down River' }).locator('.inf').hover();
  await expect(tt).toContainText('ending inland (endorheic)');
  await page.mouse.move(0, 0);
  await rows.filter({ hasText: 'Backwards' }).locator('.inf').click();   // ⓘ doesn't open the river
  await expect(page.locator('#wgp-title')).toHaveText('Down River');
  await page.locator('#wgp-rl-sort').selectOption('drop');
  await expect(rows.first()).toContainText('Down River');
  await page.locator('#wgp-rl-sort').selectOption('km');
  await expect(rows.nth(1)).toContainText('Tributary of the Down River');
  await page.locator('#wgp-rl-q').fill('backw');
  await expect(rows).toHaveCount(1);
  await page.locator('#wgp-rl-q').fill('2-1');
  await expect(rows).toHaveCount(1);
  await rows.first().click();
  await expect(page.locator('#wgp-title')).toContainText('Backwards');
});

test('the sea level: - / + by 10 (Shift: 1), never below today, a slider above the highest ground', async ({ page }) => {
  await page.goto(url(R1));
  await expect(page.locator('#wgp-title')).toContainText('Down River');
  const sea = page.locator('#wgp-sea');
  expect(+(await sea.getAttribute('max'))).toBeGreaterThan(520);           // the walls above the source
  const seaLayerOn = () => page.evaluate(() => { const L = map.getLayers().getArray().find((l) => l instanceof ol.layer.WebGLTile); return !!L && L.getVisible(); });
  expect(await seaLayerOn()).toBe(false);                                   // at the start: no layer, no tile downloads
  await page.locator('#wgp-sea-up').click();
  await expect(sea).toHaveValue('10');
  await page.locator('#wgp-sea-up').click({ modifiers: ['Shift'] });
  await expect(sea).toHaveValue('11');
  await page.locator('#wgp-sea-dn').click();
  await page.locator('#wgp-sea-dn').click();
  await expect(sea).toHaveValue('0');
  await sea.evaluate((el) => { el.value = 300; el.dispatchEvent(new Event('input')); });
  await expect(page.locator('#wgp-sea-v')).toContainText('+300 m');
  await expect(page.locator('#wgp-prof text').filter({ hasText: /^sea level 300 m asl/ })).toHaveCount(1);
  expect(await page.evaluate(() => { const L = map.getLayers().getArray().find((l) => l instanceof ol.layer.WebGLTile); return !!L && L.getVisible(); })).toBe(true);   // raised: on
  const q = await copied(page);
  expect([q.get('river'), q.get('sea')]).toEqual([R1, '300']);
});

test('a link opens the river at its sea level and zoom', async ({ page }) => {
  await page.goto(url(R1, '&sea=150&x=10.0,40.0'));
  await expect(page.locator('#wgp-sea')).toHaveValue('150');
  await expect(page.locator('#wgp-zall')).toBeEnabled();                  // zoomed in
  const q = await copied(page);
  expect([q.get('sea'), q.get('x')]).toEqual(['150', '10.0,40.0']);
});

test('▶ and P step through the list (sorted by name); Esc closes the tray', async ({ page }) => {
  await page.goto(url(R1, '&list=1&sort=name'));
  const title = page.locator('#wgp-title');
  await expect(title).toHaveText('Down River');                    // 2nd of 3 by name
  await page.locator('#wgp-next').click();
  await expect(title).toHaveText('Tributary of the Down River');   // the last
  await page.waitForTimeout(100);
  await page.keyboard.press('p');
  await expect(title).toHaveText('Down River');
  await page.keyboard.press('p');
  await expect(title).toHaveText('Backwards');
  await page.keyboard.press('Escape');
  await expect(page.locator('#wgp')).toBeHidden();
});

test('a region in a link is added to your regions and filters the list', async ({ page }) => {
  // a box around the middle of Down River and Backwards (6.3-6.6 E, 45.4-45.6 N): the
  // rivers whose middle point is inside (Down River at 6.5, Backwards at 6.65 is not)
  await page.goto(url(null, '&list=1&area=r%3ABox&rg=6300,45400,300,0,0,200,-300,0'));
  await expect(page.locator('#wgp-rl .row[data-i]')).toHaveCount(1);
  await expect(page.locator('#wgp-rl .row[data-i]').first()).toContainText('Down River');
  const regions = await page.evaluate(() => JSON.parse(localStorage.getItem('wgp-regions')));
  expect(regions.map((g) => g.name)).toEqual(['Box']);
});

test('feet: the summary, the readout and the list in feet and miles', async ({ page }) => {
  await page.goto(url(R1, '&list=1&u=ft'));
  await expect(sub(page)).toContainText(' mi, from ');
  await expect(sub(page)).toContainText(' ft at the source');
  await expect(page.locator('#wgp-sea-v')).toContainText('ft above today');
  const downFt = page.locator('#wgp-rl .row[data-i]').filter({ hasText: 'Down River' }).first();
  await downFt.locator('.inf').hover();
  await expect(page.locator('#wgp-tt')).toContainText(/\d mi long/);          // length, drop and gradient in miles and feet
  await expect(page.locator('#wgp-tt')).toContainText(/Drop [\d,]+ ft/);
  await expect(page.locator('#wgp-tt')).toContainText('ft/mi');
  await page.mouse.move(0, 0);
});

test('a river ending below sea level: the sea starts at its lowest point, dry', async ({ page }) => {
  await page.goto(url('3 - 1'));                                         // ends in a hollow ~30 m below sea level
  await expect(page.locator('#wgp-title')).toContainText('Tributary of the Down River');
  const sea = page.locator('#wgp-sea');
  await expect(sea).not.toHaveValue('0');
  const floor = +(await sea.getAttribute('min'));
  expect(floor).toBeLessThan(-20);
  await expect(sea).toHaveValue(String(floor));                          // starts there
  await expect(page.locator('#wgp-sea-v')).toHaveText(`${-floor} m below today`);
  await page.locator('#wgp-sea-dn').click();                              // not below the floor
  await expect(sea).toHaveValue(String(floor));
  await page.locator('#wgp-sea-up').click();
  await expect(sea).toHaveValue(String(floor + 10));
  expect((await copied(page)).get('sea')).toBe(String(floor + 10));
  // a river above sea level starts at today's sea level
  await page.goto(url(R1));
  await expect(page.locator('#wgp-title')).toContainText('Down River');
  await expect(page.locator('#wgp-sea')).toHaveValue('0');
});

test('a visit downloads a few bytes of index, not the list; the list loads when opened', async ({ page }) => {
  const asked = [];
  page.on('request', (r) => { if (r.url().includes('.fixture/out/')) asked.push(new URL(r.url()).pathname.split('/out/')[1]); });
  await page.goto(url(R1));
  await expect(page.locator('#wgp-title')).toContainText('Down River');
  await page.waitForTimeout(300);
  expect(asked.sort()).toEqual(['manifest.json', 'rivers/r_1_1.json']);
  await page.locator('#wgp-listbtn').click();
  await expect(page.locator('#wgp-rl .row[data-i]')).toHaveCount(3);
  expect(asked).toContain('rivers.json');
});

test('an unknown river in a link says so', async ({ page }) => {
  await page.goto(url('9 - 9'));
  await expect(page.locator('#wgp .msg')).toContainText('there is no profile for river 9 - 9');
});

test('a list that fails to load says so; ◀ ▶ too', async ({ page }) => {
  await page.route(/rivers\.json/, (r) => r.fulfill({ status: 500, body: '' }));
  await page.goto(url(R1));
  await expect(page.locator('#wgp-title')).toContainText('Down River');
  await page.locator('#wgp-next').click();
  await expect(page.locator('#wgp-toast')).toContainText("Couldn't load the list of rivers");
  await page.locator('#wgp-listbtn').click();
  await expect(page.locator('#wgp-rl-rows')).toContainText("Couldn't load the list of rivers");
});

test('a click on the open river\'s halo goes through it to the map features under it', async ({ page }) => {
  await page.goto(url(R1));
  await expect(page.locator('#wgp-title')).toContainText('Down River');
  await page.waitForTimeout(800);                                           // the map has fitted the river
  const r = await page.evaluate(async () => {
    const line = map.getLayers().getArray().find((l) => l.getZIndex && l.getZIndex() === 0.5);     // the open river's halo
    const px = map.getPixelFromCoordinate(ol.proj.fromLonLat([6.5, 45.5]));
    const under = (await line.getFeatures(px)).length;                      // the halo is there...
    let hit = 0; map.forEachFeatureAtPixel(px, () => { hit++; }, { hitTolerance: 6 });
    return { under, hit };                                                  // ...but a click doesn't stop at it
  });
  expect(r.under).toBeGreaterThan(0);
  expect(r.hit).toBe(0);                                                    // (the dataset's own layers are off in the tests)
});

test('closing takes the river out of the address, and Back brings it back', async ({ page }) => {
  await page.goto(url(R1));
  await expect(page.locator('#wgp-title')).toContainText('Down River');
  await page.locator('#wgp-close').click();
  await expect(page.locator('#wgp')).toBeHidden();
  expect(new URL(page.url()).searchParams.get('river')).toBeNull();
  await page.goBack();
  await expect(page.locator('#wgp-title')).toContainText('Down River');
});

test('a copied link carries the tray height only once you have set it', async ({ page }) => {
  await page.goto(url(R1));
  await expect(page.locator('#wgp-title')).toContainText('Down River');
  expect((await copied(page)).get('h')).toBeNull();
  const box = await page.locator('#wgp-resize').boundingBox();
  await page.mouse.move(box.x + 50, box.y + 4); await page.mouse.down();
  await page.mouse.move(box.x + 50, box.y - 60); await page.mouse.up();
  expect(+(await copied(page)).get('h')).toBeGreaterThan(300);
});

test('the tray goes down to 180 px; the legend gives way first', async ({ page }) => {
  await page.goto(url(R1));
  await expect(page.locator('#wgp-legend')).toBeVisible();
  const box = await page.locator('#wgp-resize').boundingBox();
  await page.mouse.move(box.x + 50, box.y + 4); await page.mouse.down();
  await page.mouse.move(box.x + 50, box.y + 400); await page.mouse.up();
  expect(Math.round((await page.locator('#wgp').boundingBox()).height)).toBe(180);
  await expect(page.locator('#wgp-legend')).toBeHidden();
  expect((await page.locator('#wgp-prof').boundingBox()).height).toBeGreaterThanOrEqual(80);
});

test('in feet, ten presses of + are exactly 100 ft', async ({ page }) => {
  await page.goto(url(R1, '&u=ft'));
  await expect(page.locator('#wgp-sea-v')).toContainText('ft above today');
  for (let i = 0; i < 10; i++) await page.locator('#wgp-sea-up').click();
  await expect(page.locator('#wgp-sea-v')).toHaveText('+100 ft above today');
});

test('a link zoomed outside the river shows all of it; a huge sea level is capped', async ({ page }) => {
  await page.goto(url(R1, '&x=500,600&sea=999999'));
  await expect(page.locator('#wgp-title')).toContainText('Down River');
  await expect(page.locator('#wgp-zall')).toBeDisabled();                 // the whole river
  expect(+(await page.locator('#wgp-sea').inputValue())).toBeLessThanOrEqual(9000);
});

test('the profile shows the TD reach, the pour point and the relative elevation', async ({ page }) => {
  await page.goto(url(R1, '&ab=b'));
  await expect(page.locator('#wgp-title')).toContainText('Down River');
  await expect(page.locator('#wgp-prof .wgp-pp')).toHaveCount(2);                 // two TDs: small solid dots
  for (const t of ['River elevation', 'TD reach', 'Pour point (approx.)', 'Transverse relative elev.', 'Non-transverse relative elev.'])
    await expect(page.locator('#wgp-legend')).toContainText(t);
  await expect(page.locator('#wgp-legend')).not.toContainText('Swath');
  expect(await page.locator('#wgp-rel .wgp-bar').count()).toBeGreaterThan(5);     // the relative elevation, a bar per segment
  expect(await page.locator('#wgp-rel .wgp-bar.tr').count()).toBeGreaterThan(0);   // red where transverse
  expect(await page.locator('#wgp-prof .wgp-trband').count()).toBeGreaterThan(0);  // and shaded on the river's chart
  for (const it of await page.locator('#wgp-legend > span').all()) {                  // each legend item: a JS tooltip, no browser one
    expect((await it.getAttribute('data-tip')) || '').not.toBe('');
    expect(await it.getAttribute('title')).toBeNull();
  }
  await page.locator('#wgp-legend > span', { hasText: 'River elevation' }).hover();
  await expect(page.locator('#wgp-tt')).toContainText('never runs uphill');
  const pp = await page.locator('#wgp-prof .wgp-pp').first().boundingBox();
  await page.mouse.move(pp.x + pp.width / 2, pp.y - 30);
  const tip = page.locator('#wgp-tip');
  await expect(tip).toContainText('Pour point (approx.) of TD 1 - 1 - 3');
  await expect(tip).toContainText(/Relative elevation [+−][\d,]+ m/);
  await expect(tip).toContainText(/Segment \d+ transverse/);
  // the crosshair in both charts
  // (a vertical line has no width, so Playwright never calls it visible: its attribute instead)
  await expect(page.locator('#wgp-prof line[stroke="#191919"]').first()).toHaveAttribute('visibility', 'visible');
  await expect(page.locator('#wgp-rel line[stroke="#191919"]')).toHaveAttribute('visibility', 'visible');
});

test('the Notes tab: the data\'s quirks, in place of the profile; remembered like the others', async ({ page }) => {
  await page.goto(url(R1));
  await expect(page.locator('#wgp-prof .wgp-river')).toBeVisible();
  await expect(page.locator('#wgp-notes')).toBeHidden();
  await page.locator('#wgp-tabs button[data-v=notes]').click();
  await expect(page.locator('#wgp-notes')).toBeVisible();
  await expect(page.locator('#wgp .body')).toBeHidden();
  for (const t of ['HydroSHEDS', 'Narrow gorges', 'Relative elevation', 'Pour points']) await expect(page.locator('#wgp-notes')).toContainText(t);
  await page.reload();
  await expect(page.locator('#wgp-notes')).toBeVisible();                       // the tab chosen is kept
  await page.evaluate(() => localStorage.removeItem('wgp-tab'));
});

test('the zoom buttons and hint: 🔍+ halves the stretch, 🔍− doubles it, ⤢ the whole river', async ({ page }) => {
  await page.goto(url(R1));
  const hint = page.locator('#wgp-zhint'), x = async () => (await copied(page)).get('x');
  await expect(hint).toHaveText('Drag over the chart to zoom');
  await expect(page.locator('#wgp-zout')).toBeDisabled();
  await page.locator('#wgp-zin').click();
  await expect(hint).toHaveText('Double-click: whole river');
  const [a, b] = (await x()).split(',').map(Number);
  expect(b - a).toBeCloseTo(35, 0);                                           // 70 km river, half of it
  expect((a + b) / 2).toBeCloseTo(35, 0);                                     // around the middle
  await page.locator('#wgp-zout').click();
  await expect(page.locator('#wgp-zall')).toBeDisabled();                     // back to all of it
  await page.locator('#wgp-zin').click(); await page.locator('#wgp-zall').click();
  await expect(hint).toHaveText('Drag over the chart to zoom');
  expect(await page.locator('#wgp-prof rect[style*="zoom-in"]').count()).toBe(1);   // the zoom cursor (and on the other chart)
});

test('a river the dataset has no relative elevation for: no bars, and the key and the second chart say so', async ({ page }) => {
  await page.goto(url(R2, '&ab=b'));
  await expect(page.locator('#wgp-legend .none')).toContainText('No relative elevation');
  await expect(page.locator('#wgp-rel .wgp-norel')).toBeVisible();
  expect(await page.locator('#wgp-rel .wgp-bar').count()).toBe(0);
  await page.locator('#wgp-ab button[data-v=a]').click();                        // A: just the river's axis
  await expect(page.locator('#wgp-prof .wgp-river')).toBeVisible();
  expect(await page.locator('#wgp-prof .wgp-bar').count()).toBe(0);
  expect(await page.locator('#wgp-prof .wgp-rax').count()).toBe(0);
  const box = await page.locator('#wgp-prof').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.locator('#wgp-tip')).toContainText('km');
  await expect(page.locator('#wgp-tip')).not.toContainText('Relative elevation');
});
test('the bars stay when the profile is zoomed inside one segment', async ({ page }) => {
  await page.goto(url(R1, '&ab=b'));                                            // 10 km segments
  await expect.poll(() => page.locator('#wgp-rel .wgp-bar').count()).toBeGreaterThan(2);
  for (let i = 0; i < 4; i++) await page.locator('#wgp-zin').click();           // 70 km -> under 5 km: inside one segment
  await expect(page.locator('#wgp-prof text', { hasText: /\.\d km$|\d km$/ }).first()).toBeVisible();
  expect(await page.locator('#wgp-rel .wgp-bar').count()).toBeGreaterThanOrEqual(1);
});

test('A / B: one chart with two y axes, or two charts; the toggle and the corner say which; a link keeps it', async ({ page }) => {
  await page.goto(url(R1, '&ab=a'));
  await expect(page.locator('#wgp-prof .wgp-river')).toBeVisible();
  await expect(page.locator('#wgp-ab button.on')).toContainText('one chart, two axes');
  await expect(page.locator('#wgp-abtag')).toHaveText('A');
  await expect(page.locator('#wgp-rel')).toBeHidden();
  await expect(page.locator('#wgp-prof .wgp-axt')).toHaveText(['Relative elevation (m)', 'River elevation (m asl)']);   // left and right
  expect(await page.locator('#wgp-prof .wgp-rax').count()).toBeGreaterThan(1);    // the river's ticks on the right
  expect(await page.locator('#wgp-prof .wgp-bar').count()).toBeGreaterThan(5);    // the bars behind the river
  const zeros = await page.evaluate(() => { const t = [...document.querySelectorAll('#wgp-prof text')].filter((e) => e.textContent === '0');
    return [t.find((e) => !e.classList.contains('wgp-rax') && e.getAttribute('text-anchor') === 'end'), t.find((e) => e.classList.contains('wgp-rax'))].map((e) => e && +e.getAttribute('y')); });
  expect(zeros[0]).not.toBeUndefined(); expect(zeros[0]).toBeCloseTo(zeros[1], 1);   // both axes' 0 on one line
  expect((await copied(page)).get('ab')).toBe('a');
  await page.locator('#wgp-ab button[data-v=b]').click();
  await expect(page.locator('#wgp-ab button.on')).toContainText('two charts');
  await expect(page.locator('#wgp-abtag')).toHaveText('B');
  await expect(page.locator('#wgp-rel')).toBeVisible();
  await expect(page.locator('#wgp-prof .wgp-axt')).toHaveText(['River elevation (m asl)']);
  await expect(page.locator('#wgp-rel .wgp-axt')).toHaveText(['Relative elevation (m)']);
  expect(await page.locator('#wgp-prof .wgp-bar').count()).toBe(0);
  const zerosB = await page.evaluate(() => ['wgp-prof', 'wgp-rel'].map((id) => { const sv = document.getElementById(id), t = [...sv.querySelectorAll('text')].find((e) => e.textContent === '0');
    return t ? sv.getBoundingClientRect().top + +t.getAttribute('y') : null; }));
  expect(zerosB[0]).not.toBeNull(); expect(zerosB[0]).toBeCloseTo(zerosB[1], 1);   // B: the two charts' 0 at one height
  expect((await copied(page)).get('ab')).toBe('b');
  await page.goto(url(R1));                                                        // the choice is kept
  await expect(page.locator('#wgp-abtag')).toHaveText('B');
});

test('the map no longer zooms the profile: it keeps the whole river (or your own zoom)', async ({ page }) => {
  await page.goto(url(R1));
  await expect(page.locator('#wgp-prof .wgp-river')).toBeVisible();
  const look = (fromKm, toKm) => page.evaluate(([fromKm, toKm, data]) => fetch(data + 'rivers/r_1_1.json').then((r) => r.json()).then((d) => {
    const at = (km) => { const i = Math.min(d.lon.length - 1, Math.round(km * 1000 / d.station_m)); return ol.proj.fromLonLat([d.lon[i], d.lat[i]]); };
    map.getView().fit(ol.extent.boundingExtent([at(fromKm), at(toKm)]),
      { padding: [20, 20, document.getElementById('wgp').getBoundingClientRect().height + 20, 20], duration: 0 });
  }), [fromKm, toKm, DATA]);
  await expect.poll(() => page.evaluate(() => map.getView().getAnimating())).toBe(false);
  await userMove(page, () => look(20, 30));                                   // you zoom the map in on km 20-30
  await page.waitForTimeout(300);
  await expect(page.locator('#wgp-zall')).toBeDisabled();                     // the profile: still the whole river
  expect((await copied(page)).get('x')).toBeNull();
});

test('hovering the open river on the map moves the crosshair and the card on the profile', async ({ page }) => {
  await page.goto(url(R1, '&ab=b'));
  await expect(page.locator('#wgp-prof .wgp-river')).toBeVisible();
  await expect.poll(() => page.evaluate(() => map.getView().getAnimating())).toBe(false);
  const at = (km) => page.evaluate(([km, data]) => fetch(data + 'rivers/r_1_1.json').then((r) => r.json()).then((d) => {
    const i = Math.round(km * 1000 / d.station_m), p = map.getPixelFromCoordinate(ol.proj.fromLonLat([d.lon[i], d.lat[i]])), v = map.getViewport().getBoundingClientRect();
    return [v.left + p[0], v.top + p[1]];
  }), [km, DATA]);
  const [x, y] = await at(20);
  await page.mouse.move(x - 3, y - 3); await page.mouse.move(x, y);
  await expect(page.locator('#wgp-tip')).toBeVisible();
  await expect(page.locator('#wgp-tip')).toContainText(/km (19|20|21)\.\d from the source/);
  await expect(page.locator('#wgp-rel line[stroke="#191919"]')).toHaveAttribute('visibility', 'visible');
  await page.mouse.move(x, y - 150);                                                // off the river
  await expect(page.locator('#wgp-tip')).toBeHidden();
});

test('↑ / ↓ move the sea by 10 (Shift: 1), also on the slider; not from a text box', async ({ page }) => {
  await page.goto(url(R1));
  const v = page.locator('#wgp-sea-v');
  await expect(v).toContainText('+0 m');
  await page.keyboard.press('ArrowUp'); await page.keyboard.press('ArrowUp');
  await expect(v).toContainText('+20 m');
  await page.keyboard.press('Shift+ArrowDown');
  await expect(v).toContainText('+19 m');
  await page.locator('#wgp-sea').focus(); await page.keyboard.press('ArrowRight');
  await expect(v).toContainText('+29 m');
  await page.locator('#wgp-rl-open').click();
  await page.locator('#wgp-rl-q').focus(); await page.keyboard.press('ArrowUp');
  await expect(v).toContainText('+29 m');
});

test('? opens the keys panel; Esc closes it, not the tray', async ({ page }) => {
  await page.goto(url(R1));
  await expect(page.locator('#wgp-title')).toContainText('Down River');
  await page.keyboard.press('?');
  await expect(page.locator('#wgp-keys')).toBeVisible();
  await expect(page.locator('#wgp-keys')).toContainText('Raise / lower by 10 m');
  await page.keyboard.press('Escape');
  await expect(page.locator('#wgp-keys')).toBeHidden();
  await expect(page.locator('#wgp')).toHaveClass(/open/);
  await page.locator('#wgp-keysbtn').click();
  await expect(page.locator('#wgp-keys')).toBeVisible();
});

test('the sea level you set stays as you go from river to river, until the profile is closed; a link\'s level too', async ({ page }) => {
  await page.goto(url(R1));
  await expect(page.locator('#wgp-title')).toContainText('Down River');
  const v = page.locator('#wgp-sea-v'), sea = page.locator('#wgp-sea');
  const atFloor = async () => expect(await sea.inputValue()).toBe(await sea.getAttribute('min'));
  await atFloor();                                                                // a river opened afresh: today's level
  await page.keyboard.press('ArrowUp'); await page.keyboard.press('ArrowUp');
  await expect(v).toContainText('+20 m');
  await page.locator('#wgp-next').click();                                       // another river: the level stays
  await expect(page.locator('#wgp-title')).not.toHaveText('Down River');
  await expect(v).toContainText('+20 m');
  expect(new URL(page.url()).searchParams.get('sea')).toBe('20');
  await page.locator('#wgp-prev').click();
  await expect(page.locator('#wgp-title')).toHaveText('Down River');
  await expect(v).toContainText('+20 m');
  await page.keyboard.press('Escape');                                           // closed: back to today's level
  await page.locator('#wgp-rl-open').click();
  await page.locator('#wgp-rl .row').filter({ hasText: 'Down River' }).first().click();
  await expect(page.locator('#wgp-title')).toContainText('Down River');
  await atFloor();
  await page.goto(url(R1, '&sea=40'));
  await expect(v).toContainText('+40 m');
  await page.locator('#wgp-next').click();
  await expect(page.locator('#wgp-title')).not.toHaveText('Down River');
  await expect(v).toContainText('+40 m');
});
test('closing the profile takes the sea back to today\'s level: the map\'s sea goes, and the next river opens dry', async ({ page }) => {
  await page.goto(url(R1));
  await expect(page.locator('#wgp-title')).toContainText('Down River');
  const seaLayerOn = () => page.evaluate(() => { const L = map.getLayers().getArray().find((l) => l instanceof ol.layer.WebGLTile); return !!L && L.getVisible(); });
  const sea = page.locator('#wgp-sea');
  await page.locator('#wgp-sea-up').click(); await page.locator('#wgp-sea-up').click();
  await expect(sea).toHaveValue('20');
  expect(await seaLayerOn()).toBe(true);
  await page.keyboard.press('Escape');
  await expect(page.locator('#wgp')).not.toHaveClass(/open/);
  expect(await seaLayerOn()).toBe(false);
  await page.locator('#wgp-rl-open').click();
  await page.locator('#wgp-rl .row').filter({ hasText: 'Down River' }).first().click();
  await expect(page.locator('#wgp-title')).toContainText('Down River');
  expect(await sea.inputValue()).toBe(await sea.getAttribute('min'));
  expect(await seaLayerOn()).toBe(false);
});

test('the TD IDs label their reaches above the profile', async ({ page }) => {
  await page.goto(url(R1));
  const L = page.locator('#wgp-prof text.wgp-tdl');
  await expect(L).toHaveText(['1 - 1 - 3', '1 - 1 - 6']);
  // selectable, to copy: a double-click selects the word under it (over the first "1": at the
  // label's middle, with Linux's fonts, it lands on a space)
  await L.first().dblclick({ position: { x: 2, y: 5 } });
  expect(await page.evaluate(() => window.getSelection().toString())).toMatch(/1|3/);
  expect(await L.first().getAttribute('data-tip')).toMatch(/^TD 1 - 1 - 3: km \d+–\d+ from the source, pour point at about km \d+$/);
});

test('the list starts longest first; "most watergaps" sorts by their number', async ({ page }) => {
  await page.goto(url(null, '&list=1'));
  const rows = page.locator('#wgp-rl .row[data-i]');
  await expect(rows).toHaveCount(3);
  await expect(page.locator('#wgp-rl-sort')).toHaveValue('km');
  await expect(page.locator('#wgp-rl-region')).toHaveValue('');
  await expect(rows.first()).toContainText('Down River');                    // 70 km, the longest
  await page.locator('#wgp-rl-sort').selectOption('tds');
  await rows.first().locator('.inf').hover();
  await expect(page.locator('#wgp-tt')).toContainText('2 transverse drainages');
});

test('"In map view" lists only the rivers crossing the map, follows your panning, and can be undone', async ({ page }) => {
  await page.goto(url(null, '&list=1'));
  const rows = page.locator('#wgp-rl .row[data-i]'), area = page.locator('#wgp-rl-region');
  await expect(rows).toHaveCount(3);
  await userMove(page, () => page.evaluate(() => { map.getView().setCenter(ol.proj.fromLonLat([6.7, 45.4])); map.getView().setZoom(9); }));
  await page.locator('#wgp-rl-ivseg button[data-v]').click();
  await expect(rows).toHaveCount(3);
  await userMove(page, () => page.evaluate(() => map.getView().setCenter(ol.proj.fromLonLat([100, 30]))));   // far away
  await expect(rows).toHaveCount(0);
  await expect(page.locator('#wgp-rl-n')).toHaveText('0 of 3');
  const more = page.locator('#wgp-rl [data-act=showall]');
  await expect(more).toContainText('3 more outside the map view');
  await more.click();
  await expect(rows).toHaveCount(3);
  await expect(area).toHaveValue('');
});

test('In map view: stepping through the list keeps it; only your own map moves refilter it', async ({ page }) => {
  await page.goto(url(null, '&list=1'));
  const rows = page.locator('#wgp-rl .row[data-i]'), area = page.locator('#wgp-rl-region');
  await expect(rows).toHaveCount(3);
  await userMove(page, () => page.evaluate(() => { map.getView().setCenter(ol.proj.fromLonLat([6.7, 45.4])); map.getView().setZoom(9); }));
  await page.locator('#wgp-rl-ivseg button[data-v]').click();
  await expect(rows).toHaveCount(3);
  const names = await page.locator('#wgp-rl .row[data-i] .nm').allTextContents();
  await rows.first().click();                                                    // the page zooms the map to it
  await expect(page.locator('#wgp-rl .row.cur .nm')).toHaveText(names[0]);
  await page.evaluate(() => map.getView().setZoom(14));                         // a late move of the page's, not yours
  await page.waitForTimeout(400);
  await expect(rows).toHaveCount(3);                                             // the list stays
  await page.keyboard.press(']');
  await expect(page.locator('#wgp-rl .row.cur .nm')).toHaveText(names[1]);
  await page.keyboard.press('n');
  await expect(page.locator('#wgp-rl .row.cur .nm')).toHaveText(names[2]);
  await expect(rows).toHaveCount(3);
  await userMove(page, () => page.evaluate(() => map.getView().setCenter(ol.proj.fromLonLat([100, 30]))));   // you move away
  await expect(rows).toHaveCount(0);
});

test('the where switch: In map view | the area dropdown (Everywhere or an area) | ✎ for a region', async ({ page }) => {
  await page.goto(url(null, '&list=1'));
  const rows = page.locator('#wgp-rl .row[data-i]'), seg = page.locator('#wgp-rl-ivseg'), area = page.locator('#wgp-rl-region');
  const vb = seg.locator('button[data-v="1"]');
  await expect(rows).toHaveCount(3);
  await expect(seg).toBeVisible();
  await expect(seg.locator('button[data-v]')).toHaveCount(1);                          // two parts: the button and the dropdown
  await expect(seg.locator('#wgp-rl-region')).toHaveCount(1);
  await expect(area.locator('option:checked')).toHaveText('Everywhere (3)');
  await expect(area).toHaveClass(/on/);
  await userMove(page, () => page.evaluate(() => { map.getView().setCenter(ol.proj.fromLonLat([7.3, 45.5])); map.getView().setZoom(12); }));
  await expect(vb).toHaveText('In map view (1)');
  expect((await seg.boundingBox()).height).toBeGreaterThan(20);                 // not squeezed by the list below it
  await vb.click();
  await expect(rows).toHaveCount(1);
  await expect(vb).toHaveClass(/on/);
  await expect(area).not.toHaveClass(/on/);
  await expect(area.locator('option:checked')).toHaveText('Area…');
  await area.selectOption('');                                                   // Everywhere, from the dropdown
  await expect(rows).toHaveCount(3);
  await expect(vb).not.toHaveClass(/on/);
  await expect(area).toHaveClass(/on/);
  await area.selectOption(await area.locator('option[value^="c:"]').first().getAttribute('value'));   // a continent
  await expect(area).toHaveClass(/on/);
  await page.evaluate(() => localStorage.setItem('wgp-regions', JSON.stringify([{ name: 'Box', poly: [[7, 45], [8, 45], [8, 46], [7, 46], [7, 45]], bbox: [7, 45, 8, 46] }])));
  await page.reload();
  await area.selectOption('r:Box');
  await expect(seg.locator('#wgp-rl-regedit')).toBeVisible();                     // a saved region: ✎ Edit is in the switch, after the dropdown
  const [ab, eb] = [await area.boundingBox(), await seg.locator('#wgp-rl-regedit').boundingBox()];
  expect(Math.abs(ab.y - eb.y)).toBeLessThan(4);
  await seg.locator('#wgp-rl-regedit').click();                                  // ✎ opens the edit row, and keeps the region
  await expect(page.locator('#wgp-rl-saverow')).toBeVisible();
  await expect(page.locator('#wgp-rl-regname')).toHaveValue('Box');
  await expect(area).toHaveValue('r:Box');
  await expect(vb).not.toHaveClass(/on/);
  await page.evaluate(() => localStorage.removeItem('wgp-regions'));
});

test('drawing a region: used and saved as "Region N" straight away; ✎ Edit renames, reshapes or deletes it', async ({ page }) => {
  await page.goto(url(null, '&list=1'));
  const rows = page.locator('#wgp-rl .row[data-i]'), area = page.locator('#wgp-rl-region'), row = page.locator('#wgp-rl-saverow');
  await expect(rows).toHaveCount(3);
  await page.evaluate(() => { map.getView().setCenter(ol.proj.fromLonLat([7.3, 45.5])); map.getView().setZoom(9); });
  await area.selectOption('+draw');
  const at = (lon, lat) => page.evaluate(([lon, lat]) => { const p = map.getPixelFromCoordinate(ol.proj.fromLonLat([lon, lat])), r = map.getViewport().getBoundingClientRect(); return [r.left + p[0], r.top + p[1]]; }, [lon, lat]);
  const pts = [await at(7.1, 45.3), await at(7.6, 45.3), await at(7.6, 45.7)];
  for (const [x, y] of pts) { await page.mouse.click(x, y); await page.waitForTimeout(120); }
  const [x, y] = await at(7.1, 45.7); await page.mouse.dblclick(x, y);
  await expect(area).toHaveValue('r:Region 1');                                  // used straight away
  await expect(row).toBeVisible();
  await expect(row).toContainText('Saved as “Region 1”');
  await expect(page.locator('#wgp-rl-regname')).toBeFocused();
  await page.keyboard.type('Upper Down');                                        // the name is selected: typing replaces it
  await page.keyboard.press('Enter');
  await expect(area).toHaveValue('r:Upper Down');
  await expect(row).toBeHidden();
  await expect(area.locator('option[value="r:Region 1"]')).toHaveCount(0);       // renamed, not copied
  await area.selectOption('+draw');
  for (const [x, y] of pts) { await page.mouse.click(x, y); await page.waitForTimeout(120); }
  await page.mouse.dblclick(x, y);
  await expect(area).toHaveValue('r:Region 1');                                  // the next free number
  await page.locator('#wgp-rl-regcancel').click();                               // Done: keeps the name
  await expect(row).toBeHidden();
  await expect(area).toHaveValue('r:Region 1');
  // ✎ Edit: rename, reshape, delete (and undo)
  await page.locator('#wgp-rl-regedit').click();
  await expect(row).toBeVisible();
  await expect(page.locator('#wgp-rl-regname')).toHaveValue('Region 1');
  await page.locator('#wgp-rl-regshape').click();
  await expect(page.locator('#wgp-rl-shapehint')).toBeVisible();
  const poly = () => page.evaluate(() => JSON.parse(localStorage.getItem('wgp-regions')).find((g) => g.name === 'Region 1').poly);
  const before = await poly();
  await expect.poll(() => page.evaluate(() => map.getView().getAnimating())).toBe(false);   // the zoom to the region, done
  const [cx, cy] = await at(before[1][0], before[1][1]);                         // drag a corner (where it is now)
  await page.mouse.move(cx - 3, cy - 3); await page.mouse.move(cx, cy); await page.waitForTimeout(100); await page.mouse.down(); await page.mouse.move(cx + 40, cy + 30, { steps: 5 }); await page.mouse.up();
  await expect.poll(async () => JSON.stringify(await poly())).not.toBe(JSON.stringify(before));
  await page.locator('#wgp-rl-regdel').click();
  await expect(area).toHaveValue('');
  await expect(area.locator('option[value="r:Region 1"]')).toHaveCount(0);
  await expect(page.locator('#wgp-toast')).toContainText('Deleted the region “Region 1”');
  await page.locator('#wgp-toast .act').click();                                 // Undo
  await expect(area).toHaveValue('r:Region 1');
  expect(JSON.stringify(await poly())).not.toBe(JSON.stringify(before));         // with its new shape
  await page.evaluate(() => localStorage.removeItem('wgp-regions'));
});

test('choosing a region or a continent zooms the map to it', async ({ page }) => {
  await page.goto(url(null, '&list=1'));
  await page.evaluate(() => localStorage.setItem('wgp-regions', JSON.stringify([{ name: 'Box', poly: [[20, 10], [22, 10], [22, 12], [20, 12], [20, 10]], bbox: [20, 10, 22, 12] }])));
  await page.reload();
  const area = page.locator('#wgp-rl-region');
  await expect(page.locator('#wgp-rl .row[data-i]').first()).toBeVisible();
  const view = () => page.evaluate(() => ol.proj.transformExtent(map.getView().calculateExtent(map.getSize()), 'EPSG:3857', 'EPSG:4326'));
  const settled = () => expect.poll(() => page.evaluate(() => map.getView().getAnimating())).toBe(false);
  await area.selectOption('r:Box'); await settled();
  let v = await view();
  expect(v[0]).toBeLessThan(20); expect(v[2]).toBeGreaterThan(22);              // the box in view, and not much more
  expect(v[1]).toBeLessThan(10); expect(v[3]).toBeGreaterThan(12);
  expect(v[2] - v[0]).toBeLessThan(15);
  const cont = await area.locator('option[value^="c:"]').first().getAttribute('value');
  await area.selectOption(cont); await settled();                               // a continent: its rivers' extent
  v = await view();
  const bb = await page.evaluate(() => fetch(new URLSearchParams(location.search).get('rivers') + 'rivers.json').then((r) => r.json()));
  const rs = (bb.rivers || bb).filter((r) => r.bb || r.lon != null);
  for (const r of rs) {
    const b = r.bb || [r.lon, r.lat, r.lon, r.lat];
    expect(b[0]).toBeGreaterThanOrEqual(v[0] - 0.01); expect(b[2]).toBeLessThanOrEqual(v[2] + 0.01);
  }
  expect(v[2] - v[0]).toBeLessThan(20);                                          // zoomed in on them, not the world
  await page.evaluate(() => localStorage.removeItem('wgp-regions'));
});

test('zoomed far out only the pour points are drawn; the other layers download afterwards in the background', async ({ page }) => {
  const asked = [];
  await page.route(/pub-cd860c4a373e4093b459558baa5eb15f\.r2\.dev/, (r) => { asked.push(decodeURIComponent(r.request().url().split('/').pop())); r.abort(); });
  await page.goto(url(null));
  await expect.poll(() => asked.length, { timeout: 10000 }).toBe(6);
  expect(asked[0]).toBe('pour points into the td.fgb');                     // first; no ?v=: the browser may keep it
  expect(asked.slice(1)).toEqual(['TD watersheds endorheic streams.fgb', 'points upstream of pp.fgb', 'TD reach.fgb',
    'points downstream of pp.fgb', 'TD watersheds exorheic streams.fgb']);   // one at a time, smallest first
  await expect(page.locator('body')).toHaveClass(/zoomed-out/);
  expect(await page.evaluate(() => map.getAllLayers().filter((l) => l.getSource().started).length)).toBe(1);   // only the pour points drawn
  await page.evaluate(() => map.getView().setZoom(7));
  await expect(page.locator('body')).not.toHaveClass(/zoomed-out/);
  await expect.poll(() => page.evaluate(() => map.getAllLayers().filter((l) => l.getSource().started).length)).toBe(6);
});

test('no background download when the browser asks to save data', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'connection', { value: { saveData: true, effectiveType: '4g' } }));
  const asked = [];
  await page.route(/pub-cd860c4a373e4093b459558baa5eb15f\.r2\.dev/, (r) => { asked.push(decodeURIComponent(r.request().url().split('/').pop())); r.abort(); });
  await page.goto(url(null));
  await expect.poll(() => asked.length).toBe(1);
  await page.waitForTimeout(6000);
  expect(asked).toEqual(['pour points into the td.fgb']);
});

test('the lines come in at the zoom where the pour-point dots grow to full size', async ({ page }) => {
  await page.route(/pub-cd860c4a373e4093b459558baa5eb15f\.r2\.dev/, (r) => r.abort());
  await page.goto(url(null));
  const at = (res) => page.evaluate((res) => { map.getView().setResolution(res); map.renderSync();
    return { lines: tdReachLayer.isVisible(map.getView()), far: document.body.classList.contains('zoomed-out') }; }, res);
  expect(await at(10001)).toEqual({ lines: false, far: true });
  expect(await at(10000)).toEqual({ lines: true, far: false });               // the dots' full size starts here too (resolution ≤ 10,000)
});

// ---------------------------------------------------------------- lab view (hidden)
const LAKES = '/tests/e2e/.fixture/out_lakes/';
const labUrl = (river, extra = '') => url(river, '&lakes=' + encodeURIComponent(LAKES) + extra);

test('lab view: off by default, nothing of it drawn or downloaded', async ({ page }) => {
  const asked = [];
  page.on('request', (r) => { if (r.resourceType() === 'fetch' && /out_lakes|profiles\/v1|lakes\/v1/.test(r.url())) asked.push(r.url()); });
  await page.goto(labUrl(R1));
  await expect(page.locator('#wgp-prof .wgp-river')).toBeVisible();
  await page.waitForTimeout(300);
  await expect(page.locator('#wgp-labtag')).toHaveCount(0);
  await expect(page.locator('.wgp-lab-cand, .wgp-lab-band')).toHaveCount(0);
  expect(asked).toEqual([]);
});

test('lab view: ?lab=1 draws the flood test and the discovered pour points; a click floods the lake; off without it', async ({ page }) => {
  await page.goto(labUrl(R1, '&lab=1'));
  await expect(page.locator('#wgp-labtag')).toBeVisible();
  await expect(page.locator('.wgp-lab-band').first()).toBeAttached();
  const cands = page.locator('.wgp-lab-cand');
  await expect(cands.first()).toBeAttached();
  await expect(page.locator('#wgp-legend')).toContainText('Discovered pour point');
  // TD 1 - 1 - 6's best (#1) is at the gorge (lon 6.575, ~41 km from the source; its window
  // is its reach and 10 km either side, so the gorge is in its window only)
  const best = page.locator('.wgp-lab-cand[data-tip*="#1 of TD 1 - 1 - 6"]').first();
  expect(await best.getAttribute('data-tip')).toMatch(/Discovered pour point #1 of TD 1 - 1 - 6 \(lab\), km 4[0-3]\./);
  await best.dispatchEvent('click');
  await expect(page.locator('#wgp-lab-info')).toContainText('Lake');
  await expect(page.locator('#wgp-lab-info')).toContainText('Volume');
  expect(await page.evaluate(() => map.getLayers().getArray().some((l) => l instanceof ol.layer.Image && l.getVisible()))).toBe(true);
  // Esc clears the lake first, then closes the tray
  await page.keyboard.press('Escape');
  await expect(page.locator('#wgp-lab-info')).toBeHidden();
  await expect(page.locator('#wgp')).toHaveClass(/open/);
  expect(await page.evaluate(() => map.getLayers().getArray().some((l) => l instanceof ol.layer.Image && l.getVisible()))).toBe(false);
  // stepping to the next river keeps it; Copy link leaves it out; without ?lab=1 it is off
  await page.keyboard.press(']');
  await expect(page.locator('#wgp-title')).not.toHaveText('Down River');
  expect(new URL(page.url()).searchParams.get('lab')).toBe('1');
  await expect(page.locator('#wgp-labtag')).toBeVisible();
  expect((await copied(page)).get('lab')).toBeNull();
  await page.goto(labUrl(R1));
  await expect(page.locator('#wgp-prof .wgp-river')).toBeVisible();
  await expect(page.locator('#wgp-labtag')).toHaveCount(0);
  await expect(page.locator('.wgp-lab-cand')).toHaveCount(0);
});

test('lab view: the hover tip gives the flood test there', async ({ page }) => {
  await page.goto(labUrl(R1, '&lab=1&x=35,45'));
  await expect(page.locator('.wgp-lab-band').first()).toBeAttached();
  const box = await page.locator('#wgp-prof').boundingBox();
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.6);
  await expect(page.locator('#wgp-tip')).toContainText('Flood test');
  await expect(page.locator('#wgp-tip')).toContainText('km plug');
});

test('← / → step from pour point to pour point; in the lab view the discovered ones too', async ({ page }) => {
  await page.goto(url(R1));
  await expect(page.locator('circle.wgp-pp')).toHaveCount(2);
  await page.keyboard.press('ArrowRight');                  // from the middle (~35 km): TD 6's, ~44 km
  await expect(page.locator('circle.wgp-pp.on')).toHaveCount(1);
  await expect(page.locator('#wgp-tip')).toContainText('Pour point (approx.) of TD 1 - 1 - 6');
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('#wgp-tip')).toContainText('Pour point (approx.) of TD 1 - 1 - 3');
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('#wgp-toast')).toContainText('No pour point farther upstream');
  // the sea level keeps ↑ / ↓; ← / → don't move it
  await expect(page.locator('#wgp-sea-v')).toContainText('above today');
  const sea = await page.locator('#wgp-sea').inputValue();
  await page.keyboard.press('ArrowRight');
  expect(await page.locator('#wgp-sea').inputValue()).toBe(sea);
  // lab view: a discovered pour point is a stop, and going to it floods its lake
  await page.goto(labUrl(R1, '&lab=1'));
  await expect(page.locator('.wgp-lab-cand').first()).toBeAttached();
  for (let n = 0; n < 12 && !(await page.locator('#wgp-lab-info').isVisible()); n++) await page.keyboard.press('ArrowRight');
  await expect(page.locator('#wgp-lab-info')).toContainText('(lab)');
});

test('lab view: click the profile to plug the river there; L hides and shows it all', async ({ page }) => {
  await page.goto(labUrl(R1, '&lab=1&x=30,50'));
  await expect(page.locator('.wgp-lab-band').first()).toBeAttached();
  const box = await page.locator('#wgp-prof').boundingBox();
  // a click (not a drag) in the gorge's stretch: a plug, its lake on the map and on the profile
  await page.mouse.click(box.x + box.width * 0.55, box.y + box.height * 0.6);
  await expect(page.locator('#wgp-lab-info')).toContainText(/Plug at km \d|#\d of TD/);
  await expect(page.locator('#wgp-lab-info')).toContainText('Water');
  await expect(page.locator('.wgp-lab-plug')).toHaveCount(1);
  await expect(page.locator('.wgp-lab-water')).toHaveCount(1);
  // a double-click still shows the whole river, and plugs nothing new
  const info = await page.locator('#wgp-lab-info').innerText();
  await page.mouse.dblclick(box.x + box.width * 0.3, box.y + box.height * 0.6);
  await expect(page.locator('#wgp-zall')).toBeDisabled();
  await page.waitForTimeout(400);
  expect(await page.locator('#wgp-lab-info').innerText()).toBe(info);
  // L: everything of the lab hidden (also the lake on the map), then back as it was
  const lakeShown = () => page.evaluate(() => map.getLayers().getArray().some((l) => l instanceof ol.layer.Image && l.getVisible()));
  expect(await lakeShown()).toBe(true);
  await page.keyboard.press('l');
  await expect(page.locator('#wgp-labshow')).toHaveText('Lakes: hidden');
  await expect(page.locator('.wgp-lab-band, .wgp-lab-cand, .wgp-lab-plug')).toHaveCount(0);
  await expect(page.locator('#wgp-lab-info')).toBeHidden();
  expect(await lakeShown()).toBe(false);
  await page.mouse.click(box.x + box.width * 0.55, box.y + box.height * 0.6);   // no plugging while hidden
  await page.waitForTimeout(400);
  await expect(page.locator('#wgp-lab-info')).toBeHidden();
  await page.locator('#wgp-labshow').click();
  await expect(page.locator('#wgp-labshow')).toHaveText('Lakes: shown');
  await expect(page.locator('.wgp-lab-plug')).toHaveCount(1);
  await expect(page.locator('#wgp-lab-info')).toBeVisible();
  expect(await lakeShown()).toBe(true);
});

test('lab view: water above the river on the profile and the map; off without the lab', async ({ page }) => {
  await page.goto(labUrl(R1));
  await expect(page.locator('#wgp-prof .wgp-river')).toBeVisible();
  await expect(page.locator('#wgp-rise-row')).toHaveCount(0);
  await page.goto(labUrl(R1, '&lab=1'));
  await expect(page.locator('#wgp-rise-v')).toHaveText('off');
  await expect(page.locator('.wgp-rise')).toHaveCount(0);
  await page.locator('#wgp-rise-up').click();
  await page.locator('#wgp-rise-up').click();
  await expect(page.locator('#wgp-rise-v')).toHaveText('+20 m');
  await expect(page.locator('.wgp-rise')).toHaveCount(1);
  await expect(page.locator('#wgp-legend')).toContainText('Water above the river');
  const layerOn = () => page.evaluate(() => map.getLayers().getArray().some((l) => l.getZIndex() === 99961 && l.getVisible()));
  expect(await layerOn()).toBe(true);
  // L hides it with the rest of the lab view
  await page.keyboard.press('l');
  await expect(page.locator('#wgp-rise-row')).toBeHidden();
  await expect(page.locator('.wgp-rise')).toHaveCount(0);
  expect(await layerOn()).toBe(false);
});

test('lab view: the list sorts by each river\'s biggest lake and filters bounded / unbounded ones', async ({ page }) => {
  await page.goto(url(null, '&list=1'));
  await expect(page.locator('#wgp-rl-rows .row').first()).toBeVisible();
  await expect(page.locator('#wgp-rl-lake')).toHaveCount(0);
  await expect(page.locator('#wgp-rl-sort option[value=la]')).toHaveCount(0);
  await page.goto(labUrl(null, '&list=1&lab=1'));
  await expect(page.locator('#wgp-rl-rows .row').first()).toBeVisible();
  await page.selectOption('#wgp-rl-sort', 'la');
  const rows = page.locator('#wgp-rl-rows .row .km');
  await expect(rows).toHaveText([/^lake \d+ km²$/, /^lake \d+ km²$/, /^lake \d+ km²$/]);
  await expect(page.locator('#wgp-rl-rows .row .nm')).toHaveText(['Down River', 'Backwards', /Tributary/]);   // biggest lake first
  await page.selectOption('#wgp-rl-sort', 'lv');
  await expect(rows.first()).toHaveText(/^lake [\d.]+ km³$/);
  await page.selectOption('#wgp-rl-lake', 'u');                                    // the test lakes all close
  await expect(page.locator('#wgp-rl-rows')).toContainText('No rivers match.');
  await page.selectOption('#wgp-rl-lake', 'b');
  await expect(rows).toHaveCount(3);
});

test('lab view: without the lake data the lake sort and filter are off, and the list stays whole', async ({ page }) => {
  await page.route('**/td_rivers.json', (r) => r.fulfill({ status: 404, body: 'nope' }));
  await page.goto(labUrl(null, '&list=1&lab=1'));
  await expect(page.locator('#wgp-rl-rows .row').first()).toBeVisible();
  await page.selectOption('#wgp-rl-lake', 'b');
  await page.selectOption('#wgp-rl-sort', 'la');
  await expect(page.locator('#wgp-rl-rows .row')).toHaveCount(3);
  await expect(page.locator('#wgp-rl-n')).toContainText('lakes unavailable');
  await expect(page.locator('#wgp-rl-n')).toHaveAttribute('data-tip', /HTTP 404/);
});

test('lab view: the traced river of each flood test is drawn on the map, and hidden with the rest', async ({ page }) => {
  await page.goto(labUrl(R1, '&lab=1'));
  await expect(page.locator('#wgp-legend')).toContainText('Traced river');
  const traces = () => page.evaluate(() => {
    const l = map.getLayers().getArray().find((x) => x.getZIndex() === 99978);
    return l && l.getVisible() ? l.getSource().getFeatures().length : 0;
  });
  await expect.poll(traces).toBe(2);                         // Down River's two TDs
  await page.keyboard.press('l');
  expect(await traces()).toBe(0);
  await page.keyboard.press('l');
  expect(await traces()).toBe(2);
});
