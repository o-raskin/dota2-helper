const { _electron } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

async function run() {
  const root = path.resolve(__dirname, '..');
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'draftdesk-vision-'));
  const frame = path.join(profile, 'input.jpg');
  await fs.copyFile(path.join(root, 'artifacts/vision/strategy-confirmed.jpg'), frame);
  let electron;
  const launch = async () => {
    electron = await _electron.launch({ executablePath: process.env.DRAFTDESK_EXECUTABLE || require('electron'),
      args: [root, '--smoke-test', `--profile-dir=${profile}`, `--vision-test-frame=${frame}`, `--fake-codex=${path.join(root,'tests/fixtures/fake-codex.cjs')}`], timeout: 30000 });
    const page = await electron.firstWindow();
    await page.waitForSelector('.draft-layout');
    return page;
  };
  const errors = [];
  try {
    let page = await launch();
    page.on('pageerror', error => errors.push(error.message));
    await page.evaluate(() => window.draftDesk.updateState({ side: 'unknown', allies: [], enemies: [], banned: [] }));
    await page.evaluate(() => window.draftDesk.setVisionEnabled(true));
    for (let i=0;i<4;i++) await page.evaluate(()=>window.draftDesk.scanVisionOnce());
    const noSide = await page.evaluate(() => window.draftDesk.getSnapshot());
    assert.equal(noSide.integration.vision.slots.filter(slot => slot.confirmed).length, 10);
    await page.locator('[data-action="toggle-mini"][aria-pressed="true"]').waitFor({ timeout: 5000 });
    const findMini = () => electron.windows().find(w => w.url().endsWith('/mini.html'));
    for (let i = 0; i < 100 && !findMini(); i++) await page.waitForTimeout(50);
    const mini = findMini();
    assert(mini, 'recognition alone opens the mini window');
    await mini.locator('.pinned').waitFor();
    const pinned = await electron.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find(w => w.getTitle() === 'Draft Desk mini');
      return { top: win.isAlwaysOnTop(), focus: win.isFocusable(), visible: win.isVisible() };
    });
    assert.deepEqual(pinned, { top: true, focus: false, visible: true });
    await mini.locator('.close').click();
    await page.locator('[data-action="toggle-mini"][aria-pressed="false"]').waitFor();
    assert.deepEqual(noSide.state.allies, []);
    assert.deepEqual(noSide.state.enemies, []);
    const strip = page.getByRole('region', { name: 'Automatic draft recognition' });
    await strip.getByText('10 of 10 picks read', { exact: false }).waitFor();
    await strip.getByRole('button', { name: 'Radiant', exact: true }).click();
    for (let i=0;i<4;i++) await page.evaluate(()=>window.draftDesk.scanVisionOnce());
    const recognized = await page.evaluate(() => window.draftDesk.getSnapshot());
    assert.deepEqual(recognized.state.allies, [5,8,26,47,42]);
    assert.deepEqual(recognized.state.enemies, [37,6,49,30,35]);
    assert.equal(recognized.integration.miniOpen, false, 'manual dismissal survives new readings');
    await page.locator('[data-action="toggle-mini"]').click();
    await page.locator('[data-action="toggle-mini"][aria-pressed="true"]').waitFor();
    assert.equal(recognized.integration.vision.layoutProfile, 'Automatic Dota player strip');
    assert(recognized.integration.vision.slots.every(slot => slot.confirmed && slot.stableFrames >= 3));
    await page.screenshot({path:path.join(root,'artifacts/vision/recognized-app.png'),fullPage:true});
    await page.selectOption('#draft-side', 'dire');
    for (let i=0;i<4;i++) await page.evaluate(()=>window.draftDesk.scanVisionOnce());
    const swapped = await page.evaluate(() => window.draftDesk.getSnapshot());
    assert.deepEqual(swapped.state.allies, recognized.state.enemies);
    assert.deepEqual(swapped.state.enemies, recognized.state.allies);
    await page.selectOption('#draft-side', 'radiant');
    for (let i=0;i<4;i++) await page.evaluate(()=>window.draftDesk.scanVisionOnce());

    // Live corrections win during this match, but cannot become the next board.
    await page.evaluate(() => window.draftDesk.updateState({enemies:[37,6,49,30],banned:[35]}));
    await page.evaluate(() => window.draftDesk.scanVisionOnce());
    let current = await page.evaluate(() => window.draftDesk.getSnapshot());
    assert.deepEqual(current.state.banned,[35]);
    assert(!current.state.enemies.includes(35));
    const saved = JSON.parse(await fs.readFile(path.join(profile,'settings.json'),'utf8'));
    assert.deepEqual(saved.state.allies,[]);
    assert.deepEqual(saved.state.enemies,[]);
    assert.deepEqual(saved.state.banned,[]);
    assert(!JSON.stringify(saved.vision).includes('data:image/'));

    // A real menu frame must invalidate all transient picks without deleting corrections.
    await fs.copyFile(path.join(root,'artifacts/vision/fresh-menu.png'),frame);
    await page.evaluate(() => window.draftDesk.scanVisionOnce());
    current = await page.evaluate(() => window.draftDesk.getSnapshot());
    assert.deepEqual(current.state.allies, recognized.state.allies, 'one unreadable frame keeps locked picks');
    for (let i=0;i<3;i++) await page.evaluate(()=>window.draftDesk.scanVisionOnce());
    current = await page.evaluate(() => window.draftDesk.getSnapshot());
    assert.deepEqual(current.state.allies,[]);
    assert.deepEqual(current.state.enemies,[]);
    assert.deepEqual(current.state.banned,[35]);
    assert(!current.integration.vision.slots.some(slot=>slot.confirmed));
    await page.evaluate(() => window.draftDesk.setVisionEnabled(false));
    await page.locator('[data-action="toggle-mini"][aria-pressed="false"]').waitFor();
    await page.evaluate(() => window.draftDesk.updateState({ side:'dire', role:'any', matchType:'bots', autoAsk:false }));
    await electron.close(); electron=null;
    await fs.mkdir(path.join(profile, 'codex'), { recursive: true });
    await fs.writeFile(path.join(profile, 'codex', 'auth.json'), '{"tokens":{}}');
    await fs.writeFile(path.join(profile, 'codex', 'exec-reply.txt'), 'PLAN: Protect the lane.');
    page=await launch();
    current=await page.evaluate(()=>window.draftDesk.getSnapshot());
    assert.deepEqual(current.state.allies,[]);
    assert.deepEqual(current.state.enemies,[]);
    assert.deepEqual(current.state.banned,[]);
    // An anonymised HDR draft tests the effective context independently of saved defaults.
    async function showStrip(name) {
      const packed = await fs.readFile(path.join(root, 'tests', name));
      const strip = require('node:zlib').gunzipSync(packed);
      const png = await electron.evaluate(({ nativeImage }, bytes) => {
        const pixels = Buffer.alloc(1920 * 1080 * 4);
        Buffer.from(bytes, 'base64').copy(pixels);
        return nativeImage.createFromBitmap(pixels, { width: 1920, height: 1080 }).toPNG().toString('base64');
      }, strip.toString('base64'));
      await fs.writeFile(frame + '.new', Buffer.from(png, 'base64'));
      await fs.rename(frame + '.new', frame);
    }
    await showStrip('ranked-pick-strip.gz');
    await page.evaluate(() => window.draftDesk.setMySlot(1));
    await page.evaluate(() => window.draftDesk.updateState({ autoAsk: true }));
    await page.evaluate(() => window.draftDesk.setVisionEnabled(true));
    const start = Date.now();
    await page.locator('.chat-note.deadline').waitFor({ timeout: 14000 });
    await new Promise(resolve => setTimeout(resolve, 600));
    const early = await page.evaluate(() => window.draftDesk.getSnapshot());
    assert.equal(early.live.tooLate, true);
    assert.equal(early.codex.signedIn, true);
    assert.deepEqual(early.state.allies, [121,131]);
    assert.deepEqual(early.state.enemies, [150,46]);
    assert.equal(early.state.role, '3');
    assert.ok(early.recommendations.length);
    await page.locator('.pick-clock.urgent').waitFor();
    assert.equal(early.unrankedPool, true);
    assert.equal(await page.locator('.chat-pick-name').count(), 0, 'no top pick for an unscored pool');
    await page.screenshot({ path: path.join(root, 'artifacts/vision/short-round.png') });
    assert.equal((await page.evaluate(() => window.draftDesk.listAdvice())).entries.length, 0);
    console.log('Short round: 4 picks, only local advice.');
    await showStrip('ranked-draft-strip.gz');
    do {
      await new Promise(resolve => setTimeout(resolve, 100));
      current = await page.evaluate(() => window.draftDesk.getSnapshot());
      if (current.state.allies.length === 5 && current.state.enemies.length === 5 && current.live.autoRole && current.live.seconds === 15) break;
    } while (Date.now() - start < 14000);
    console.log('Ranked draft', { ms: Date.now() - start, live: current.live, picks: current.state.allies.length + current.state.enemies.length, scan: current.integration.vision.timings, status: current.integration.vision.message });
    assert.equal(current.live.seconds, 15);
    assert.equal(current.state.matchType, 'ranked');
    assert.equal(current.state.role, '3');
    assert.equal(current.state.myHero, 42);
    assert.equal(current.live.allyRoles[12], '1');
    assert.equal(current.plan.position, '3');
    assert.equal(current.integration.vision.slots.filter(s => s.confirmed).length, 10);
    await page.locator('.vision-strip-copy').getByText(/Ranked.*Pos 3/).waitFor();
    const waitUntil = Date.now() + 5000;
    let history;
    do {
      await new Promise(resolve => setTimeout(resolve, 100));
      history = (await page.evaluate(() => window.draftDesk.listAdvice())).entries;
    } while (Date.now() < waitUntil && history[0]?.status !== 'answered');
    assert.equal(history.length, 1);
    const entry = await page.evaluate(id => window.draftDesk.getAdvice(id), history[0].id);
    assert.equal(entry.status, 'answered');
    assert.equal(entry.kind, 'plan');
    assert.equal(entry.secondsLeft, 15);
    assert.ok(entry.beforeAskMs >= 300);
    assert.ok(Number.isFinite(entry.firstAnswerMs));
    assert.equal(entry.role, '3');
    assert.equal(entry.mode, 'ranked');
    assert.match(entry.prompt, /position 3 \(Offlane, draft screen\)/);
    assert.match(entry.prompt, /Phantom Lancer \(1\)/);
    await page.evaluate(() => window.draftDesk.updateState({ autoAsk:false }));
    const defaults = JSON.parse(await fs.readFile(path.join(profile,'settings.json'),'utf8')).state;
    assert.equal(defaults.matchType,'bots');
    assert.equal(defaults.role,'any');
    await page.evaluate(() => window.draftDesk.updateState({ role:'4' }));
    current = await page.evaluate(() => window.draftDesk.getSnapshot());
    assert.equal(current.state.role, '4');
    assert.equal(current.live.detectedRole, '3');
    await page.locator('.vision-state.conflict').waitFor();
    assert.deepEqual(errors,[]);
    console.log('Vision desktop passed: real 10/10 draft through worker/IPC/UI, unknown side and both perspectives, three-frame lock evidence, manual correction, menu reset, pixels excluded from persistence, restart.');
  } finally {if(electron) await electron.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
