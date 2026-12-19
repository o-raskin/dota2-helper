'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');

// Exercise the real host callbacks with a virtual clock. The Electron lifecycle
// stays pending, so no windows, listeners, disk storage or CLI are started.
function host(t, fakeHistory) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1800000000000 });
  const filename = require.resolve('../electron/main.cjs');
  const load = createRequire(filename);
  const app = { setName() {}, setPath() {}, getPath: () => '.', on() {}, whenReady: () => new Promise(() => {}) };
  const ipc = new Map();
  const electron = { app, globalShortcut: { isRegistered: () => false }, ipcMain: { handle: (key, fn) => ipc.set(key, fn) } };
  const context = vm.createContext({
    require: name => name === 'electron' ? electron : name === './draft-stats.cjs' && fakeHistory
      ? { ...load(name), fetchOpponentHistory: fakeHistory } : load(name),
    __dirname: path.dirname(filename), process: { argv: ['node', '--smoke-test'], env: {} },
    Date, setTimeout, clearTimeout, console
  });
  const run = source => vm.runInContext(source, context, { filename });
  run(fs.readFileSync(filename, 'utf8'));
  const api = run(`(() => {
    save = () => {};
    const log = [], sent = [], claudeSent = [];
    adviceLog = {
      list: () => log.slice().reverse(), start: row => log.push(row),
      update: (id, patch) => Object.assign(log.find(row => row.id === id), patch)
    };
    codex = { refresh: async () => {}, cancel() {},
      status: () => ({ checked: true, signedIn: true, available: true, method: 'chatgpt', login: {} }),
      ask: options => { sent.push(options); return new Promise(() => {}); } };
    claude = { refresh: async () => {}, cancel() {},
      status: () => ({ checked: true, signedIn: true, available: true, method: 'claude', login: {} }),
      ask: options => { claudeSent.push(options); return new Promise(() => {}); } };
    state = cleanState({ ...DEFAULT_STATE, side: 'dire', role: '3', heroPool: [2,29,5,42,81,135,49,59,28] }, heroes);
    maybeAutoAsk();
    bindIpc();
    return { update, bans: acceptChatBans, feed: onGsiPayload, vision: visionStatus, board: applyVisionDraft, live, chat: chatView, log, sent, claudeSent, snapshot,
      get state() { return state; },
      answer(text = 'PICK: Tidehunter | BACKUPS: Slardar, Axe') { chatAsk.id = 'fixture'; chatReply({ id: 'fixture', done: true, text }); },
      opponents(rows) { foeRoster = rows; publish(); },
      stats(value) { Object.assign(stats, value); publish(); },
      sender() { mainWindow = { isDestroyed: () => false, webContents: { id: 1, mainFrame: {}, send() {} } }; return mainWindow.webContents; }
    };
  })()`);
  api.action = (name, value) => {
    const sender = api.sender();
    return ipc.get('desk:' + name)({ sender, senderFrame: sender.mainFrame }, value);
  };
  api.tick = (ms = 360) => t.mock.timers.tick(ms);
  api.cancel = () => {
    const sender = api.sender();
    return ipc.get('desk:chat-cancel')({ sender, senderFrame: sender.mainFrame });
  };
  return api;
}
const payload = (matchid, draft = {}, phase = 'HERO_SELECTION') => ({
  map: { matchid, game_state: 'DOTA_GAMERULES_STATE_' + phase }, player: { team_name: 'dire', team_slot: 1 }, draft
});
const frame = (seconds, sessionId = 1) => ({ enabled: true, sessionId, slots: [], status: 'tracking',
  hud: seconds === null ? {} : { clock: { seconds, at: Date.now() } } });
const opponent = { status: 'ready', last20: { matches: 20, heroes: [{ heroId: 6, games: 15 }] },
  last50: { matches: 50, heroes: [{ heroId: 6, games: 20 }] } };

test('opening and mid-pick bans update the prompt, candidates and advice history without leaking chat', async t => {
  const h = host(t);
  h.update({ autoMini: false });
  h.feed(payload(101, { team2: { ban0_class: 'axe' } }));
  const ids = await h.action('parse-bans', 'Player: Lina has been Banned.\nTidehunter has been Banned.');
  h.bans(ids, 100);
  h.bans(ids, 1000);
  h.update({ side: 'radiant' });
  assert.deepEqual(Array.from(h.state.banned), [2,29]);
  h.tick();
  assert.equal(h.sent.length, 0);
  h.feed(payload(101, { team2: { pick0_id: 12 } }));
  h.tick();
  assert.match(h.log[0].prompt, /Bans: Axe, Tidehunter\./);
  assert.doesNotMatch(h.log[0].prompt, /Player: Lina/);
  assert.deepEqual(Array.from(h.log[0].bans), [2,29]);
  assert(!h.snapshot().recommendations.some(row => [2,29].includes(row.heroId)));
  h.answer('PICK: Slardar | BACKUPS: Dragon Knight, Wraith King');
  h.bans([28], 2100);
  h.bans([28], 3100);
  h.tick();
  assert.match(h.log.at(-1).prompt, /Bans: Axe, Tidehunter, Slardar\./);
  assert(!h.snapshot().recommendations.some(row => row.heroId === 28));
  h.feed(payload(102));
  assert.equal(h.state.banned.length, 0);
});

test('pinning a suggestion never commits a pick and expires if the hero or draft changes', async t => {
  const h = host(t);
  h.update({ autoAsk: false, enemies: [12] });
  const draftKey = h.snapshot().draftKey;
  const pin = () => h.action('prepare-hero', { id: 29, draftKey });
  const pinned = await pin();
  assert.equal(pinned.prepared.heroId, 29);
  assert.equal(pinned.state.myHero, null);
  assert.equal(pinned.state.allies.length, 0);
  h.update({ enemies: [12,6], uiLocale: 'ru' });
  assert.equal(h.snapshot().prepared.heroId, 29);
  h.update({ banned: [29] });
  assert.equal(h.snapshot().prepared, null);
  assert.equal(h.snapshot().released.reason, 'banned');
  await assert.rejects(async () => pin(), /no longer available/);
  await h.action('clear-draft');
  assert.equal(h.snapshot().released, null);
  await assert.rejects(async () => pin(), /draft has ended/);
  assert.equal(h.sent.length, 0);
});

test('changing UI language preserves current advice and uses the new language on the next pick', t => {
  const h = host(t);
  h.update({ uiLocale: 'ru', enemies: [12] });
  h.tick();
  assert.match(h.log[0].prompt, /Reply in Russian/);
  h.answer();
  h.update({ uiLocale: 'en' });
  h.tick();
  assert.equal(h.sent.length, 1);
  assert.equal(h.snapshot().chat.stale, false);
  h.update({ enemies: [12, 6] });
  h.tick();
  assert.equal(h.sent.length, 2);
  assert.match(h.log[1].prompt, /Reply in English/);
});

test('only the active effort refreshes the live brief and the log records the effort actually sent', t => {
  const h = host(t);
  assert.deepEqual([h.state.codexEffort, h.state.codexPlanEffort, h.state.codexReviewEffort], ['medium','medium','high']);
  h.update({ enemies: [12] });
  h.tick();
  h.update({ codexPlanEffort: 'high', codexReviewEffort: 'low' });
  h.tick();
  assert.equal(h.sent.length, 1);
  h.answer();
  h.update({ allies: [29], myHero: 29 });
  h.tick();
  h.update({ codexEffort: 'low', codexReviewEffort: 'high' });
  h.tick();
  assert.equal(h.sent.length, 2);
  h.update({ codexPlanEffort: 'medium' });
  h.tick();
  assert.deepEqual(Array.from(h.sent, x => x.effort), ['medium','high','medium']);
  assert.deepEqual(Array.from(h.log, x => [x.kind, x.effort]), [['pick','medium'],['plan','high'],['plan','medium']]);
});

test('switching to Claude stops the ChatGPT ask; the next ask goes to Claude with Claude’s model and reasoning', t => {
  const h = host(t);
  h.update({ claudeModel: 'opus', claudeEffort: 'xhigh', claudePlanEffort: 'max' });
  h.update({ enemies: [12] });
  h.tick();
  assert.equal(h.sent.length, 1);
  assert.equal(h.log[0].provider, 'chatgpt');
  h.update({ aiProvider: 'claude' });
  assert.equal(h.log[0].status, 'cancelled');
  assert.equal(h.log[0].detail, 'Switched to Claude.');
  h.tick();
  assert.equal(h.sent.length, 1, 'ChatGPT gets nothing more');
  assert.deepEqual(Array.from(h.claudeSent, x => [x.model, x.effort]), [['opus', 'xhigh']]);
  assert.deepEqual([h.log[1].provider, h.log[1].model, h.log[1].effort], ['claude', 'opus', 'xhigh']);
  h.answer();
  assert.equal(h.chat().provider, 'claude');
  h.update({ allies: [29], myHero: 29 });
  h.tick();
  assert.deepEqual(Array.from(h.claudeSent, x => [x.model, x.effort]), [['opus', 'xhigh'], ['opus', 'max']], 'a game plan uses the plan reasoning');
  h.update({ codexEffort: 'low', codexPlanEffort: 'low' });
  h.tick();
  assert.equal(h.claudeSent.length, 2, 'ChatGPT settings do not refresh a Claude answer');
});

test('the local order appears immediately, then accepts only current picks and eligible backups', t => {
  const h = host(t);
  const initial = h.update({ enemies: [12], banned: [2] });
  const rows = () => h.snapshot().recommendations;
  assert.equal(rows().length, 5);
  assert.ok(rows().every(row => !row.advice));
  const outsider = initial.heroes.find(hero => h.state.heroPool.includes(hero.id) && hero.id !== 2 && !rows().some(row => row.heroId === hero.id));
  assert.ok(outsider);
  h.tick();
  const text = 'PICK: ' + outsider.localized_name + ' | BACKUPS: Axe, ' + outsider.localized_name + ', ' +
    initial.heroes.find(hero => hero.id === initial.recommendations[1].heroId).localized_name;
  h.sent[0].onEvent({ stage: 'answering', text, id: 'fixture' });
  assert.equal(rows()[0].heroId, outsider.id);
  h.answer(text);
  assert.equal(rows()[0].advice, 'pick');
  assert.equal(rows()[1].advice, 'backup');
  assert.equal(rows()[2].heroId, initial.recommendations[0].heroId);
  assert.equal(new Set(rows().map(row => row.heroId)).size, 5);
  h.update({ enemies: [12,35] });
  assert.ok(rows().every(row => !row.advice));
  h.tick();
  h.answer('PICK: Axe | BACKUPS: Tidehunter, Slardar');
  assert.ok(rows().every(row => !row.advice && row.heroId !== 2));
  h.update({ enemies: [12,35,44] });
  h.tick();
  h.update({ enemies: [12,35,44,15] });
  h.answer();
  assert.ok(rows().every(row => !row.advice));
});

test('late ID, missing fields and strategy preserve edits; next match gets only its own picks and ask', t => {
  const h = host(t);
  h.feed(payload('0'));
  h.update({ allies: [5], enemies: [12], banned: [8], myHero: 5, banList: [2] });
  h.feed(payload('1', {}, 'STRATEGY_TIME'));
  h.feed({ map: { matchid: '0' } });
  assert.equal(h.state.myHero, 5);
  assert.equal(h.state.banned[0], 8);
  h.feed(payload('1', {}, 'PRE_GAME'));
  h.feed(payload('2', { team2: { pick0_id: 35 } }));
  h.tick();
  assert.equal(h.log.length, 1);
  const [entry] = h.log;
  assert.equal(entry.kind, 'pick');
  assert.equal(entry.myHero, null);
  assert.deepEqual([...entry.allies], []);
  assert.deepEqual([...entry.bans], []);
  assert.deepEqual([...entry.enemies], [35]);
  assert.deepEqual([...h.state.banList], [2]);
  h.update({ banned: [8] });
  h.feed(payload('3', { team2: { pick0_id: 35 } }));
  h.tick();
  assert.equal(h.log.length, 2);
  assert.equal(h.log[0].status, 'cancelled');
  assert.equal(h.log[1].bans.length, 0);
});

test('partial GSI preserves other slots, accepts replacement and keeps the visual fallback', t => {
  const h = host(t);
  h.feed(payload('1', { team2: { pick0_id: 12, pick1_id: 35 }, team3: { pick0_id: 40, pick1_id: 121 } }));
  h.board({ sessionId: 1, allies: [40,121], enemies: [12,35], hud: {}, slots: [] });
  h.feed({ ...payload('1', { team2: { pick0_id: 12 } }), hero: { id: 42 } });
  assert.deepEqual([...h.state.allies], [40,121,42]);
  assert.deepEqual([...h.state.enemies], [12,35]);
  h.feed(payload('1', { team2: { pick1_id: 46 } }));
  h.board({ sessionId: 1, allies: [40,121], enemies: [12,46], hud: {}, slots: [] });
  assert.deepEqual([...h.state.enemies], [12,46]);
  assert.equal(h.state.myHero, 42);
});

test('a short clock stays closed through an overlay, then one latest request goes out on a fresh timer', t => {
  const h = host(t);
  h.feed(payload('1'));
  h.vision(frame(1));
  h.update({ enemies: [12] });
  h.tick(2700);
  h.vision({ ...frame(null), status: 'paused' });
  h.update({ enemies: [12,35] });
  h.tick(5000);
  assert.equal(h.live().seconds, null);
  assert.equal(h.live().tooLate, true);
  assert.equal(h.sent.length, 0);
  h.feed(payload('1', { activeteam_time_remaining: 22 }));
  h.tick();
  assert.equal(h.sent.length, 1);
  assert.ok(h.sent[0].timeoutMs <= 20000);
  assert.deepEqual([...h.log[0].enemies], [12,35]);
});

test('a late opponent history invalidates completed advice and sends one updated brief', t => {
  const h = host(t);
  h.update({ enemies: [12] });
  h.tick();
  h.answer();
  h.opponents([{ status: 'loading' }]);
  assert.equal(h.chat().stale, false);
  h.opponents([opponent]);
  assert.equal(h.chat().stale, true);
  assert.equal(h.chat().reply.pick.heroId, 29);
  assert.equal(h.chat().refreshing, true);
  h.tick();
  assert.equal(h.sent.length, 2);
  assert.doesNotMatch(h.sent[0].prompt, /Drow Ranger 65%/);
  assert.match(h.sent[1].prompt, /Drow Ranger 65%/);
  h.answer();
  h.opponents([{ ...opponent, fetchedAt: 'later' }]);
  h.tick();
  assert.equal(h.sent.length, 2);
  assert.equal(h.chat().stale, false);
});

test('in-flight evidence updates coalesce; stop holds subsequent data until a new pick', async t => {
  const h = host(t);
  h.update({ enemies: [12] });
  h.tick();
  h.opponents([opponent]);
  h.opponents([opponent, opponent]);
  h.tick(1000);
  assert.equal(h.sent.length, 1);
  h.answer();
  h.tick();
  assert.equal(h.sent.length, 2);
  await h.cancel();
  h.opponents([]);
  h.tick();
  assert.equal(h.sent.length, 2);
  h.update({ enemies: [12,35] });
  h.tick();
  assert.equal(h.sent.length, 3);
});

test('a pool edit cancels a running request and replaces it with the latest eligible list', t => {
  const h = host(t);
  h.update({ enemies: [12] });
  h.tick();
  h.update({ heroPool: [2,28,29] });
  h.update({ heroPool: [2,28] });
  h.tick();
  assert.equal(h.sent.length, 2);
  assert.equal(h.log[0].status, 'cancelled');
  assert.match(h.sent[0].prompt, /Tidehunter/);
  assert.doesNotMatch(h.sent[1].prompt, /Tidehunter/);
  h.update({ autoAsk: false });
  h.update({ heroPool: [29] });
  h.tick();
  assert.equal(h.sent.length, 2);
});

test('screen-only correction survives an obstruction, then expires on two empty intact strips', t => {
  const h = host(t);
  const locked = { ...frame(1), allies: [5], enemies: [12], slots: [
    { team: 'dire', index: 0, heroId: 5, confirmed: true }, { team: 'radiant', index: 0, heroId: 12, confirmed: true }
  ] };
  h.board(locked);
  h.vision(locked);
  h.update({ banned: [2] });
  h.vision({ ...frame(null, 2), status: 'paused' });
  h.tick(3000);
  h.board({ ...locked, sessionId: 2 });
  h.vision({ ...locked, sessionId: 2 });
  assert.deepEqual([...h.state.banned], [2]);
  assert.equal(h.live().tooLate, true);
  h.vision({ ...frame(null, 3), status: 'paused' });
  const empty = { ...frame(null, 3), status: 'waiting', slots: Array(10).fill({}), lockedSlots: [], timings: { incomplete: false } };
  h.vision(empty);
  assert.deepEqual([...h.state.banned], [2]);
  h.vision(empty);
  assert.equal(h.state.banned.length, 0);
  assert.equal(h.live().tooLate, false);
  assert.equal(h.sent.length, 0);
});

test('irrelevant evidence and hover changes never create an ask, relevant patch changes refresh once', t => {
  const h = host(t);
  h.update({ enemies: [12] });
  h.tick();
  h.answer();
  h.stats({ patch: { name: '7.42' } });
  h.tick();
  h.answer();
  assert.equal(h.sent.length, 2);
  h.stats({ patch: { name: '7.42', checkedAt: 50 } });
  h.vision({ ...frame(null), slots: [{ team: 'dire', index: 2, heroId: 6, status: 'candidate', stable: true }] });
  h.tick();
  assert.equal(h.sent.length, 2);
  assert.equal(h.chat().stale, false);
});

test('manual-only mode flags a late history without sending another request', t => {
  const h = host(t);
  h.update({ enemies: [12] });
  h.tick();
  h.answer();
  h.update({ autoAsk: false });
  h.opponents([opponent]);
  h.tick();
  assert.equal(h.chat().stale, true);
  assert.equal(h.chat().refreshing, false);
  assert.equal(h.sent.length, 1);
});

test('the live roster survives showcase and play without background asks, then clears for the next game', t => {
  const h = host(t);
  h.feed(payload('44'));
  h.update({ enemies:[12], myHero:29, allies:[29] });
  h.feed(payload('44', {}, 'STRATEGY_TIME'));
  h.tick();
  h.answer('PLAN: Play for your first power spike.');
  const row = { ...opponent, assignedHeroId:12, accountId:'12345' };
  h.opponents([row]);
  h.tick();
  assert.match(h.sent.at(-1).prompt,/Public ranked history/);
  const count = h.sent.length;
  for (const phase of ['TEAM_SHOWCASE','WAIT_FOR_MAP_TO_LOAD','PRE_GAME','GAME_IN_PROGRESS']) {
    h.feed(payload('44',{},phase));
    h.tick();
    assert.equal(h.state.myHero,29);
    assert.equal(h.snapshot().opponents[0].confirmedHeroId,12);
    assert.equal(h.sent.length,count);
  }
  h.feed(payload('44',{},'POST_GAME'));
  assert.equal(h.snapshot().opponents.length,0);
  assert.equal(h.state.myHero,null);
  h.feed(payload('45'));
  assert.equal(h.snapshot().opponents.length,0);
});

test('a delayed opponent fetch cannot fill a new match and duplicate GSI packets fetch once', async t => {
  const request = Promise.withResolvers();
  let calls=0;
  const h = host(t, () => { calls++; return request.promise; });
  const packet = payload('123',{team2:{pick0_id:12}});
  packet.player.team2 = {player0:{accountid:55555}};
  packet.hero = {team2:{player0:{id:12}}};
  h.feed(packet);
  h.feed(packet);
  assert.equal(calls,1);
  assert.equal(h.snapshot().opponents[0].status,'loading');
  h.feed(payload('124',{team2:{pick0_id:35}}));
  request.resolve(opponent);
  await request.promise;
  h.tick();
  assert.equal(h.snapshot().opponents.length,0);
  assert.doesNotMatch(h.sent.at(-1).prompt,/Public ranked history|55555/);
  h.update({autoProfiles:false});
  h.feed(packet);
  assert.equal(calls,1);
});
