const { _electron } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
async function run() {
  const desktop = await _electron.launch({ executablePath: path.resolve(__dirname, '../release/Draft Desk-win32-x64/Draft Desk.exe'), args: [], timeout: 30000 });
  try {
    const page = await desktop.firstWindow();
    await page.waitForSelector('.draft-layout');
    await page.waitForFunction(async () => (await window.draftDesk.getSnapshot()).integration.gsi.listening);
    const snapshot = await page.evaluate(() => window.draftDesk.getSnapshot());
    assert(snapshot.state.heroPool.length > 0);
    assert(snapshot.integration.hotkeyRegistered);
    assert.equal(typeof snapshot.integration.gsi.configured, 'boolean', 'reads the existing game feed configuration status');
    await page.waitForFunction(async () => {
      const { stats } = await window.draftDesk.getSnapshot();
      return !stats.loadingMeta && !stats.loadingHistory && (stats.patch || stats.metaError);
    }, undefined, { timeout: 40000 });
    const live = await page.evaluate(() => window.draftDesk.getSnapshot());
    assert(live.stats.history?.matches, live.stats.historyError || 'startup loads recent ranked history');
    assert(live.stats.meta?.matches, live.stats.metaError || 'startup loads the current patch sample');
    const stats = { patch: live.stats.patch.name, historyMatches: live.stats.history.matches, metaMatches: live.stats.meta.matches, rankScope: live.stats.meta.scope?.label,
      metaPicks: live.metaRecommendations.map(row => live.heroes.find(hero => hero.id === row.heroId)?.localized_name) };
    assert(stats.metaPicks.length);
    assert.equal(await page.locator('.meta-picks li').count(), stats.metaPicks.length);
    await page.screenshot({ path: path.resolve(__dirname, '../artifacts/ready.png'), fullPage: true });
    console.log(JSON.stringify({ version: await desktop.evaluate(({ app }) => app.getVersion()), packaged: await desktop.evaluate(({ app }) => app.isPackaged), importedHeroes: snapshot.state.heroPool.length, localFeed: snapshot.integration.gsi.listening, shortcut: snapshot.integration.hotkeyRegistered, startupStats: stats }));
  } finally { await desktop.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
