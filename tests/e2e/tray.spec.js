// The elevation-profile tray, end to end in a real browser (fresh profile per test).
// Data: the synthetic fixture (make_fixture.py): River 1 has a lake behind a gorge,
// River 2 runs over a plain.
const { test, expect } = require('@playwright/test');

const DATA = '/tests/e2e/.fixture/out/';
const R1 = '1 - 1 - 1 - Poss TD', R2 = '2 - 1 - 1 - Poss TD';
// Review unless a test asks for a view (the page's own default is the Lake tour)
const url = (td, extra = '') => `/?td=${encodeURIComponent(td)}&profiles=${encodeURIComponent(DATA)}${/[?&](view|mode)=/.test(extra) ? '' : '&view=review'}${extra}`;

test.beforeEach(async ({ page }) => {
  // The tray needs none of the site's map layers (FlatGeobuf files of up to 85 MB on R2)
  // or the basemap tiles: skipping them keeps each test to about a second.
  await page.route(/pub-cd860c4a373e4093b459558baa5eb15f\.r2\.dev|server\.arcgisonline\.com|elevation-tiles-prod/, (r) => r.abort());
  // record what Copy link copies (no clipboard permission needed)
  await page.addInitScript(() => {
    window.__copied = [];
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: (s) => { window.__copied.push(s); return Promise.resolve(); } } });
  });
});

const lakeInfo = (page) => page.locator('#wgp-lake-info');

test('a river opens with its profile and the lake behind the predicted plug', async ({ page }) => {
  await page.goto(url(R1));
  await expect(page.locator('#wgp-title')).toHaveText('River 1 — elevation profile');
  await expect(lakeInfo(page)).toContainText('held behind the plug');
  await expect(page.locator('#wgp-prof path').first()).toBeVisible();
  await expect(page.locator('#wgp-outlets tr[data-rank]').first()).toBeVisible();
});

test('the info box follows the plug from a link to another candidate', async ({ page }) => {
  await page.goto(url(R1, '&km=10'));
  await expect(page.locator('#wgp-tip')).toBeVisible();
  const before = await lakeInfo(page).innerText();
  await page.waitForTimeout(600);                 // keys are ignored for 0.5 s after a river opens
  await page.keyboard.press('0');                 // 0: plug at the published pour point
  await expect(lakeInfo(page)).not.toHaveText(before);
  const plugKm = (await lakeInfo(page).innerText()).match(/Plug km ([\d.]+)/)[1];
  await expect(page.locator('#wgp-tip b').first()).toHaveText(`km ${plugKm}`);
});

test('Explore hides the review tools, and Enter goes on to the next river', async ({ page }) => {
  await page.goto(url(R1));
  await expect(page.locator('#wgp-title')).toContainText('River 1');
  await page.locator('#wgp-view').selectOption('full');
  await expect(page.locator('#wgp-review')).toBeHidden();
  await expect(page.locator('#wgp-xs')).toBeVisible();          // the cross-section stays
  await page.waitForTimeout(600);
  await page.keyboard.press('Enter');
  await expect(page.locator('#wgp-title')).toContainText('River 2');
});

test('Copy link hands out the share page with the view, without td', async ({ page }) => {
  await page.goto(url(R1, '&km=10'));
  await expect(lakeInfo(page)).toContainText('Plug km');
  await page.locator('#wgp-share').click();
  await expect.poll(() => page.evaluate(() => window.__copied.length)).toBe(1);
  const copied = new URL(await page.evaluate(() => window.__copied[0]));
  expect(copied.pathname).toBe(DATA + 'r/1_1_1_poss_td.html');
  expect(copied.searchParams.get('td')).toBeNull();
  expect(copied.searchParams.get('km')).not.toBeNull();
  // the share page itself sends people on to the map with that view
  await page.goto(copied.href);
  await expect(page).toHaveURL(/\/\?td=/);
  const landed = new URL(page.url()).searchParams;
  expect(landed.get('td')).toBe(R1);
  expect(landed.get('km')).toBe(copied.searchParams.get('km'));
  await expect(page.locator('#wgp-title')).toContainText('River 1');
});

test('the river list finds a river by its id however it is written', async ({ page }) => {
  await page.goto(url(R1, '&list=1'));
  const rows = page.locator('#wgp-rl .row[data-i]');
  await expect(rows).toHaveCount(2);
  await page.locator('#wgp-rl-q').fill('2-1-1');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('River 2');
});

test('a region in a link is added to your regions and filters the list', async ({ page }) => {
  // a box around River 1 only (encodePoly of 6.2-6.5 E, 45.4-45.6 N)
  await page.goto(url(R1, '&list=1&area=r%3ABox&rg=6200,45400,300,0,0,200,-300,0'));
  await expect(page.locator('#wgp-rl .row[data-i]')).toHaveCount(1);
  await expect(page.locator('#wgp-rl .row[data-i]').first()).toContainText('River 1');
  const regions = await page.evaluate(() => JSON.parse(localStorage.getItem('wgp-regions')));
  expect(regions.map((g) => g.name)).toEqual(['Box']);
});

test('a note typed just before moving on is saved on its own river', async ({ page }) => {
  await page.goto(url(R1, '&list=1'));
  await expect(page.locator('#wgp-title')).toContainText('River 1');
  await page.locator('#wgp-rv-note-btn').click();
  await page.locator('#wgp-rv-note').type('gorge looks right');
  await page.locator('#wgp-rv-fwd').click();                // within the 0.4 s before the note is saved
  await expect(page.locator('#wgp-title')).toContainText('River 2');
  await page.waitForTimeout(700);
  const notes = await page.evaluate(() => JSON.parse(localStorage.getItem('wgp-notes') || '{}'));
  expect(notes).toEqual({ [R1]: 'gorge looks right' });
});

test('shortcuts still work after using a slider with the mouse', async ({ page }) => {
  await page.goto(url(R1));
  await expect(lakeInfo(page)).toContainText('Plug km');
  const plugKm = async () => (await lakeInfo(page).innerText()).match(/Plug km ([\d.]+)/)[1];
  const before = await plugKm();
  await page.locator('#wgp-level').click();                 // the water level, with the mouse
  await page.waitForTimeout(600);                           // (keys wait 0.5 s after a river opens)
  await page.keyboard.press('0');                           // 0: plug at the published pour point
  await expect.poll(plugKm).not.toBe(before);
});

test('while the next river fails to load, nothing is recorded on the previous one', async ({ page }) => {
  await page.route(/2_1_1_poss_td\.json/, (r) => r.fulfill({ status: 404, body: '' }));
  await page.goto(url(R1, '&list=1'));
  await expect(lakeInfo(page)).toContainText('Plug km');
  await page.locator('#wgp-rv-fwd').click();
  await expect(page.locator('#wgp .msg')).toContainText('Could not load this profile');
  await expect(page.locator('#wgp-outlets')).toBeHidden();
  await page.locator('#wgp-review button[data-rv=published]').click({ force: true });
  const picks = await page.evaluate(() => JSON.parse(localStorage.getItem('wgp-picks') || '{}'));
  expect(picks).toEqual({});
});

const picksOf = (page) => page.evaluate((td) => (JSON.parse(localStorage.getItem('wgp-picks') || '{}')[td] || []).map((p) => p.source), R1);

test('the table, Space and ◆ Prediction record the same pick for the same candidate', async ({ page }) => {
  await page.goto(url(R1));
  await expect(page.locator('#wgp-outlets tr[data-rank="1"]')).toBeVisible();
  const sources = [];
  await page.locator('#wgp-outlets tr[data-rank="1"] button[data-act=pick]').click();      // the table
  sources.push((await picksOf(page))[0]);
  await page.locator('#wgp-outlets tr[data-rank="1"] button[data-act=pick]').click();      // removes it
  await page.waitForTimeout(600);
  await page.keyboard.press('1'); await page.keyboard.press(' ');                          // the keyboard
  sources.push((await picksOf(page))[0]);
  await page.keyboard.press('Delete');
  await page.locator('#wgp-review button[data-rv=prediction]').click();                    // ◆ Prediction
  sources.push((await picksOf(page))[0]);
  expect(sources[0]).toMatch(/^outlet #1/);
  expect(new Set(sources).size).toBe(1);
});

test('importing a pick made elsewhere at the same spot does not duplicate it', async ({ page }) => {
  await page.goto(url(R1));
  await expect(page.locator('#wgp-outlets tr[data-rank="1"]')).toBeVisible();
  await page.locator('#wgp-outlets tr[data-rank="1"] button[data-act=pick]').click();
  const mine = await page.evaluate((td) => JSON.parse(localStorage.getItem('wgp-picks'))[td][0], R1);
  // the same spot, labelled the way the ◆ button used to, from another browser
  const theirs = { ...mine, source: 'predicted (outlet #1)', picked_at: '2026-11-30T10:00:00.000Z' };
  await page.locator('#wgp-rv-file').setInputFiles({ name: 'picks.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ format: 2, picks: [theirs] })) });
  await expect(page.locator('body')).toContainText(/already/i);
  expect((await picksOf(page)).length).toBe(1);
});

test('the water level goes only a little past the spill level, and past it is overflow', async ({ page }) => {
  await page.goto(url(R1));
  await expect(lakeInfo(page)).toContainText('held behind the plug');
  const spill = +(await lakeInfo(page).innerText()).match(/Spill \+([\d.]+) m/)[1];
  const max = +(await page.locator('#wgp-level').getAttribute('max'));
  expect(max).toBeGreaterThan(spill);
  expect(max).toBeLessThanOrEqual(spill + Math.max(5, 0.15 * spill) + 1);     // not +600 m
  await page.locator('#wgp-level').evaluate((el) => { el.value = el.max; el.dispatchEvent(new Event('input')); });
  await expect(lakeInfo(page)).toContainText('overflows around the plug');
  await expect(lakeInfo(page)).toContainText('Lake –');
  await expect(page.locator('#wgp-level-over')).toBeVisible();
});

test('the cross-section shows the water level of the lake on the map', async ({ page }) => {
  await page.goto(url(R1));
  await expect(lakeInfo(page)).toContainText('held behind the plug');
  await expect(page.locator('#wgp-xs text').filter({ hasText: /^(lake|water level)/ })).toHaveCount(1);
  // pushed into overflow, it says so
  await page.locator('#wgp-level').evaluate((el) => { el.value = el.max; el.dispatchEvent(new Event('input')); });
  await expect(page.locator('#wgp-xs text').filter({ hasText: /^overflow/ })).toHaveCount(1);
});

test('the Simple explore view shows only the prediction, and a link keeps the view', async ({ page }) => {
  await page.goto(url(R1, '&mode=explore&view=simple'));
  await expect(lakeInfo(page)).toContainText('held behind the plug');
  await expect(page.locator('#wgp-view')).toHaveValue('simple');
  await expect(page.locator('#wgp-outlets')).toBeHidden();
  await expect(page.locator('#wgp-plug')).toBeHidden();
  await expect(page.locator('#wgp-level')).toBeHidden();
  await page.locator('#wgp-share').click();
  await expect.poll(() => page.evaluate(() => window.__copied.length)).toBe(1);
  expect(new URL(await page.evaluate(() => window.__copied[0])).searchParams.get('view')).toBe('simple');
  await page.locator('#wgp-view').selectOption('standard');
  await expect(page.locator('#wgp-level')).toBeVisible();
});

test('the Lake tour steps through the candidate lakes without the table', async ({ page }) => {
  await page.goto(url(R1, '&mode=explore&view=lakes'));
  await expect(lakeInfo(page)).toContainText('Plug km');
  await expect(page.locator('#wgp-outlets')).toBeHidden();
  await expect(page.locator('#wgp-lake-op')).toBeHidden();
  await expect(page.locator('#wgp-lake-hide')).toBeHidden();
  const tour = page.locator('#wgp-tour-v');
  await expect(tour).toContainText(' of ');
  const before = await tour.innerText(), plugBefore = await lakeInfo(page).innerText();
  await page.locator(before.startsWith('Published') ? '#wgp-tour-next' : '#wgp-tour-prev').click();
  await expect(tour).not.toHaveText(before);
  await expect(lakeInfo(page)).not.toHaveText(plugBefore);
});

test('the water level readout explains itself in a tooltip', async ({ page }) => {
  await page.goto(url(R1));
  await expect(lakeInfo(page)).toContainText('held behind the plug');
  await expect(page.locator('#wgp-level-v')).toHaveAttribute('data-tip', /above the river bed at the plug.*above sea level \(asl\)/);
  await expect(page.locator('#wgp-level-v')).not.toHaveAttribute('title', /.+/);
});

test('Reset (and a double-click on the slider) puts the water level back to the fullest lake that holds', async ({ page }) => {
  await page.goto(url(R1));
  await expect(lakeInfo(page)).toContainText('held behind the plug');
  const held = await page.locator('#wgp-level').inputValue();
  await page.locator('#wgp-level').evaluate((el) => { el.value = 1; el.dispatchEvent(new Event('input')); });
  await expect(page.locator('#wgp-level')).toHaveValue('1');
  await page.locator('#wgp-lake-spill').click();
  await expect(page.locator('#wgp-level')).toHaveValue(held);
  await expect(page.locator('#wgp-lake-spill')).toHaveText('Reset');
  // double-clicking the slider does the same
  await page.locator('#wgp-level').evaluate((el) => { el.value = 1; el.dispatchEvent(new Event('input')); });
  await page.locator('#wgp-level').dblclick();
  await expect(page.locator('#wgp-level')).toHaveValue(held);
});

test('picks show only in Review', async ({ page }) => {
  await page.goto(url(R1, '&list=1'));
  await expect(page.locator('#wgp-outlets tr[data-rank="1"]')).toBeVisible();
  await page.locator('#wgp-outlets tr[data-rank="1"] button[data-act=pick]').click();
  const flag = page.locator('#wgp-prof text').filter({ hasText: /^your pick/ });
  const mark = page.locator('#wgp-rl .row[data-i] .pk').filter({ hasText: /[✓✎]/ });
  await expect(flag).toHaveCount(1);
  await expect(mark).toHaveCount(1);
  await page.locator('#wgp-view').selectOption('standard');
  await expect(flag).toHaveCount(0);
  await expect(mark).toHaveCount(0);
  await page.locator('#wgp-view').selectOption('review');     // the pick is still there
  await expect(flag).toHaveCount(1);
});

test('one menu: the Lake tour by default, Review in the same menu, and links keep the choice', async ({ page }) => {
  await page.goto(`/?td=${encodeURIComponent(R1)}&profiles=${encodeURIComponent(DATA)}`);      // no view: a first visit
  await expect(lakeInfo(page)).toContainText('Plug km');
  await expect(page.locator('#wgp-view')).toHaveValue('lakes');
  await expect(page.locator('#wgp-review')).toBeHidden();
  await expect(page.locator('#wgp-mode')).toHaveCount(0);                                     // no separate toggle
  await page.locator('#wgp-view').selectOption('review');
  await expect(page.locator('#wgp-review')).toBeVisible();
  await page.locator('#wgp-share').click();
  await expect.poll(() => page.evaluate(() => window.__copied.length)).toBe(1);
  expect(new URL(await page.evaluate(() => window.__copied[0])).searchParams.get('view')).toBe('review');
  // an older link (mode=explore) still opens an explore view
  await page.goto(url(R1, '&mode=explore'));
  await expect(page.locator('#wgp-review')).toBeHidden();
});

test('Sea level: no pour points or lakes, a sea level to raise, and links keep it', async ({ page }) => {
  await page.goto(url(R1, '&view=sea'));
  await expect(page.locator('#wgp-sea')).toBeVisible();
  for (const hidden of ['#wgp-outlets', '#wgp-plug', '#wgp-level', '#wgp-lake-info', '#wgp-tour-v', '#wgp-closeup'])
    await expect(page.locator(hidden)).toBeHidden();
  await expect(page.locator('#wgp-prof text').filter({ hasText: 'Published pour point' })).toHaveCount(0);
  await expect(page.locator('#wgp-prof text').filter({ hasText: /^sea level 0 m asl/ })).toHaveCount(1);
  // the slider reaches above the highest ground around the river (500 m in the test world)
  expect(+(await page.locator('#wgp-sea').getAttribute('max'))).toBeGreaterThan(500);
  // + raises by 10 m, Shift + by 1 m, - lowers; never below today's sea level
  await page.locator('#wgp-sea-up').click();
  await expect(page.locator('#wgp-sea')).toHaveValue('10');
  await page.locator('#wgp-sea-up').click({ modifiers: ['Shift'] });
  await expect(page.locator('#wgp-sea')).toHaveValue('11');
  await page.locator('#wgp-sea-dn').click();
  await expect(page.locator('#wgp-sea')).toHaveValue('1');
  await page.locator('#wgp-sea-dn').click();
  await expect(page.locator('#wgp-sea')).toHaveValue('0');
  await page.locator('#wgp-sea').evaluate((el) => { el.value = 120; el.dispatchEvent(new Event('input')); });
  await expect(page.locator('#wgp-sea-v')).toContainText('+120 m');
  await expect(page.locator('#wgp-xs text').filter({ hasText: /^sea level 120 m/ })).toHaveCount(1);
  // clicking the chart doesn't plug the river
  const box = await page.locator('#wgp-prof').boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForTimeout(400);
  await expect(page.locator('#wgp-prof text').filter({ hasText: /^plug$/ })).toHaveCount(0);
  // the map layer is on, at that level
  expect(await page.evaluate(() => { const L = map.getLayers().getArray().find((l) => l instanceof ol.layer.WebGLTile); return !!L && L.getVisible(); })).toBe(true);
  await page.locator('#wgp-share').click();
  await expect.poll(() => page.evaluate(() => window.__copied.length)).toBe(1);
  const q = new URL(await page.evaluate(() => window.__copied[0])).searchParams;
  expect([q.get('view'), q.get('sea'), q.get('km')]).toEqual(['sea', '120', null]);
});
