// A click (a tap) on the map opens what is under it in the tray: a TD opens its river on
// the Profile tab with the TD chosen; several TDs give a list to choose from; a feature of
// a river without a profile opens the Details tab alone. The dataset's layers are off in
// the tests: each test puts its own features on the map, in layers named as the site's.
// Data: the synthetic fixture (make_fixture.py), as in tray.spec.js.
const { test, expect } = require('@playwright/test');

const DATA = '/tests/e2e/.fixture/out/';
const R1 = '1 - 1';
const TD6 = '1 - 1 - 6 - Poss TD', TD3 = '1 - 1 - 3 - Poss TD';
const url = (river, extra = '') => `/?${river ? 'river=' + encodeURIComponent(river) + '&' : ''}rivers=${encodeURIComponent(DATA)}${extra}`;
const AT = [700, 200];   // the map pixel clicked (clear of the title, the tray and the layer switcher)

test.beforeEach(async ({ page }) => {
  const goto = page.goto.bind(page);
  page.goto = (u, o) => goto(u, { waitUntil: 'domcontentloaded', ...o });
  await page.route(/pub-cd860c4a373e4093b459558baa5eb15f\.r2\.dev|server\.arcgisonline\.com|elevation-tiles-prod/, (r) => r.abort());
});

// features at the clicked pixel, each in a layer with the site's title: [[layer title, props]]
const place = (page, feats) => page.evaluate(([feats, at]) => {
  const c = map.getCoordinateFromPixel(at);
  feats.forEach(([title, props], n) => {
    const f = new ol.Feature(Object.assign({ geometry: new ol.geom.Point(c) }, props));
    overlayGroup.getLayers().push(new ol.layer.Vector({ name: title, zIndex: 200 + n, source: new ol.source.Vector({ features: [f] }) }));
  });
  map.renderSync();
}, [feats, AT]);
const click = (page) => page.mouse.click(AT[0], AT[1]);
const reach = (td, river, extra) => ['TD reach', Object.assign({ TD_INDEX_NO: td, STREAM_INDEX_NO: river, RIVER_NAME: 'Down River', ID_METHOD: 'REM algorithm', LENGTH: 6.2 }, extra)];
const pp = (td, river) => ['Pour points (PP) into the TD', { TD_INDEX_NO: td, STREAM_INDEX_NO: river, RIVER_NAME: 'Down River', ELEVATION: 250, DATABASE_INDEX_NO: 'PP-' + td }];
const ready = (page) => expect.poll(() => page.evaluate(() => typeof map !== 'undefined' && !!map.getView().getCenter() && typeof WGProfile !== 'undefined')).toBe(true);

test('a click on a TD opens its river on the Profile tab, with the TD chosen; Details has its attributes', async ({ page }) => {
  await page.goto(url(null)); await ready(page);
  await place(page, [reach(TD6, R1), pp(TD6, R1)]);
  await click(page);
  await expect(page.locator('#wgp-title')).toContainText('Down River');
  await expect(page.locator('#wgp-td')).toHaveText('TD 1 - 1 - 6');
  await expect(page.locator('#wgp-tabs button[data-v=prof]')).toHaveClass(/on/);
  await expect(page.locator('#wgp-tabs button').first()).toContainText('Profile');   // the leftmost tab
  await expect(page.locator('#wgp-prof .wgp-pp.on')).toHaveCount(1);          // marked on the profile
  expect(new URL(page.url()).searchParams.get('td')).toBe(TD6);
  await expect(page.locator('#popup')).toHaveCount(0);                         // no info box any more
  await page.locator('#wgp-tabs button[data-v=det]').click();
  await expect(page.locator('#wgp-det')).toContainText('TD reach');
  await expect(page.locator('#wgp-det')).toContainText('REM algorithm');
  await expect(page.locator('#wgp-det')).toContainText('Pour point');
  await expect(page.locator('#wgp-det')).toContainText('PP-' + TD6);
  const fb = await page.locator('#wgp-det a.fb').getAttribute('href');
  expect(fb).toContain('github.com/Watergaps/watergaps/issues/new');
  expect(decodeURIComponent(fb)).toContain(TD6);
  await page.locator('#wgp-tabs button[data-v=prof]').click();
  // the chip clears the choice
  await page.locator('#wgp-td').click();
  await expect(page.locator('#wgp-td')).toBeHidden();
  await expect(page.locator('#wgp-prof .wgp-pp.on')).toHaveCount(0);
  expect(new URL(page.url()).searchParams.get('td')).toBeNull();
});

test('Details: a summary in plain words, the fields folded away; on a desktop the tray fits it', async ({ page }) => {
  await page.goto(url(null)); await ready(page);
  await place(page, [reach(TD6, R1), pp(TD6, R1)]);
  await click(page);
  await page.locator('#wgp-tabs button[data-v=det]').click();
  await expect(page.locator('#wgp-det .sum')).toContainText('Found by REM algorithm');
  await expect(page.locator('#wgp-det .sum')).toContainText('Reach 6 km');           // from the profile (km 44.6–50.8)
  await expect(page.locator('#wgp-det .sum')).toContainText('Pour point 250 m asl');
  await expect(page.locator('#wgp-det details')).not.toHaveAttribute('open', '');
  const h = async () => (await page.locator('#wgp').boundingBox()).height;
  const closed = await h();
  await page.locator('#wgp-det summary').click();                                    // All attributes
  await expect(page.locator('#wgp-det .attrs').first()).toBeVisible();
  await expect.poll(h).toBeGreaterThan(closed + 10);
  await page.locator('#wgp-tabs button[data-v=prof]').click();
  await expect.poll(h).toBeGreaterThan(300);                                          // the Profile tab: its own height
  await page.locator('#wgp-tabs button[data-v=det]').click();
  await expect(page.locator('#wgp-det details')).toHaveAttribute('open', '');         // remembered
  await page.locator('#wgp-det summary').click();
  await expect.poll(h).toBeLessThan(200);                                             // fits the summary
});

test('the tab you chose is kept: another TD (or a visit later) opens on it, at the same height', async ({ page }) => {
  await page.goto(url(null)); await ready(page);
  await place(page, [reach(TD6, R1)]);
  await click(page);
  await expect(page.locator('#wgp-tabs button[data-v=prof]')).toHaveClass(/on/);    // until you choose: Profile
  await page.locator('#wgp-tabs button[data-v=det]').click();
  await page.locator('#wgp-tabs button[data-v=prof]').click();                      // chosen
  const h = async () => Math.round((await page.locator('#wgp').boundingBox()).height);
  const h0 = await h();
  await page.evaluate(() => overlayGroup.getLayers().getArray().filter((l) => l.get('name')).forEach((l) => overlayGroup.getLayers().remove(l)));
  await place(page, [reach(TD3, R1)]);
  await click(page);
  await expect(page.locator('#wgp-td')).toHaveText('TD 1 - 1 - 3');
  await expect(page.locator('#wgp-tabs button[data-v=prof]')).toHaveClass(/on/);
  expect(await h()).toBe(h0);
  // Details with all the attributes: kept too, across a reload
  await page.locator('#wgp-tabs button[data-v=det]').click();
  await page.locator('#wgp-det summary').click();
  const h1 = await h();
  await page.reload(); await ready(page);
  // the reloaded link opens its river and fits the map to it: let that finish first, or on a slow
  // machine the map moves after the TD is placed and the click misses it
  await expect(page.locator('#wgp-td')).toHaveText('TD 1 - 1 - 3');
  await expect(page.locator('#wgp-sub')).not.toContainText('loading');
  const still = () => page.evaluate(() => new Promise((ok) => { const c = map.getView().getCenter().join(); setTimeout(() => ok(!map.getView().getAnimating() && map.getView().getCenter().join() === c), 300); }));
  await expect.poll(still).toBe(true);
  await place(page, [reach(TD6, R1), pp(TD6, R1)]);
  await click(page);
  await expect(page.locator('#wgp-tabs button[data-v=det]')).toHaveClass(/on/);
  await expect(page.locator('#wgp-det details')).toHaveAttribute('open', '');
  await expect.poll(h).toBeGreaterThan(h1 - 30);
});

test('the layers panel: open at the start, in line with the search, above everything, closed by a click elsewhere or Esc', async ({ page }) => {
  await page.goto(url(R1)); await ready(page);
  const top = async (s) => (await page.locator(s).boundingBox()).y;
  expect(await top('.layer-switcher button')).toBe(await top('#search-container'));
  await expect(page.locator('.layer-switcher .panel')).toBeVisible();          // open from the start, so the symbols are explained
  await expect(page.locator('.layer-switcher button')).toBeVisible();          // still there, to close it
  await page.mouse.click(300, 300);
  await expect(page.locator('.layer-switcher .panel')).toBeHidden();
  await page.locator('.layer-switcher button').click();
  await page.keyboard.press('Escape');
  await expect(page.locator('.layer-switcher .panel')).toBeHidden();
  await expect(page.locator('#wgp')).toHaveClass(/open/);                       // Esc closed the panel, not the tray
  // clicking the search button while the overlays card is open closes overlays and opens search
  await page.locator('.layer-switcher button').click();
  await expect(page.locator('.layer-switcher .panel')).toBeVisible();
  await page.locator('#search-btn').click();
  await expect(page.locator('.layer-switcher .panel')).toBeHidden();
  await expect(page.locator('#search-input')).toBeVisible();
  await expect(page.locator('#search-input')).toBeFocused();
});

test('another TD of the open river: only the choice changes', async ({ page }) => {
  await page.goto(url(R1)); await ready(page);
  await expect(page.locator('#wgp-prof .wgp-river')).toBeVisible();
  await page.waitForTimeout(600);                                            // the map's own move to the river
  await place(page, [reach(TD3, R1)]);
  const h0 = await page.evaluate(() => history.length);
  await click(page);
  await expect(page.locator('#wgp-td')).toHaveText('TD 1 - 1 - 3');
  await expect(page.locator('#wgp-zall')).toBeDisabled();                      // still the whole river
  expect(await page.evaluate(() => history.length)).toBe(h0);                  // the address changed in place
  expect(new URL(page.url()).searchParams.get('td')).toBe(TD3);
});

test('several TDs under the click: a list to choose from', async ({ page }) => {
  await page.goto(url(null)); await ready(page);
  await place(page, [reach(TD6, R1), pp(TD6, R1), reach(TD3, R1), ['TD watershed exorheic', { STREAM_INDEX_NO: '9 - 9' }]]);
  await click(page);
  await expect(page.locator('#wgp-pick')).toContainText('2 TDs here');        // a reach and its pour point are one TD; streams aren't listed
  await expect(page.locator('#wgp-pick .opt')).toHaveCount(2);
  await page.locator('#wgp-pick .opt', { hasText: '1 - 1 - 3' }).click();
  await expect(page.locator('#wgp-pick')).toBeHidden();
  await expect(page.locator('#wgp-td')).toHaveText('TD 1 - 1 - 3');
  await expect(page.locator('#wgp-det')).toContainText('TD reach');
});

test('a stream of a river without a profile: the Details tab alone', async ({ page }) => {
  await page.goto(url(null)); await ready(page);
  await place(page, [['TD watershed exorheic', { STREAM_INDEX_NO: '4 - 1', RIVER_NAME: 'Dry Creek', ORD_CLAS: 3 }]]);
  await click(page);
  await expect(page.locator('#wgp-title')).toHaveText('Dry Creek');
  await expect(page.locator('#wgp-det')).toBeVisible();
  await expect(page.locator('#wgp-det')).toContainText('no profile');
  await expect(page.locator('#wgp-det')).toContainText('ORD_CLAS');
  await expect(page.locator('#wgp-tabs button[data-v=prof]')).toBeHidden();
  await expect(page.locator('#wgp-prof')).toBeHidden();
});

test('a stream of a river with a profile opens it, with no TD chosen', async ({ page }) => {
  await page.goto(url(null)); await ready(page);
  await place(page, [['TD watershed exorheic', { STREAM_INDEX_NO: '2 - 1', RIVER_NAME: 'Backwards' }]]);
  await click(page);
  await expect(page.locator('#wgp-title')).toHaveText('Backwards');
  await expect(page.locator('#wgp-td')).toBeHidden();
  await expect(page.locator('#wgp-det')).toContainText('Backwards');
});

test('a link with a TD opens the river with it chosen; Copy link keeps it; Back and Forward restore it', async ({ page }) => {
  await page.addInitScript(() => {
    window.__copied = [];
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: (s) => { window.__copied.push(s); return Promise.resolve(); } } });
  });
  await page.goto(url(R1, '&td=' + encodeURIComponent(TD6)));
  await expect(page.locator('#wgp-td')).toHaveText('TD 1 - 1 - 6');
  await page.locator('#wgp-share').click();
  await expect.poll(() => page.evaluate(() => window.__copied.length)).toBe(1);
  expect(new URL(await page.evaluate(() => window.__copied[0])).searchParams.get('td')).toBe(TD6);
  await page.locator('#wgp-tabs button[data-v=det]').click();
  await page.locator('#wgp-next').click();                                     // another river: on the tab you chose
  await expect(page.locator('#wgp-td')).toBeHidden();
  await expect(page.locator('#wgp-tabs button[data-v=det]')).toHaveClass(/on/);
  await page.goBack();
  await expect(page.locator('#wgp-td')).toHaveText('TD 1 - 1 - 6');
});

test('the search: a TD reach near the place found opens as if clicked; the place is named in a notice', async ({ page }) => {
  await page.goto(url(null)); await ready(page);
  await page.evaluate(() => WGProfile.notice('Somewhere, Some Country'));
  await expect(page.locator('#wgp-toast')).toHaveText('Somewhere, Some Country');
  await page.evaluate(([td, r]) => WGProfile.pick([{ props: { TD_INDEX_NO: td, STREAM_INDEX_NO: r }, layer: 'TD reach' }]), [TD6, R1]);
  await expect(page.locator('#wgp-td')).toHaveText('TD 1 - 1 - 6');
});

test('a click on an upstream or downstream point on a TD reach shows both the reach and the point attributes', async ({ page }) => {
  await page.goto(url(null)); await ready(page);
  await place(page, [
    reach(TD6, R1),
    ['Points downstream of PP', { TD_INDEX_NO: TD6, STREAM_INDEX_NO: R1, RIVER_NAME: 'Down River', ELEVATION: 165, PP_RELAT: 'Downstream', COMB_HYDROL_LITHOL: 'Metamorphics', TECTONIC_SETTING: 'Orogenic belt', DATABASE_INDEX_NO: 'DN-' + TD6 }],
  ]);
  await click(page);
  await page.locator('#wgp-tabs button[data-v=det]').click();
  await expect(page.locator('#wgp-det')).toContainText('Downstream point 165 m asl');
  await expect(page.locator('#wgp-det')).toContainText('Metamorphics');
  await expect(page.locator('#wgp-det')).toContainText('Orogenic belt');
  await page.locator('#wgp-det summary').click();
  await expect(page.locator('#wgp-det')).toContainText('TD reach');
  await expect(page.locator('#wgp-det')).toContainText('Point downstream of PP');
  await expect(page.locator('#wgp-det')).toContainText('DN-' + TD6);
  // same for an upstream point
  await page.evaluate(([td, r]) => WGProfile.pick([
    { layer: 'TD reach', props: { TD_INDEX_NO: td, STREAM_INDEX_NO: r, RIVER_NAME: 'Down River', ID_METHOD: 'REM algorithm' } },
    { layer: 'Points upstream of PP', props: { TD_INDEX_NO: td, STREAM_INDEX_NO: r, RIVER_NAME: 'Down River', ELEVATION: 310, PP_RELAT: 'Upstream', DATABASE_INDEX_NO: 'UP-' + td } },
  ]), [TD6, R1]);
  await expect(page.locator('#wgp-det')).toContainText('Upstream point 310 m asl');
  await expect(page.locator('#wgp-det')).toContainText('Point upstream of PP');
  await expect(page.locator('#wgp-det')).toContainText('UP-' + TD6);
  // even if a TD reach has no pour point in the profile JSON (pp: null), clicking its point still shows its TD & point details
  const NO_PP = '1 - 1 - 99 - Poss TD';
  await page.evaluate(([td, r]) => WGProfile.pick([
    { layer: 'TD reach', props: { TD_INDEX_NO: td, STREAM_INDEX_NO: r, RIVER_NAME: 'Down River', ID_METHOD: 'REM algorithm' } },
    { layer: 'Points downstream of PP', props: { TD_INDEX_NO: td, STREAM_INDEX_NO: r, RIVER_NAME: 'Down River', ELEVATION: 140, PP_RELAT: 'Downstream', DATABASE_INDEX_NO: 'DN-' + td } },
  ]), [NO_PP, R1]);
  await expect(page.locator('#wgp-td')).toHaveText('TD 1 - 1 - 99');
  await expect(page.locator('#wgp-det')).toContainText('Downstream point 140 m asl');
  await expect(page.locator('#wgp-det')).toContainText('DN-' + NO_PP);
});

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  test('a tap on a TD opens the tray on Profile, the first tab; then Details', async ({ page }) => {
    await page.goto(url(null)); await ready(page);
    await page.evaluate(() => map.updateSize());
    await page.evaluate(() => { window.__at = [200, 300]; });
    await page.evaluate(([feats]) => {
      const c = map.getCoordinateFromPixel([200, 300]);
      feats.forEach(([title, props]) => overlayGroup.getLayers().push(new ol.layer.Vector({ name: title, source: new ol.source.Vector({ features: [new ol.Feature(Object.assign({ geometry: new ol.geom.Point(c) }, props))] }) })));
      map.renderSync();
    }, [[reach(TD6, R1)]]);
    await page.touchscreen.tap(204, 303);                                       // a finger's few pixels off still hits
    await expect(page.locator('#wgp-td')).toHaveText('TD 6');                   // a phone: the TD's own number (the river's id is in the river)
    expect((await page.locator('#wgp-title').boundingBox()).width).toBeGreaterThan(55);   // the name still shows
    for (const v of ['prof', 'det']) await expect(page.locator(`#wgp-tabs button[data-v=${v}]`)).toBeVisible();
    await expect(page.locator('#wgp-tabs button[data-v=prof]')).toHaveClass(/on/);
    await expect(page.locator('#wgp-prof .wgp-pp.on')).toHaveCount(1);
    await page.locator('#wgp-tabs button[data-v=det]').click();
    await expect(page.locator('#wgp-det')).toContainText('REM algorithm');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
});
