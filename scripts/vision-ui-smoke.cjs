'use strict';

// Exercises UI calibration against a deterministic frame. No Dota actions,
// saved application settings, or ChatGPT conversations are involved.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

async function run() {
  const root = path.resolve(__dirname, '..');
  const ui = path.join(root, 'ui');
  const browserPath = process.env.DRAFTDESK_BROWSER || [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
  ].find(candidate => fs.existsSync(candidate));
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080"><rect width="1920" height="1080" fill="#131916"/><text x="960" y="550" fill="#8c9a84" text-anchor="middle" font-family="sans-serif" font-size="32">Calibration UI test frame</text></svg>';
  const dataUrl = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
  const errors = [];
  const server = http.createServer((request, response) => {
    const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    const file = path.resolve(ui, `.${pathname === '/' ? '/index.html' : pathname}`);
    if (!file.startsWith(`${ui}${path.sep}`) || !fs.existsSync(file)) { response.writeHead(404); response.end(); return; }
    const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' }[path.extname(file)] || 'application/octet-stream';
    response.writeHead(200, { 'Content-Type': type });
    fs.createReadStream(file).pipe(response);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({ ...(browserPath ? { executablePath: browserPath } : {}), headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'no-preference' });
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(({ heroes, dataUrl }) => {
      const snapshot = { heroes, state: { heroPool: [2, 5], allies: [], enemies: [], banned: [], comfort: {}, role: 'any', side: 'radiant', notes: '', patch: '' }, recommendations: [], layouts: [], integration: { gsi: {}, vision: { enabled: false, status: 'off', message: 'Ready to read the draft.', calibrated: false, slots: [] } }, stats: {}, sources: {} };
      window.__testSnapshot = snapshot;
      window.draftDesk = {
        getSnapshot: async () => snapshot,
        listAdvice: async () => ({ entries: [], matches: [{ matchId: '12', startTime: 123, heroId: 2, won: true }] }),
        onSnapshot: callback => { window.__emitTestSnapshot = () => callback(snapshot); return () => {}; },
        getVisionFrame: async () => ({ dataUrl, width: 1920, height: 1080 }),
        saveVisionCalibration: async calibration => { window.__savedCalibration = calibration; snapshot.integration.vision.calibrated = true; return snapshot; },
        resetVisionCalibration: async () => { snapshot.integration.vision.calibrated = false; return snapshot; },
        setVisionEnabled: async enabled => { snapshot.integration.vision.enabled = enabled; snapshot.integration.vision.status = enabled ? 'tracking' : 'off'; return snapshot; },
        scanVisionOnce: async () => snapshot
      };
    }, { heroes: require('../data/heroes.json'), dataUrl });
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.locator('.draft-controls').waitFor();
    assert.equal(await page.locator('.pick-clock').count(), 0);
    const embers = page.locator('.brand .phoenix-embers');
    const ambient = await embers.evaluate(el => el.getAnimations({ subtree: true }).length);
    assert(ambient > 0);
    await page.locator('.brand').hover();
    assert(await embers.locator('i').count() > ambient, 'hover adds a short burst');
    await page.mouse.move(0, 0);
    const firstSpark = await embers.locator('i').first().elementHandle();
    await page.evaluate(() => {
      const draft = window.__testSnapshot;
      Object.assign(draft.state, { side: 'dire', allies: [2, 5], enemies: [8] });
      draft.mySlot = 0;
      draft.integration.vision.slots = [
        { team: 'dire', index: 3, confirmed: true, heroId: 2 },
        { team: 'dire', index: 2, confirmed: false, heroId: 5 },
        { team: 'radiant', index: 4, confirmed: true, heroId: 8 },
        { team: 'radiant', index: 0, confirmed: true, heroId: 9 }
      ];
      window.__emitTestSnapshot();
    });
    const lanes = page.locator('.draft-lane');
    assert(await firstSpark.evaluate(el => el.isConnected && el.getAnimations()[0]?.playState === 'running'),
      'draft changes preserve the existing embers');
    assert.equal(await lanes.locator('.new-pick').count(), 3);
    assert.equal(await lanes.first().locator('[data-action="my-slot"]').count(), 1);
    assert.equal(await page.locator('.prepick-strip').count(), 0);
    const glow = () => page.locator('.nav-button.active').evaluate(el => getComputedStyle(el, '::after').animationName);
    assert.notEqual(await glow(), 'none');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForFunction(() => !document.querySelector('.phoenix-embers').childElementCount);
    assert.equal(await glow(), 'none');
    assert.equal(await lanes.locator('.new-pick').first().evaluate(el => getComputedStyle(el, '::before').animationName), 'none');
    await page.evaluate(() => { window.__testSnapshot.live = { seconds: 10 }; window.__emitTestSnapshot(); });
    assert.equal(await lanes.locator('.new-pick').count(), 0, 'showing the clock does not replay pick highlights');
    assert.equal(await lanes.first().locator('.hero-slot').nth(3).getAttribute('data-player'), '8');
    assert.equal(await lanes.last().locator('.hero-slot').nth(4).getAttribute('data-player'), '4');
    assert.equal(await lanes.first().locator('.hero-slot').first().innerText(), 'YOU');
    assert.equal(await lanes.first().locator('.hero-slot-name').first().textContent(), 'Crystal Maiden');
    assert.equal(await lanes.locator('[data-player]').count(), 2, 'unconfirmed and removed picks cannot set a player colour');
    await page.evaluate(() => {
      const draft = window.__testSnapshot;
      Object.assign(draft.state, { side: 'radiant', allies: [], enemies: [] });
      draft.mySlot = null;
      draft.integration.vision.slots = [];
    });
    await page.evaluate(() => { window.__testSnapshot.live = { seconds: 7 }; window.__emitTestSnapshot(); });
    await page.locator('[data-action="advice-history"]').first().click();
    await page.locator('#review-match').waitFor();
    const stable = await page.evaluate(() => {
      const side = document.querySelector('#draft-side'), review = document.querySelector('#review-match');
      review.focus();
      window.__testSnapshot.live.seconds = 5;
      window.__emitTestSnapshot();
      return side.isConnected && document.activeElement === review;
    });
    assert(stable, 'a clock tick keeps the draft controls and open match selector in place');
    assert.equal(await page.locator('.pick-clock.urgent').innerText(), '0:05');
    await page.evaluate(() => { window.__testSnapshot.live.seconds = 65; window.__emitTestSnapshot(); });
    assert.equal(await page.locator('.pick-clock').innerText(), '1:05');
    assert.equal(await page.locator('.pick-clock.urgent').count(), 0);
    await page.getByRole('button', { name: 'Close dialog' }).click();
    await page.locator('[data-action="vision-calibrate"]').first().click();
    const canvas = page.locator('#vision-calibration-canvas');
    await canvas.waitFor();
    const anchors = [[0.1, 0.1], [0.3, 0.1], [0.6, 0.1], [0.8, 0.1]];
    for (const [x, y] of anchors) {
      const bounds = await canvas.boundingBox();
      await page.mouse.move(bounds.x + bounds.width * x, bounds.y + bounds.height * y);
      await page.mouse.down();
      await page.mouse.move(bounds.x + bounds.width * (x + 0.04), bounds.y + bounds.height * (y + 0.065), { steps: 4 });
      await page.evaluate(() => window.__emitTestSnapshot());
      await page.mouse.up();
    }
    assert.equal(await page.locator('.calibration-step.complete').count(), 4);
    assert.equal(await page.locator('[data-action="vision-save"]').isDisabled(), true, 'requires confirmation of top portrait strip');
    await page.locator('#vision-confirm-fixed').check();
    await page.locator('[data-action="vision-save"]').click();
    await page.waitForFunction(() => window.__savedCalibration?.slots.length === 10);
    const calibration = await page.evaluate(() => window.__savedCalibration);
    assert.equal(calibration.lockMode, 'visual-cues');
    assert(calibration.slots.every(slot => slot.confirmedOnly === false && slot.width > 0 && slot.height > 0 && slot.x >= 0 && slot.x + slot.width <= 1));
    assert(Math.abs(calibration.slots[2].x - 0.2) < 0.003, 'interpolates the middle portrait');
    assert(Math.abs(calibration.aspectRatio - 1920 / 1080) < 0.001);
    await page.locator('[data-action="vision-toggle"]').first().click();
    assert.equal(await page.locator('[data-action="vision-toggle"]').first().getAttribute('aria-checked'), 'true');
    const gear = page.locator('.topbar').getByRole('button', { name: 'Settings', exact: true });
    assert.equal(await gear.getAttribute('title'), 'Settings');
    await gear.press('Enter');
    assert.equal(await gear.getAttribute('aria-current'), 'page');
    assert.equal(await page.locator('.vision-mini-slot').count(), 10);
    await page.locator('[data-action="vision-reset"]').click();
    assert.equal(await page.locator('[data-action="vision-reset"]').isDisabled(), true);
    await gear.press('Space');
    assert.equal(await page.locator('.nav-button.active').getAttribute('data-view'), 'draft');
    assert.equal(await gear.getAttribute('aria-pressed'), 'false');
    await page.locator('.nav-button[data-view="pool"]').click();
    await page.locator('#pool-search').fill('Axe');
    await gear.click();
    await page.locator('[data-action="connection-tab"][data-group="game"]').click();
    await gear.click();
    assert.equal(await page.locator('.nav-button.active').getAttribute('data-view'), 'pool');
    assert.equal(await page.locator('#pool-search').inputValue(), 'Axe');
    await page.locator('.statusbar-item[data-view="connections"]').click();
    await gear.click();
    assert.equal(await page.locator('.nav-button.active').getAttribute('data-view'), 'pool');
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ calibrationAnchors: 4, normalizedSlots: 10, interpolation: 'passed', visualCues: true, snapshotDuringDrag: 'passed', confirmationRequired: true, errors }));
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
