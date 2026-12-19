'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { liveContext, estimateMs, pickBudget, createAdviceQueue, AUTO_DELAY_MS } = require('../electron/live-draft.cjs');
const { createDraftProvenance } = require('../electron/draft-provenance.cjs');

test('only own team positions inform a ranked brief, with manual choices taking priority', () => {
  const state = { side: 'dire', role: 'any', matchType: 'bots', allies: [40, 42] };
  const session = { mySlot: 1 };
  const lineup = { team: 'dire', roles: { 0:'2', 1:'3', 2:'5', 3:'1', 4:'4' } };
  const vision = { enabled: true, hud: { lineup, clock: { seconds: 15, at: 1000 } },
    slots: [40,42,121].map((heroId, index) => ({ team: 'dire', index, heroId, confirmed: true })) };
  const live = liveContext(state, session, vision, {}, 2200);
  assert.equal(live.seconds, 14);
  assert.equal(live.role, '3');
  assert.equal(live.matchType, 'ranked');
  assert.deepEqual(live.allyRoles, { 40:'2' });
  assert.equal(state.matchType, 'bots');
  const override = liveContext(state, { ...session, roleOverride: true, modeOverride: true }, vision, {}, 4000);
  assert.equal(override.matchType, 'bots');
  assert.equal(override.role, 'any');
  assert.equal(override.detectedRole, '3');
  assert.deepEqual(override.allyRoles, {});
  assert.equal(override.seconds, null);
  assert.equal(liveContext({ ...state, side: 'radiant' }, session, vision, {}, 1200).role, 'any');
  assert.equal(liveContext(state, session, vision, { clock: { seconds: 8, at: 2100 } }, 2200).seconds, 8);
  const after = liveContext(state, session, vision, { gameState: 'DOTA_GAMERULES_STATE_GAME_IN_PROGRESS', lastReceivedAt: new Date(1600).toISOString() }, 2200);
  assert.equal(after.seconds, null);
  assert.equal(after.detectedMode, null);
});

test('only recent answered picks for the requested model and effort inform the deadline', () => {
  const rows = [13000, 9500, 6000].map(elapsedMs => ({ elapsedMs, kind:'pick', status:'answered', model:'m', effort:'low' }));
  assert.equal(estimateMs([...rows, { ...rows[0], status: 'failed' }, { ...rows[0], kind:'plan' }], 'm','low'), 9500);
  assert.equal(estimateMs(rows, 'm','medium'), 8500);
  assert.equal(estimateMs(rows.slice(0, 2), 'm','low'), 11250);
  const claude = rows.map(row => ({ ...row, provider: 'claude', elapsedMs: row.elapsedMs / 2 }));
  assert.equal(estimateMs([...rows, ...claude], 'm','low', 'claude'), 4750, 'each assistant keeps its own timing');
  assert.equal(estimateMs([...claude, ...rows], 'm','low'), 9500, 'older rows without an assistant are ChatGPT');
  assert.deepEqual(pickBudget(12, 9500), { tooLate: false, timeoutMs: 10000 });
  assert.equal(pickBudget(11, 9500).tooLate, true);
  assert.equal(pickBudget(0, null).tooLate, false);
  assert.equal(pickBudget(null, 8500).timeoutMs, 22000);
});

test('one pending draft survives sign-in, the running answer and a short round, stop discards it', () => {
  let at = 0, timer;
  const sent = [];
  const queue = createAdviceQueue({ now: () => at, dispatch: sig => { sent.push(sig); queue.cancel(sig); },
    schedule: (fn, delay) => timer = { fn() { timer = null; fn(); }, delay }, clear: () => { timer = null; } });
  const update = (signature, flags = {}) => queue.update({ signature, ready: true, enabled: true, ...flags });
  update('empty', { enabled: false });
  update('pick', { ready: false });
  assert.ok(queue.waiting());
  assert.ok(!timer);
  update('pick');
  assert.equal(timer.delay, AUTO_DELAY_MS);
  timer.fn();
  update('pick2', { busy: true });
  update('pick3', { busy: true });
  at += 600;
  update('pick3', { tooLate: true });
  assert.equal(timer, null);
  update('pick3');
  assert.equal(timer.delay, 0);
  timer.fn();
  update('ban');
  queue.cancel();
  update('ban');
  assert.equal(timer, null);
  assert.deepEqual(sent, ['pick','pick3']);
  update('next');
  update('next', { enabled: false });
  assert.ok(!queue.waiting());
});

test('the game feed and nine portrait reads yield a full draft without double counting', () => {
  const provenance = createDraftProvenance();
  const game = { allies: [42], enemies: [], banned: [] };
  const screen = { allies: [40,121,12,131], enemies: [22,150,46,18,55], banned: [] };
  let state = provenance.apply({ allies: [], enemies: [], banned: [] }, game, 'gsi');
  state = provenance.apply(state, screen, 'vision');
  assert.equal(state.allies.length + state.enemies.length, 10);
  state = provenance.apply(state, { ...screen, allies: [40,42,121,12,131] }, 'vision');
  assert.deepEqual(new Set(state.allies), new Set([40,42,121,12,131]));
  assert.equal(state.allies.length, 5);
  assert.deepEqual(provenance.clear(state, 'vision').allies, [42]);
});
