// Phones and tablets: the compact tray (⋯ menu, the cross-section off / on a tab / below),
// the full-screen river list, and the touch gestures on the profile (a finger reads it,
// two pinch it, a double-tap shows the whole river). Tablets keep the desktop layout.
// Data: the synthetic fixture (make_fixture.py), as in tray.spec.js.
const { test, expect } = require('@playwright/test');

const DATA = '/tests/e2e/.fixture/out/';
const R1 = '1 - 1';
const url = (river, extra = '') => `/?${river ? 'river=' + encodeURIComponent(river) + '&' : ''}rivers=${encodeURIComponent(DATA)}${extra}`;
const PHONE = { viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 };

test.beforeEach(async ({ page }) => {
  const goto = page.goto.bind(page);
  page.goto = (u, o) => goto(u, { waitUntil: 'domcontentloaded', ...o });
  await page.route(/pub-cd860c4a373e4093b459558baa5eb15f\.r2\.dev|server\.arcgisonline\.com|elevation-tiles-prod/, (r) => r.abort());
});

// A finger on the profile: pointer events of type touch (what a phone's browser sends).
const touch = (page, type, pts) => page.evaluate(([type, pts]) => {
  const svg = document.getElementById('wgp-prof'), r = svg.getBoundingClientRect();
  pts.forEach(([id, fx]) => svg.dispatchEvent(new PointerEvent(type, {
    pointerId: id, pointerType: 'touch', isPrimary: id === 1, bubbles: true, cancelable: true,
    clientX: r.left + fx * r.width, clientY: r.top + r.height * 0.6 })));
}, [type, pts]);
const box = (page, sel) => page.locator(sel).boundingBox();

test.describe('phone', () => {
  test.use(PHONE);

  test('the tray fits the screen: every control on it, the profile wide, the rest in the ⋯ menu', async ({ page }) => {
    await page.goto(url(R1));
    await expect(page.locator('#wgp-prof path').first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);   // no sideways scrolling
    for (const id of ['#wgp-prev', '#wgp-next', '#wgp-listbtn', '#wgp-more', '#wgp-close']) {
      const b = await box(page, id);
      expect(b.x).toBeGreaterThanOrEqual(0); expect(b.x + b.width).toBeLessThanOrEqual(390);
    }
    await expect(page.locator('#wgp-share')).toBeHidden();
    await expect(page.locator('#wgp-legend')).toBeHidden();
    const p = await box(page, '#wgp-prof');
    expect(p.width).toBeGreaterThan(360); expect(p.height).toBeGreaterThan(80);
    // the ⋯ menu: units and the key
    await page.locator('#wgp-more').click();
    await page.locator('#wgp-menu-units button[data-v=ft]').click();
    await expect(page.locator('#wgp-sea-v')).toContainText('ft');
    await page.locator('#wgp-menu-key button[data-v="1"]').click();
    await expect(page.locator('#wgp-legend')).toBeVisible();
    await page.locator('#wgp-close').click();
    await expect(page.locator('#wgp')).not.toHaveClass(/open/);
  });

  test('the title is one line, and the note one short line under it', async ({ page }) => {
    await page.goto(url(null));
    expect((await box(page, '#title-box')).height).toBeLessThan(45);
    await expect(page.locator('#abstract-box p')).toBeHidden();
    await expect(page.locator('#abstract-box a')).toBeVisible();
  });

  test('the cross-section: on a tab by default, off, or below the profile (the ⋯ menu, remembered)', async ({ page }) => {
    await page.goto(url(R1));
    await expect(page.locator('#wgp-tabs')).toBeVisible();
    await expect(page.locator('#wgp-xs')).toBeHidden();
    await page.locator('#wgp-tabs button[data-v=xs]').click();
    await expect(page.locator('#wgp-xs path').first()).toBeVisible();
    await expect(page.locator('#wgp-prof')).toBeHidden();
    await page.locator('#wgp-more').click();
    await page.locator('#wgp-menu-xs button[data-v=stack]').click();
    await expect(page.locator('#wgp-tabs button[data-v=xs]')).toBeHidden();   // Profile | Details only
    await expect(page.locator('#wgp-prof path').first()).toBeVisible();
    await expect(page.locator('#wgp-xs path').first()).toBeVisible();
    await page.reload();
    await expect(page.locator('#wgp-xs path').first()).toBeVisible();   // remembered
    await page.goto(url(R1, '&xs=none'));                               // or chosen by the link, for a visit
    await expect(page.locator('#wgp-prof path').first()).toBeVisible();
    await expect(page.locator('#wgp-xs')).toBeHidden();
    await expect(page.locator('#wgp-tabs button[data-v=xs]')).toBeHidden();
  });

  test('the Cross-section tab: the whole river in a strip above it, a finger dragged along it moves the cross-section', async ({ page }) => {
    await page.goto(url(R1));
    await expect(page.locator('#wgp-prof path').first()).toBeVisible();
    await page.locator('#wgp-tabs button[data-v=xs]').click();
    await expect(page.locator('#wgp-strip path').first()).toBeVisible();
    await expect(page.locator('#wgp-sea-row')).toBeHidden();                 // the profile's controls stay on its tab
    await expect(page.locator('#wgp-strip circle[fill="#d6452f"]')).toHaveCount(2);   // the pour points
    const km = async () => +(await page.locator('#wgp-xs-title').textContent()).match(/([\d.,]+) km from/)[1].replace(/,/g, '');
    const drag = (fx) => page.locator('#wgp-strip').evaluate((s, fx) => {
      const r = s.getBoundingClientRect(), o = (f) => ({ pointerId: 5, pointerType: 'touch', bubbles: true, cancelable: true, clientX: r.left + f * r.width, clientY: r.top + r.height / 2 });
      s.dispatchEvent(new PointerEvent('pointerdown', o(fx[0]))); s.dispatchEvent(new PointerEvent('pointermove', o(fx[1]))); s.dispatchEvent(new PointerEvent('pointerup', o(fx[1])));
    }, fx);
    await drag([0.5, 0.1]);
    const a = await km();
    expect(a).toBeLessThan(12);                                                 // near the source (70 km river)
    await drag([0.1, 0.9]);
    expect(await km()).toBeGreaterThan(58);
    await expect(page.locator('#wgp-strip .wgp-strip-at')).toBeVisible();      // the marker
  });

  test('a finger reads the profile, two fingers zoom it, a double-tap shows the whole river', async ({ page }) => {
    await page.goto(url(R1));
    await expect(page.locator('#wgp-prof path').first()).toBeVisible();
    await touch(page, 'pointerdown', [[1, 0.3]]);
    await touch(page, 'pointermove', [[1, 0.5]]);
    await touch(page, 'pointerup', [[1, 0.5]]);
    await expect(page.locator('#wgp-tip')).toBeVisible();               // stays after the finger lifts
    await expect(page.locator('#wgp-tip')).toContainText('km');
    await page.locator('#wgp-title').dispatchEvent('pointerdown', { pointerType: 'touch', bubbles: true });
    await expect(page.locator('#wgp-tip')).toBeHidden();                // a touch elsewhere puts it away
    // pinch: two fingers moving apart zoom in
    await expect(page.locator('#wgp-zall')).toBeDisabled();
    await touch(page, 'pointerdown', [[1, 0.45], [2, 0.55]]);
    await touch(page, 'pointermove', [[1, 0.3], [2, 0.7]]);
    await touch(page, 'pointerup', [[1, 0.3], [2, 0.7]]);
    await expect(page.locator('#wgp-zall')).toBeEnabled();
    // double-tap: the whole river
    for (let k = 0; k < 2; k++) { await touch(page, 'pointerdown', [[1, 0.5]]); await touch(page, 'pointerup', [[1, 0.5]]); }
    await expect(page.locator('#wgp-zall')).toBeDisabled();
  });

  test('the river list covers the screen; a tap on a river opens it and puts the list away', async ({ page }) => {
    await page.goto(url(null));
    await page.locator('#wgp-rl-open').click();
    const l = await box(page, '#wgp-rl');
    expect(l.width).toBeGreaterThan(385); expect(l.y).toBe(0);
    await expect(page.locator('#wgp-rl .foot')).toContainText('Tap a river');
    await page.locator('#wgp-rl-rows .row[data-i]').first().click();
    await expect(page.locator('#wgp-rl')).toBeHidden();
    await expect(page.locator('#wgp')).toHaveClass(/open/);
    await expect(page.locator('#wgp-prof path').first()).toBeVisible();
  });

  test('the tray\'s handle: a drag resizes it, a tap does nothing', async ({ page }) => {
    await page.goto(url(R1));
    await expect(page.locator('#wgp-prof path').first()).toBeVisible();
    const h = async () => (await box(page, '#wgp')).height;
    const h0 = await h();
        // a finger on the handle: touch events (what the handle listens to for a finger)
    const finger = (sel, dys) => page.locator(sel).evaluate((g, dys) => {
      const r = g.getBoundingClientRect(), x = r.left + 20, y0 = r.top + r.height / 2;
      const ev = (type, dy) => {
        const t = new Touch({ identifier: 7, target: g, clientX: x, clientY: y0 + dy });
        g.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [t], changedTouches: [t] }));
      };
      ev('touchstart', 0); dys.forEach((dy) => ev('touchmove', dy)); ev('touchend', dys.length ? dys[dys.length - 1] : 0);
    }, dys);
    const tap = () => finger('#wgp-resize', []);
    await tap(); await page.waitForTimeout(100);
    expect(await h()).toBe(h0);                                     // a tap does nothing (one is easily made by mistake)
    // a drag stays where you let it go
    await finger('#wgp-resize', [20, 40, 60]);
    await expect.poll(h).toBeLessThan(h0 - 50);
    await expect.poll(h).toBeGreaterThan(h0 - 70);
    // the title is a handle too, on a phone: drag it up
    const h1 = await h();
    await finger('#wgp-title', [-30, -60, -90]);
    await expect.poll(h).toBeGreaterThan(h1 + 80);
  });

  test('the profile takes about a sixth of the screen; nothing in the tray is selected by a long press', async ({ page }) => {
    await page.goto(url(R1));
    await expect(page.locator('#wgp-prof path').first()).toBeVisible();
    const p = await box(page, '#wgp-prof'), t = await box(page, '#wgp');
    expect(p.height).toBeGreaterThan(664 * 0.12); expect(p.height).toBeLessThan(664 * 0.22);
    expect(t.height).toBeLessThan(664 * 0.36);
    // a long press selects nothing (the handle and the chart are dragged, not selected)
    expect(await page.evaluate(() => getComputedStyle(document.getElementById('wgp-resize')).webkitUserSelect || getComputedStyle(document.getElementById('wgp-resize')).userSelect)).toBe('none');
  });
});

test('closing the tray leaves the river marked on the map, until another opens', async ({ page }) => {
  await page.goto(url(R1));
  await expect(page.locator('#wgp-prof path').first()).toBeVisible();
  const marked = () => page.evaluate(() => map.getLayers().getArray().filter((l) => l.getZIndex && l.getZIndex() === 0.5).map((l) => l.getSource().getFeatures().length)[0]);
  expect(await marked()).toBe(1);
  await page.locator('#wgp-close').click();
  await expect(page.locator('#wgp')).not.toHaveClass(/open/);
  expect(await marked()).toBe(1);
});

test.describe('phone: the map\'s layers', () => {
  test.use(PHONE);
  test('a touch screen reads only the area on screen, and shows the lines from closer in', async ({ page }) => {
    await page.goto(url(null));
    await expect.poll(() => page.evaluate(() => typeof overlayGroup !== 'undefined' && overlayGroup.getLayers().getLength())).toBeGreaterThan(5);
    const st = await page.evaluate(() => ({ viewLoad: VIEW_LOAD, near: NEAR_RES, reachMax: reachLayer.getMaxResolution(), ppMax: ppLayer.getMaxResolution() }));
    expect(st.viewLoad).toBe(true);
    expect(st.reachMax).toBeLessThan(1300);          // the lines: closer in than on a desktop (10,000 m a pixel)
    expect(st.ppMax).toBe(Infinity);                 // the pour points: at every zoom, as on a desktop
  });
});

test('a desktop loads the layers whole and shows the lines from zoom 4', async ({ page }) => {
  await page.goto(url(null));
  await expect.poll(() => page.evaluate(() => typeof reachLayer !== 'undefined')).toBe(true);
  expect(await page.evaluate(() => [VIEW_LOAD, Math.round(reachLayer.getMaxResolution())])).toEqual([false, 10000]);
});

test.describe('tablet', () => {
  test.use({ viewport: { width: 1024, height: 768 }, hasTouch: true, isMobile: true });

  test('keeps the desktop layout, with the touch gestures', async ({ page }) => {
    await page.goto(url(R1));
    await expect(page.locator('#wgp-prof path').first()).toBeVisible();
    await expect(page.locator('#wgp-share')).toBeVisible();
    await expect(page.locator('#wgp-more')).toBeHidden();
    await expect(page.locator('#wgp-xs path').first()).toBeVisible();   // the cross-section beside the profile
    await touch(page, 'pointerdown', [[1, 0.4]]);
    await touch(page, 'pointerup', [[1, 0.4]]);
    await expect(page.locator('#wgp-tip')).toContainText('km');
  });
});
