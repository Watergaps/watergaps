// The elevation-profile tray, end to end in a real browser (fresh profile per test).
// Data: the synthetic fixture (make_fixture.py): River 1 has a lake behind a gorge,
// River 2 runs over a plain.
const { test, expect } = require('@playwright/test');

const DATA = '/tests/e2e/.fixture/out/';
const R1 = '1 - 1 - 1 - Poss TD', R2 = '2 - 1 - 1 - Poss TD';
const url = (td, extra = '') => `/?td=${encodeURIComponent(td)}&profiles=${encodeURIComponent(DATA)}${extra}`;

test.beforeEach(async ({ page }) => {
  // The tray needs none of the site's map layers (FlatGeobuf files of up to 85 MB on R2)
  // or the basemap tiles: skipping them keeps each test to about a second.
  await page.route(/pub-cd860c4a373e4093b459558baa5eb15f\.r2\.dev|server\.arcgisonline\.com/, (r) => r.abort());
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
  await page.locator('#wgp-mode button[data-v=explore]').click();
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
