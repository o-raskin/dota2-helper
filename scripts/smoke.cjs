const { _electron } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

async function run() {
  // This script may itself run as Electron-in-Node mode; the app under test must start as Electron.
  delete process.env.ELECTRON_RUN_AS_NODE;
  const root = path.resolve(__dirname, '..');
  const background = process.env.DRAFTDESK_SMOKE_BACKGROUND === '1';
  // A hidden Chromium window can suspend compositor frames. Only take screenshots in the visible run.
  const screenshot = (target, filename, fullPage = false) => {
    if (!background) return target.screenshot({ path: path.join(artifacts, filename), fullPage });
  };
  const artifacts = path.join(root, 'artifacts');
  await fs.mkdir(artifacts, { recursive: true });
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'draftdesk-smoke-'));
  seedMatchStore(profile);
  // Exercise layout discovery on clean Windows runners without Steam or a real account.
  const seededAccountId = '900001';
  const remote = path.join(profile, 'fixture-steam', seededAccountId, '570', 'remote');
  await fs.mkdir(path.join(remote, 'cfg'), { recursive: true });
  await fs.writeFile(path.join(remote, 'user_convars.vcfg'), '"hero_grid_selected_config" "0:Smoke pool"');
  const groups = [
    ['Carry', [8, 18, 42, 54, 72, 94]], ['Mid', [11, 13, 22, 39, 74]],
    ['Offlane', [2, 16, 28, 29, 49, 59, 81, 96, 98, 99, 108, 129, 135]],
    ['Support', [9, 26, 86, 100, 119]], ['Hard Support', [5, 20, 27, 30, 37]], ['BANS', [93, 12]]
  ];
  await fs.writeFile(path.join(remote, 'cfg', 'hero_grid_config.json'), JSON.stringify({ version: 3, configs: [
    { config_name: 'Smoke pool', categories: groups.map(([category_name, hero_ids]) => ({ category_name, hero_ids })) }
  ] }));
  await fs.writeFile(path.join(profile, 'settings.json'), JSON.stringify({ stats: { heroStats: [], player: { accountId: seededAccountId, rankTier: 51 },
    history: { accountId: seededAccountId, recent: [{ matchId: 555, heroId: 29, startTime: 1797000000, won: true }] } } }));
  const fakeCodex = path.join(root, 'tests', 'fixtures', 'fake-codex.cjs');
  const codexProfile = path.join(profile, 'codex');
  const calls = async () => {
    try {
      return (await fs.readFile(path.join(codexProfile, 'exec-log.jsonl'), 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  };
  const until = async (read, message, timeout = 10000) => {
    const end = Date.now() + timeout;
    do {
      const result = await read();
      if (result) return result;
      await new Promise(resolve => setTimeout(resolve, 50));
    } while (Date.now() < end);
    throw new Error(message);
  };
  let electron;
  const launch = async () => {
    electron = await _electron.launch({ executablePath: process.env.DRAFTDESK_EXECUTABLE || require('electron'), args: [
      root, '--smoke-test', '--fixture-grid', `--profile-dir=${profile}`, `--fake-codex=${fakeCodex}`,
      ...(background ? ['--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] : [])
    ], timeout: 30000 });
    const page = await electron.firstWindow();
    await page.waitForSelector('.draft-layout');
    return page;
  };
  const errors = [];
  try {
    const page = await launch();
    await page.evaluate(() => window.draftDesk.updateState({ autoAsk: false }));
    page.on('pageerror', error => errors.push(error.message));
    await electron.evaluate(() => {
      const realFetch = globalThis.fetch;
      globalThis.fetch = (url, options) => {
        if (String(url).endsWith('/matches/555')) return Promise.resolve(Response.json({ match_id: 555, radiant_win: true, start_time: 1797000000,
          players: [{ player_slot: 1, hero_id: 29, kills: 7, account_id: null, personaname: 'Hidden player' },
            { player_slot: 128, hero_id: 2, kills: 5, account_id: 12345 },
            ...[5,7,11,25].map((hero_id,i) => ({ player_slot: 129+i, hero_id }))] }));
        if (!/\/players\/(12345|12346)\/matches\?limit=(50|100)/.test(String(url))) return realFetch(url, options);
        const rows = Array.from({ length: 50 }, (_, i) => ({
          match_id: i + 1, start_time: i + 100, lobby_type: 7, game_mode: 22, duration: 1800,
          radiant_win: i % 2 === 0, player_slot: 0, hero_id: i < 30 ? 2 : 12,
        }));
        return Promise.resolve(Response.json(rows));
      };
    });
    const initial = await page.evaluate(() => window.draftDesk.getSnapshot());
    assert.equal(initial.heroes.length, 128);
    assert.equal(initial.stats.meta?.matches, SEEDED_MATCHES, 'reads the seeded patch sample');
    assert.equal(initial.stats.meta?.scope.kind, 'band', 'applies a cached rank at startup after detecting the Steam account');
    assert(initial.heroes.some(hero => hero.id === 150 && hero.localized_name === 'Bex'), 'knows Bex');
    assert(initial.state.heroPool.length > 0, 'imports a discovered local pool');
    assert(initial.layouts.some(item => item.selected), 'detects active Dota layout');
    const layout = initial.layouts.find(item => item.selected);
    const bannedGroup = layout.groups.find(group => /\bban(s|ned)?\b/i.test(group.name));
    const otherIds = new Set(layout.groups.filter(group => group !== bannedGroup).flatMap(group => group.heroIds));
    if (bannedGroup) assert(bannedGroup.heroIds.filter(id => !otherIds.has(id)).every(id => !initial.state.heroPool.includes(id)));
    // Before any pick the ban helper ranks your ban list and the heroes that cost your pool most.
    assert(initial.bans.length > 0, 'ban helper has rows');
    if (bannedGroup) assert(initial.bans.some(row => row.fromList), 'your BANS category feeds the ban helper');
    assert(initial.bans.every(row => row.fromList || !initial.state.heroPool.includes(row.heroId)));
    await page.locator('.ban-helper').waitFor();
    await screenshot(page, 'draft-empty.png', true);
    await page.locator('[data-action="ban-chat"]').click();
    await page.locator('#ban-messages').fill('Axe has been Banned.\nЗапрещён герой: Lion.\nPlayer: Pudge has been Banned.');
    await page.getByRole('button', { name: 'Add bans · 2' }).click();
    await page.waitForFunction(async () => (await window.draftDesk.getSnapshot()).state.banned.length === 2);
    assert.deepEqual((await page.evaluate(() => window.draftDesk.getSnapshot())).state.banned, [2, 26]);
    await page.evaluate(() => window.draftDesk.updateState({ banned: [] }));

    await page.getByRole('button', { name: 'Add profiles' }).click();
    const pasteRoster = text => page.locator('[data-opponent-profile="0"]').evaluate((input, text) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData('text/plain', text);
      input.focus();
      input.dispatchEvent(new ClipboardEvent('paste', { bubbles:true, cancelable:true, clipboardData }));
    }, text);
    await pasteRoster('1\n2\n3\n4\n5\n6');
    await page.locator('.opponent-notice.error').waitFor();
    assert.equal(await page.locator('[data-opponent-profile="0"]').inputValue(), '');
    await pasteRoster('https://www.dotabuff.com/players/12345\r\n[U:1:12346]');
    assert.equal(await page.locator('[data-opponent-profile="1"]').inputValue(), '[U:1:12346]');
    assert(!(await page.evaluate(() => window.draftDesk.getSnapshot())).opponents.some(Boolean));
    await pasteRoster('12345\n11111');
    await page.locator('.opponent-notice.error').waitFor();
    assert.equal(await page.locator('[data-opponent-profile="1"]').inputValue(), '[U:1:12346]');
    await page.getByRole('button', { name: 'Load histories' }).click();
    await page.getByText('Last 20', { exact: false }).first().waitFor();
    await page.getByText('Last 50', { exact: false }).first().waitFor();
    await page.locator('.opponent-windows').nth(1).waitFor();
    assert.match(await page.locator('.opponent-windows').first().innerText(), /Phantom Lancer.*20 picks/);
    await page.getByRole('button', { name: 'Close dialog' }).click();
    assert.match(await page.locator('.opponent-threats').innerText(), /Phantom Lancer/);
    await page.getByRole('button', { name: 'Reset picks' }).click();
    await page.getByRole('button', { name: 'Add profiles' }).waitFor();

    await page.locator('[data-action="add-hero"][data-lane="allies"]').first().click();
    await page.getByRole('searchbox', { name: 'Search heroes to add' }).fill('Crystal Maiden');
    await page.locator('[data-action="pick-hero"][data-id="5"]').click();
    await page.waitForFunction(async () => (await window.draftDesk.getSnapshot()).state.allies.includes(5));
    await page.locator('[data-action="add-hero"][data-lane="enemies"]').first().click();
    await page.getByRole('searchbox', { name: 'Search heroes to add' }).fill('DK');
    assert.equal(await page.locator('.picker-hero').getAttribute('data-id'), '49');
    await page.locator('#hero-search').fill('WR');
    assert.deepEqual(await page.locator('.picker-hero-name').allTextContents(), ['Windranger', 'Wraith King']);
    await page.locator('#hero-search').fill('зд'); // PL typed on a Russian keyboard
    assert.equal(await page.locator('.picker-hero').getAttribute('data-id'), '12');
    await page.locator('#hero-search').press('Enter');
    await page.waitForFunction(async () => (await window.draftDesk.getSnapshot()).state.enemies.includes(12));
    await page.locator('[data-action="add-hero"][data-lane="banned"]').click();
    await page.getByRole('searchbox', { name: 'Search heroes to add' }).fill('Axe');
    await page.locator('[data-action="pick-hero"][data-id="2"]').click();
    await page.locator('[data-action="set-role"][data-role="3"]').click();
    await page.selectOption('#draft-side', 'radiant');
    await page.locator('#draft-notes').fill('I prefer initiating and creating space.');
    await page.locator('#patch').fill('Unknown');
    await page.locator('#draft-notes').click();
    await page.waitForFunction(async () => (await window.draftDesk.getSnapshot()).state.patch === 'Unknown');
    const drafted = await page.evaluate(() => window.draftDesk.getSnapshot());
    assert.deepEqual(drafted.state.allies, [5]);
    assert.deepEqual(drafted.state.enemies, [12]);
    assert.deepEqual(drafted.state.banned, [2]);
    assert(drafted.recommendations.every(rec => drafted.state.heroPool.includes(rec.heroId) && ![5, 12, 2].includes(rec.heroId)));
    assert(drafted.recommendations.every(rec => drafted.state.rolePools['3'].includes(rec.heroId)));
    assert.equal(await page.locator('.ban-helper').count(), 0, 'the ban helper leaves once picks start');
    // The "Unknown" patch override hides the seeded 7.42a sample; clear it for the stats checks.
    const measured = await page.evaluate(() => window.draftDesk.updateState({ patch: '' }));
    assert(measured.recommendations.some(rec => rec.evidence.counters.length), 'open counters are measured');
    const lead = page.locator('.reco-card button').first();
    if (await lead.getAttribute('aria-expanded') === 'false') await lead.click();
    await page.locator('.reco-counters').first().waitFor();
    await page.locator('.reco-card button').nth(1).click();
    assert.equal(await page.locator('.reco-card button').nth(1).getAttribute('aria-expanded'), 'true');
    assert.equal(await page.locator('.reco-card .reco-detail').count(), 1);
    await page.locator('.reco-card button').first().click();
    await screenshot(page, 'draft-populated.png', true);
    // Marking your hero swaps the shortlist for a lane plan and logs the draft.
    await page.locator('[data-action="my-hero"][data-id="5"]').click();
    await page.locator('.plan-panel').waitFor();
    const planned = await page.evaluate(() => window.draftDesk.getSnapshot());
    assert.equal(planned.state.myHero, 5);
    assert.equal(planned.plan.heroId, 5);
    assert.deepEqual(planned.recommendations, []);
    assert.equal(planned.log.logged, 1);
    await screenshot(page, 'lane-plan.png', true);
    // Review in Codex saves the draft with its numbers. In test mode it never opens Codex or touches the clipboard.
    const exported = await page.evaluate(() => window.draftDesk.reviewDraft(null));
    assert.equal(exported.opened, false);
    assert.equal(path.dirname(exported.file), path.join(profile, 'reviews'));
    const review = JSON.parse(await fs.readFile(exported.file, 'utf8'));
    assert.equal(review.draft.myHero, 'Crystal Maiden');
    assert.deepEqual(review.draft.enemies, ['Phantom Lancer']);
    assert(Array.isArray(review.evidenceBeforeYourPick.candidateEvidence) && review.evidenceAfterYourPick.myEvidence, 'the review carries the evidence before and after your pick');
    assert(review.screenRecognition, 'the current draft includes what screen recognition saw');
    assert.match(exported.prompt, /^Review my Dota 2 draft in draft-[\d-]+-crystal-maiden\.json, exported by Draft Desk\./);
    await page.locator('.plan-actions [data-action="review-draft"]').waitFor();
    await page.locator('[data-action="toggle-log"]').click();
    assert.equal(await page.locator('.log-row').count(), 1);
    await screenshot(page, 'draft-log.png', true);
    await page.locator('[data-action="preview-prompt"]').first().click();
    await page.waitForSelector('.prompt-text');
    const planBrief = await page.locator('.prompt-text').innerText();
    assert.match(planBrief, /^I locked Crystal Maiden in a Dota 2 match/m);
    assert(planBrief.trim().endsWith('PLAN: <one line, at most 15 words>'), 'the plan brief ends with the PLAN line');
    await page.getByRole('button', { name: 'Close dialog' }).click();
    await page.locator('.plan-unmark').click();
    await page.waitForFunction(async () => { const s = await window.draftDesk.getSnapshot(); return s.state.myHero === null && s.log.logged === 0; });
    await page.locator('.reco-card').first().waitFor();
    // A full team without your hero asks which one is yours.
    await page.evaluate(() => window.draftDesk.updateState({ allies: [5, 1, 6, 7, 8] }));
    await page.locator('.pick-me-list').waitFor();
    await screenshot(page, 'team-complete.png', true);
    await page.locator('.pick-me[data-id="8"]').click();
    await page.waitForFunction(async () => (await window.draftDesk.getSnapshot()).plan?.heroId === 8);
    await page.evaluate(() => window.draftDesk.updateState({ allies: [5] }));
    await page.waitForFunction(async () => { const s = await window.draftDesk.getSnapshot(); return s.state.myHero === null && !s.plan; });
    await page.locator('[data-action="preview-prompt"]').first().click();
    await page.waitForSelector('.prompt-text');
    const brief = await page.locator('.prompt-text').innerText();
    assert(brief.includes('Phantom Lancer') && brief.includes('Crystal Maiden') && brief.includes('on Radiant'), 'the short brief names the draft and your side');
    assert(brief.length <= 3000 && brief.trim().endsWith('PICK: <hero> | BACKUPS: <hero>, <hero>'), 'the short brief ends with the line Draft Desk reads back');
    await screenshot(page, 'prompt.png', true);
    await page.locator('[data-action="brief-style"][data-style="full"]').click();
    await page.waitForFunction(() => document.querySelector('.prompt-text')?.innerText.includes('"candidateEvidence"'));
    const prompt = await page.locator('.prompt-text').innerText();
    assert(prompt.includes('My team side: radiant') && !/out of 100/i.test(prompt), 'the full evidence is one switch away');
    assert.equal((await page.evaluate(() => window.draftDesk.getSnapshot())).state.briefStyle, 'full');
    await page.locator('[data-action="brief-style"][data-style="short"]').click();
    await page.waitForFunction(() => { const text = document.querySelector('.prompt-text')?.innerText; return text && !text.includes('candidateEvidence'); });
    await page.getByRole('button', { name: 'Close dialog' }).click();

    // Exercise account controls and background answers through the same IPC as the installed app.
    const askable = await page.evaluate(() => window.draftDesk.getSnapshot());
    await page.locator('.pick-summary .chat-label', { hasText: 'Local shortlist' }).waitFor();
    const nameOf = id => askable.heroes.find(hero => hero.id === id).localized_name;
    const chosenId = askable.recommendations[0].heroId;
    const chosen = nameOf(chosenId);
    const answerText = `${chosen} handles Phantom Lancer best here.\n\nPICK: ${chosen} | BACKUPS: ${nameOf(askable.recommendations[1].heroId)}, Phantom Lancer`;
    await page.locator('[data-action="view"][data-view="connections"]').first().click();
    const automaticMini = page.getByRole('switch', { name: 'Show mini window during drafts' });
    assert.equal(await automaticMini.getAttribute('aria-checked'), 'true');
    await automaticMini.click();
    await page.locator('[data-action="toggle-auto-mini"][aria-checked="false"]').waitFor();
    const readEfforts = () => page.locator('.codex-settings select').evaluateAll(fields => fields.map(field => field.value));
    assert.deepEqual(await readEfforts(), ['medium', 'medium', 'high']);
    await page.getByRole('button', { name: 'Sign in with ChatGPT' }).click();
    await page.getByRole('button', { name: 'Cancel', exact: true }).waitFor();
    await fs.writeFile(path.join(codexProfile, 'login-approve'), 'fixture@example.test');
    await page.getByText('Signed in as fixture@example.test', { exact: false }).waitFor();
    await page.getByRole('button', { name: 'Choose Codex model' }).click();
    await page.getByRole('button', { name: /GPT-6.2 Sol gpt-6.2-sol/ }).waitFor();
    await page.getByRole('searchbox', { name: 'Search models' }).fill('luna');
    assert.equal(await page.locator('.model-list .model-row').count(), 1);
    await page.getByRole('button', { name: /GPT-6 Luna/ }).click();
    await page.waitForFunction(async () => (await window.draftDesk.getSnapshot()).state.codexModel === 'gpt-6-luna');
    await page.getByRole('button', { name: 'Choose Codex model' }).click();
    await page.getByRole('button', { name: /Codex default/ }).click();
    await page.waitForFunction(async () => !(await window.draftDesk.getSnapshot()).state.codexModel);
    for (const [id, level] of [['codex-effort','medium'], ['codex-plan-effort','medium'], ['codex-review-effort','high']]) {
      await page.locator('#' + id).selectOption(level);
      await page.waitForFunction(async ([id, level]) => {
        const key = { 'codex-effort': 'codexEffort', 'codex-plan-effort': 'codexPlanEffort', 'codex-review-effort': 'codexReviewEffort' }[id];
        return (await window.draftDesk.getSnapshot()).state[key] === level;
      }, [id, level]);
    }
    assert.deepEqual(await readEfforts(), ['medium', 'medium', 'high']);
    await screenshot(page.locator('.codex-card'), 'reasoning-settings.png');
    await page.locator('[data-action="view"][data-view="draft"]').first().click();
    await fs.writeFile(path.join(codexProfile, 'exec-reply.txt'), answerText);
    const asked = await page.evaluate(() => window.draftDesk.askChatGPT());
    assert(asked.asked, 'the brief starts a background CLI request');
    let answered = null;
    for (const end = Date.now() + 30000; !answered; await new Promise(resolve => setTimeout(resolve, 250))) {
      const now = await page.evaluate(() => window.draftDesk.getSnapshot());
      if (now.chat?.reply?.done) answered = now;
      else if (Date.now() > end) throw new Error(`ChatGPT answer not read: ${JSON.stringify({ chat: now.chat, status: now.integration.chatGPT })}`);
    }
    assert.equal(answered.chat.kind, 'pick');
    assert.equal(answered.chat.reply.pick.heroId, chosenId);
    assert.deepEqual(answered.chat.reply.problems.map(row => [row.heroId, row.problem]), [[12, 'taken']], 'a backup the enemy already has is flagged');
    assert.equal(answered.integration.chatGPT.status, 'answered');
    const sentBrief = (await calls())[0].prompt;
    assert((await calls())[0].args.includes('model_reasoning_effort="medium"'));
    assert(sentBrief.trim().endsWith('PICK: <hero> | BACKUPS: <hero>, <hero>'), 'ChatGPT got the short brief');
    assert(!electron.windows().some(win => win.url().includes('chatgpt.com')), 'the background request creates no ChatGPT window');
    await page.locator('.chat-answer .chat-problem').first().waitFor();
    assert((await page.locator('.chat-answer').textContent()).includes(chosen));
    assert.equal(await page.locator('.reco-card .chat-tag').first().innerText(), 'ChatGPT’s pick');
    await screenshot(page, 'chat-answer.png', true);
    // A changed draft marks the answer out of date; going back makes it current again.
    await page.evaluate(() => window.draftDesk.updateState({ banned: [2, 1] }));
    await page.locator('.chat-answer.stale').waitFor();
    assert.equal(await page.locator('.chat-tag').count(), 0);
    await page.evaluate(() => window.draftDesk.updateState({ banned: [2] }));
    await page.locator('.chat-tag').first().waitFor();

    // The mini window mirrors the draft and sets your position without taking focus.
    await page.evaluate(() => window.draftDesk.setMiniWindow(true));
    let mini = null;
    for (let tries = 0; !mini && tries < 50; tries++) {
      mini = electron.windows().find(win => win.url().endsWith('/mini.html'));
      if (!mini) await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert(mini, 'the mini window opens');
    mini.on('pageerror', error => errors.push(`mini: ${error.message}`));
    await mini.locator('.name').first().waitFor();
    assert.equal(await mini.locator('.label').first().textContent(), 'ChatGPT’s pick');
    assert.equal(await mini.locator('.name').first().textContent(), chosen);
    await mini.locator('.why-toggle').click();
    assert.equal(await mini.locator('.why-toggle').getAttribute('aria-expanded'), 'true');
    assert(await mini.locator('.why-stat').count());
    await mini.locator('.why-toggle').click();
    await page.locator('.language').click();
    await mini.locator('.pick-green', { hasText: 'Пикнуть' }).waitFor();
    assert.equal(await mini.locator('.name').first().textContent(), chosen);
    assert.equal(await page.locator('.chat-pick-name').textContent(), chosen);
    await page.locator('.language').click();
    await mini.locator('.pick-green', { hasText: 'Pick ' }).waitFor();
    await mini.locator('.alternative').first().click();
    await mini.locator('.status', { hasText: 'Copied ' }).waitFor();
    await page.locator('.copy-hero').click();
    await page.locator('.toast', { hasText: 'Copied ' + chosen }).waitFor();
    const backup = page.locator('.chat-backups .backup').first();
    const backupName = await backup.locator('b').textContent();
    await backup.locator('[data-action="copy-hero"]').click();
    await page.locator('.toast', { hasText: 'Copied ' + backupName }).waitFor();
    await backup.locator('.inspect').click();
    assert.equal(await page.locator('.chat-pick-name').textContent(), backupName);
    await page.locator('.pick-green').click();
    await mini.locator('[data-action="unpin"]').waitFor();
    assert.equal(await mini.locator('.name').first().textContent(), backupName);
    assert.equal(await page.evaluate(async () => Boolean((await window.draftDesk.getSnapshot()).state.myHero)), false);
    await mini.locator('[data-action="unpin"]').click();
    await page.locator('.pick-green').waitFor();
    await mini.locator('[data-action="mode"]').click();
    await page.waitForFunction(async () => (await window.draftDesk.getSnapshot()).state.matchType === 'unranked');
    await page.evaluate(() => window.draftDesk.updateState({ matchType: 'ranked' }));
    const miniWindows = await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter(win => win.getTitle() === 'Draft Desk mini')
      .map(win => ({ top: win.isAlwaysOnTop(), focusable: win.isFocusable(), visible: win.isVisible() })));
    assert.deepEqual(miniWindows, [{ top: true, focusable: false, visible: !background }]);
    await mini.locator('.pinned').waitFor();
    const focusBefore = await electron.evaluate(({ BrowserWindow }) => {
      const mini = BrowserWindow.getAllWindows().find(w => w.getTitle() === 'Draft Desk mini');
      mini.setAlwaysOnTop(false);
      return BrowserWindow.getFocusedWindow()?.id;
    });
    await until(() => electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()
      .find(w => w.getTitle() === 'Draft Desk mini').isAlwaysOnTop()), 'mini did not recover its topmost state');
    assert.equal(await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow()?.id), focusBefore);
    await screenshot(mini, 'mini.png');
    await mini.locator('.positions [data-role="2"]').click();
    await page.waitForFunction(async () => (await window.draftDesk.getSnapshot()).state.role === '2');
    await mini.getByText('Local shortlist', { exact: true }).waitFor();
    const pos2 = await page.evaluate(() => window.draftDesk.getSnapshot());
    assert((await mini.locator('.name').first().textContent()).startsWith(nameOf(pos2.recommendations[0].heroId)));
    await mini.locator('.positions [data-role="3"]').click();
    await page.waitForFunction(async () => (await window.draftDesk.getSnapshot()).state.role === '3');
    await page.locator('[data-action="toggle-mini"][aria-pressed="true"]').click();
    await page.waitForFunction(async () => !(await window.draftDesk.getSnapshot()).state.miniWindow);
    assert.equal(await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(win => win.getTitle() === 'Draft Desk mini' && win.isVisible())), false);
    // A running request cannot replace the current shortlist after a draft edit.
    await fs.writeFile(path.join(codexProfile, 'exec-delay-ms'), '2500');
    await page.evaluate(() => window.draftDesk.askChatGPT());
    await until(async () => (await calls()).length === 2, 'the second request did not start');
    const dropped = await page.evaluate(() => window.draftDesk.updateState({ banned: [2, 1] }));
    assert.equal(dropped.chat.cancelled, true);
    assert.equal(dropped.integration.chatGPT.status, 'stale');
    assert.equal(dropped.chat.reply.pick.heroId, chosenId, 'cancelling the update keeps the old answer');
    await page.locator('.chat-answer [data-action="open-chatgpt"]').waitFor();
    await fs.rm(path.join(codexProfile, 'exec-delay-ms'));
    // Debounce new picks, but leave a disabled toggle in control even if a request is pending.
    await page.evaluate(async () => {
      await window.draftDesk.updateState({ autoAsk: true });
      await window.draftDesk.updateState({ enemies: [12, 35] });
      await window.draftDesk.updateState({ autoAsk: false });
    });
    await new Promise(resolve => setTimeout(resolve, 1650));
    assert.equal((await calls()).length, 2);
    assert.equal((await page.evaluate(() => window.draftDesk.getSnapshot())).chat.reply.pick.heroId, chosenId);
    const replacementId = askable.recommendations[1].heroId;
    const replacement = nameOf(replacementId);
    await fs.writeFile(path.join(codexProfile, 'exec-delay-ms'), '1500');
    await fs.writeFile(path.join(codexProfile, 'exec-reply.txt'), `PICK: ${replacement} | BACKUPS: ${chosen}, Phantom Lancer`);
    await page.evaluate(async () => {
      await window.draftDesk.updateState({ autoAsk: true });
      await window.draftDesk.updateState({ enemies: [12, 35, 44] });
      await window.draftDesk.updateState({ allies: [5, 22] });
    });
    await until(async () => (await calls()).length === 3, 'the confirmed picks did not trigger one background ask');
    assert.equal((await page.evaluate(() => window.draftDesk.getSnapshot())).chat.working, true);
    await page.locator('.pick-summary .chat-label', { hasText: 'Local shortlist' }).waitFor();
    await page.getByText('Updating with ChatGPT…').waitFor();
    await screenshot(page, 'local-pending.png');
    await page.locator('.pick-summary .chat-label', { hasText: 'ChatGPT’s pick' }).waitFor();
    const refreshed = await page.evaluate(() => window.draftDesk.getSnapshot());
    assert.equal(refreshed.chat.reply.pick.heroId, replacementId);
    assert.equal(refreshed.recommendations[0].heroId, replacementId);
    assert.equal(await page.locator('.reco-card').first().getAttribute('data-hero'), String(replacementId));
    assert.equal(refreshed.chat.stale, false);
    assert.match((await calls())[2].prompt, /Crystal Maiden.*Zeus/);
    // New picks while an automatic ask runs are combined into one refresh.
    await page.evaluate(() => window.draftDesk.updateState({ banned: [2,1,3] }));
    await until(async () => (await calls()).length === 4, 'a ban should trigger an update');
    await page.evaluate(async () => {
      await window.draftDesk.updateState({ enemies: [12,35,44,15] });
      await window.draftDesk.updateState({ allies: [5,22,11] });
    });
    const pending = await page.evaluate(() => window.draftDesk.getSnapshot());
    assert(pending.chat.working && pending.chat.stale && !pending.chat.cancelled);
    await until(async () => (await calls()).length === 5, 'the latest state should be sent next');
    await until(async () => {
      const now = await page.evaluate(() => window.draftDesk.getSnapshot());
      return now.chat?.working === false && !now.chat.stale && now.chat.reply?.done;
    }, 'the queued ask did not finish for the current draft');
    const recent = (await page.evaluate(() => window.draftDesk.listAdvice())).entries.slice(0,2);
    assert.deepEqual(recent.map(row => row.status), ['answered','answered']);
    assert.deepEqual(recent[0].enemies, [12,35,44,15]);
    assert.deepEqual(recent[0].allies, [5,22,11]);
    assert.equal((await calls()).length, 5);
    await fs.rm(path.join(codexProfile, 'exec-delay-ms'));
    await fs.writeFile(path.join(codexProfile, 'exec-reply.txt'), 'An answer with no structured pick.');
    await page.evaluate(() => window.draftDesk.askChatGPT());
    await page.getByText('The update had no usable PICK line.').waitFor();
    assert.equal(await page.locator('.chat-answer .chat-pick-name').textContent(), replacement);
    await page.evaluate(() => window.draftDesk.updateState({ autoAsk: false, allies: [5], enemies: [12] }));
    await fs.writeFile(path.join(codexProfile, 'exec-reply.txt'), 'PLAN: Stay near your carry.');
    await page.evaluate(() => window.draftDesk.setMyHero(5));
    await page.evaluate(() => window.draftDesk.askChatGPT());
    await page.locator('.chat-plan').waitFor();
    assert((await calls()).at(-1).args.includes('model_reasoning_effort="medium"'));
    await fs.writeFile(path.join(codexProfile, 'exec-reply.txt'), 'Подробный разбор игры на Tidehunter.');
    await page.getByRole('button', { name: 'Advice history', exact: true }).click();
    await page.locator('#review-match').waitFor();
    await page.getByRole('button', { name: 'View opponents' }).click();
    await page.locator('.match-review .profile-card').first().waitFor();
    assert.equal(await page.locator('.match-review .profile-card').count(), 5);
    assert.match(await page.locator('.match-review .on-pick').innerText(), /On Axe · 30 of 50/);
    await screenshot(page.getByRole('dialog'), 'review-dialog.png');
    await page.getByRole('button', { name: 'Analyze match' }).click();
    await page.getByText('Подробный разбор игры на Tidehunter.', { exact: true }).waitFor();
    assert.match(await page.locator('.advice-details').innerText(), /Axe/);
    const reviewCall = (await calls()).at(-1);
    assert(reviewCall.args.includes('model_reasoning_effort="high"'));
    assert.match(reviewCall.prompt, /"kills":7/);
    assert.doesNotMatch(reviewCall.prompt, /12345|Hidden player/);
    assert.match(reviewCall.prompt, /"opponentHistory"/);
    assert.equal((await page.evaluate(() => window.draftDesk.getSnapshot())).chat.reply.plan, 'Stay near your carry.');
    await page.getByRole('button', { name: 'Close dialog' }).click();
    await page.evaluate(() => window.draftDesk.setMyHero(null));
    await page.evaluate(() => window.draftDesk.updateState({ banned: [2] }));
    await fs.writeFile(path.join(codexProfile, 'exec-reply.txt'), answerText);
    for (const mode of ['unranked', 'turbo', 'bots']) {
      await page.locator('#draft-mode').selectOption(mode);
      await page.waitForFunction(async value => (await window.draftDesk.getSnapshot()).state.matchType === value, mode);
      await page.evaluate(() => window.draftDesk.askChatGPT());
      await until(async () => {
        const [entry] = (await page.evaluate(() => window.draftDesk.listAdvice())).entries;
        return entry?.mode === mode && entry.status === 'answered';
      }, `the advice log did not record an answer in ${mode}`);
    }
    await page.getByRole('button', { name: 'Advice history', exact: true }).click();
    await page.getByRole('button', { name: /Vs bots · Pick/ }).click();
    const advice = page.getByRole('dialog', { name: 'Advice history' });
    await advice.getByText('Allies', { exact: true }).waitFor();
    assert.match(await advice.locator('pre').nth(0).innerText(), /PICK:/);
    assert.match(await advice.locator('pre').nth(1).innerText(), /skip hypothetical enemy picks/);
    await advice.getByRole('button', { name: 'Close dialog' }).click();
    await page.locator('[data-action="view"][data-view="pool"]').first().click();
    await page.locator('#pool-search').fill('Axe');
    assert.equal(await page.locator('.pool-card').count(), 1);
    const before = (await page.evaluate(() => window.draftDesk.getSnapshot())).state.heroPool.includes(2);
    await page.locator('[data-action="toggle-pool"][data-id="2"]').click();
    await page.waitForFunction(async old => (await window.draftDesk.getSnapshot()).state.heroPool.includes(2) !== old, before);
    await page.locator('#pool-search').fill('');
    // Per-hero positions: put the first pool hero without position 3 into position 3.
    const toggle = page.locator('.position-toggle[data-position="3"][aria-pressed="false"]').first();
    const toggledId = Number(await toggle.getAttribute('data-id'));
    await toggle.click();
    await page.waitForFunction(async id => (await window.draftDesk.getSnapshot()).state.rolePools['3']?.includes(id), toggledId);
    assert.ok((await page.evaluate(() => window.draftDesk.getSnapshot())).state.heroRoles[toggledId].includes('3'));
    await screenshot(page, 'hero-pool.png', true);
    // The import dialog asks what each category means; BANS categories default to the ban list.
    await page.getByRole('button', { name: 'Import hero layout' }).click();
    await page.waitForSelector('[data-import-category]');
    assert.equal(await page.locator('[data-import-category]').count(), layout.groups.length);
    if (bannedGroup) assert.equal(await page.locator(`[data-import-category="${layout.groups.indexOf(bannedGroup)}"]`).inputValue(), 'bans');
    await screenshot(page, 'import-categories.png', true);
    await page.getByRole('button', { name: 'Close dialog' }).click();
    await page.locator('[data-action="view"][data-view="connections"]').first().click();
    await page.getByRole('button', { name: 'Switch account' }).click();
    await page.getByRole('button', { name: 'Cancel', exact: true }).waitFor();
    assert.equal((await page.evaluate(() => window.draftDesk.getSnapshot())).codex.signedIn, false);
    await fs.writeFile(path.join(codexProfile, 'login-approve'), 'alternate@example.test');
    await page.getByText('Signed in as alternate@example.test', { exact: false }).waitFor();
    await screenshot(page, 'connections.png', true);
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await page.getByText('Not signed in', { exact: true }).waitFor();
    const captureResult = await page.evaluate(async () => { try { return await window.draftDesk.captureDota(); } catch (error) { return { error: error.message }; } });
    const captureError = captureResult.error;
    if (background) assert.match(captureError, /capture disabled in background tests/);
    if (captureResult.dataUrl) await fs.writeFile(path.join(artifacts, 'dota-capture.png'), Buffer.from(captureResult.dataUrl.split(',')[1], 'base64'));
    console.log(JSON.stringify({ importedLayout: layout.name, poolCount: initial.state.heroPool.length, rolePools: Object.fromEntries(Object.entries(initial.state.rolePools).map(([role, ids]) => [role, ids.length])), shortlist: drafted.recommendations.map(rec => rec.heroId), captureResult: captureError || 'Dota image available' }));
    await page.locator('[data-action="view"][data-view="draft"]').first().click();
    await electron.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/index.html'));
      win.unmaximize();
      win.setSize(1060, 720);
    });
    // Chromium can expose the new bounds one frame before the media-query callback.
    await page.waitForFunction(() => window.innerWidth <= 1060 && window.innerHeight <= 720 &&
      document.querySelector('.reco-card button')?.getAttribute('aria-expanded') === 'false', null, { timeout: 4000 });
    await page.evaluate(() => window.scrollTo(0, 0));
    const visible = await page.evaluate(() => ['.draft-controls', '.draft-lane', '.pick-summary .feature', '.pick-green', '.chat-backups .backup:nth-child(2)']
      .map(selector => [...document.querySelectorAll(selector)].at(-1).getBoundingClientRect().bottom <= innerHeight));
    assert(visible.every(Boolean), 'position, all picks and three recommendations fit without scrolling');
    assert.equal(await page.locator('.reco-card.expanded').count(), 0, 'compact view starts with the rankings in view');
    await lead.click();
    await page.locator('.reco-detail').waitFor();
    await lead.click();
    await page.evaluate(() => window.scrollTo(0, 0));
    await screenshot(page, 'draft-viewport.png');
    await screenshot(page, 'draft-compact.png', true);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    assert.equal(overflow, false, 'no horizontal overflow at minimum window size');
    await page.locator('.language').click();
    await page.locator('.pick-green', { hasText: 'Пикнуть' }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.lang), 'ru');

    assert.deepEqual(errors, []);
    await electron.close(); electron = null;
    const restarted = await launch();
    const persisted = await restarted.evaluate(() => window.draftDesk.getSnapshot());
    assert.equal(persisted.state.uiLocale, 'ru');
    assert.deepEqual(persisted.state.enemies, [12]);
    assert.equal(persisted.state.side, 'radiant');
    assert.equal(persisted.state.briefStyle, 'short');
    assert.equal(persisted.state.miniWindow, false);
    assert.equal(persisted.state.autoMini, false);
    await restarted.waitForFunction(async () => (await window.draftDesk.getSnapshot()).codex.checked);
    assert.equal((await restarted.evaluate(() => window.draftDesk.getSnapshot())).codex.signedIn, false);
    const adviceAfterRestart = await restarted.evaluate(() => window.draftDesk.listAdvice());
    assert(adviceAfterRestart.entries.some(row => row.kind === 'review' && row.effort === 'high' && row.status === 'answered'));
    assert.deepEqual([persisted.state.codexEffort, persisted.state.codexPlanEffort, persisted.state.codexReviewEffort], ['medium', 'medium', 'high']);
    assert.deepEqual(new Set(adviceAfterRestart.entries.map(row => row.mode)), new Set(['ranked', 'unranked', 'turbo', 'bots']));
    assert(adviceAfterRestart.entries.some(row => row.status === 'cancelled'));
    assert(adviceAfterRestart.entries.some(row => row.status === 'failed'));
    const savedAdvice = await restarted.evaluate(id => window.draftDesk.getAdvice(id), adviceAfterRestart.entries[0].id);
    assert.deepEqual([savedAdvice.allies, savedAdvice.enemies, savedAdvice.bans], [[5], [12], [2]]);
    assert.equal(savedAdvice.prompt, (await calls()).at(-1).prompt);
    assert.equal(savedAdvice.answer, answerText);
    assert(savedAdvice.elapsedMs >= 0);
    // No player profile, game client or network required for the timing HUD.
    await electron.evaluate(() => {
      globalThis.fetch = async url => Response.json({ rows: decodeURIComponent(url).includes('p.hero_id = 97') ?
        Array.from({ length: 10 }, (_, i) => ({ hero_id: 97, match_id: i + 1, start_time: 1795563544,
          duration: 1800, lane_role: 3, partners: 1, partner_lh: 10, times: [300,600,900],
          lh_t: [20,50,80], gold_t: [1500,4000,6450], xp_t: [1500,4400,7500],
          purchase_log: [{ key: 'blink', time: 820 }] })) : [] });
    });
    await restarted.evaluate(() => window.draftDesk.updateState({ role: '3', matchType: 'ranked', autoAsk: false }));
    await restarted.click('[data-view="timings"]');
    await restarted.selectOption('#timing-hero', '97');
    await restarted.locator('.tm-stats').waitFor();
    await restarted.click('[data-timing="minute"][data-value="10"]');
    assert.equal(await restarted.locator('.tm-stats button').first().locator('b').innerText(), '50');
    await restarted.selectOption('#tm-own', 'ogre_axe');
    await restarted.selectOption('#tm-own', 'mithril_hammer');
    await restarted.click('[data-timing="threat"][data-value="orchid"]');
    await restarted.locator('.tm-chain b', { hasText: 'Black King Bar' }).waitFor();
    assert.match(await restarted.locator('.tm-buy-line').innerText(), /1450/);
    await restarted.click('[data-timing="bought"]');
    await restarted.locator('.tm-chain b', { hasText: 'Blink Dagger' }).waitFor();
    assert.equal(await restarted.locator('[data-timing="remove"]').count(), 1);
    await restarted.click('[data-timing="side"][data-value="left"]');
    await restarted.click('[data-action="toggle-timing"]');
    await restarted.waitForFunction(async () => (await window.draftDesk.getSnapshot()).state.timingOverlay);
    await electron.evaluate(({ app }) => app.emit('fixture-gsi', {
      map: { game_state: 'DOTA_GAMERULES_STATE_GAME_IN_PROGRESS', clock_time: 752 },
      player: { team_name: 'dire', activity: 'playing', last_hits: 68, gpm: 383, xpm: 444 }, hero: { id: 97 }
    }));
    const hud = await until(() => electron.windows().find(win => win.url().endsWith('/timing.html')), 'No timing window');
    await hud.locator('.tc-item').waitFor();
    assert.match(await hud.locator('.tc-item').innerText(), /Blink Dagger[\s\S]*13:40/);
    assert.match(await hud.locator('.tc-grid').innerText(), /68[\s\S]*К 15:00[\s\S]*80/);
    assert.equal(await hud.evaluate(() => Boolean(window.draftDesk)), false);
    assert.equal(await hud.evaluate(() => document.documentElement.scrollWidth > innerWidth || document.documentElement.scrollHeight > innerHeight), false);
    assert.equal(await electron.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith('/timing.html')).isFocusable()), false);
    await electron.evaluate(({ app }) => app.emit('fixture-gsi', {
      map: { game_state: 'DOTA_GAMERULES_STATE_GAME_IN_PROGRESS', clock_time: 753 },
      player: { team_name: 'dire', activity: 'playing', last_hits: 68, gpm: 383, xpm: 444, gold: 1250 }, hero: { id: 97 },
      items: { slot0: { name: 'item_ogre_axe' }, stash0: { name: 'item_mithril_hammer' } }
    }));
    await hud.locator('.tc-buy').waitFor();
    await electron.evaluate(({ app }) => app.emit('fixture-timing-picker'));
    await hud.locator('[data-key="orchid"][aria-pressed="false"]').click();
    await hud.locator('[data-key="orchid"][aria-pressed="true"]').waitFor();
    await hud.locator('[data-key="close"]').click();
    await hud.locator('.tc-next').waitFor();
    assert.match(await hud.locator('.tc-next').innerText(), /Black King Bar[\s\S]*1450[\s\S]*200/);
    assert.equal(await hud.evaluate(() => document.documentElement.scrollWidth > innerWidth || document.documentElement.scrollHeight > innerHeight), false);
    await electron.evaluate(({ app }) => app.emit('fixture-gsi', { map: { game_state: 'DOTA_GAMERULES_STATE_POST_GAME' } }));
    assert.equal((await restarted.evaluate(() => window.draftDesk.getSnapshot())).timings.status, 'idle');
    assert.deepEqual((await restarted.evaluate(() => window.draftDesk.getSnapshot())).timings.enemies, []);
    assert.equal(await electron.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith('/timing.html')).isVisible()), false);
    console.log('Desktop smoke passed: hero and opponent selection, ranked patch sample, draft advice and history, Codex account and model picker, compact layout, and restart persistence.');
  } finally { if (electron) await electron.close(); }
}
/**
 * A deterministic synthetic sample on patch 7.42a so the stats panels render
 * without network access. Slark's team wins a little more often.
 */
const SEEDED_MATCHES = 20000;
function seedMatchStore(profile) {
  const { createMatchStore } = require('../electron/match-store.cjs');
  const heroIds = require('../data/heroes.json').map(hero => hero.id);
  const patch = { name: '7.42a', since: 1795563544 };
  const store = createMatchStore({ file: path.join(profile, 'match-store.bin') });
  store.reset(patch);
  let seed = 42;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const rows = [];
  for (let i = 0; i < SEEDED_MATCHES; i++) {
    const picked = new Set();
    while (picked.size < 10) picked.add(heroIds[Math.floor(random() * heroIds.length)]);
    const lineup = [...picked];
    const slark = lineup.indexOf(93);
    rows.push({ match_id: 8_000_000_000 + i, start_time: patch.since + 3600 + i * 30, avg_rank_tier: 51,
      radiant_win: random() < (slark < 0 ? 0.5 : slark < 5 ? 0.56 : 0.44), radiant_team: lineup.slice(0, 5), dire_team: lineup.slice(5) });
  }
  assert.equal(store.addRows(rows), SEEDED_MATCHES);
  store.save();
}

run().catch(error => { console.error(error); process.exitCode = 1; });
