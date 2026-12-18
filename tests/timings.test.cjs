'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildTimings, MIN_GAMES } = require('../core/timings.cjs');
const { createTimingFeed, createTimingReports, gameSample, timingCard, STALE_MS } = require('../electron/timings.cjs');
const { fetchTimingRows } = require('../electron/draft-stats.cjs');
const { cleanState } = require('../electron/state.cjs');

const heroes = [{ id: 97, localized_name: 'Magnus' }, { id: 16, localized_name: 'Sand King' }];
const patch = { name: '7.42a', since: 10000 };
const rows = (n = MIN_GAMES, changes = {}) => Array.from({ length: n }, (_, i) => ({
  hero_id: 97, match_id: 100 + i, start_time: 10001, duration: 1800, lane_role: 3, partners: 1, partner_lh: 10,
  times: [-60, 0, 300, 600, 900, 2100], lh_t: [0, 0, 18, 40 + i, 75, 100],
  gold_t: [0, 0, 1500, 4200, 6300, 9000], xp_t: [0, 0, 1250, 5200, 8100, 9800],
  purchase_log: [{ key: 'blink', time: 900 }, { key: 'blink', time: 700 + i }, { key: 'recipe_blink', time: 50 },
    { key: 'boots', time: -30 }, { key: 'boots', time: 250 }, { key: 'ultimate_scepter', time: 1850 }],
  ...changes,
}));
const report = (games = rows()) => ({ ...buildTimings(games, 97, patch.since), patch: patch.name, icons: {} });
const packet = (clock = 650, heroId = 97) => ({
  map: { game_state: 'DOTA_GAMERULES_STATE_GAME_IN_PROGRESS', clock_time: clock, game_time: clock + 90 },
  player: { team_name: 'radiant', activity: 'playing', last_hits: 36, gpm: 355, xpm: 433 },
  hero: { id: heroId }
});
const opts = { enabled: true, patch, role: '3', mode: 'ranked', locale: 'ru', side: 'right' };

test('timings use exact clock samples, per-minute earnings and one first purchase per complete match', () => {
  const games = rows();
  const bad = [null, games[0], ...[{ hero_id: 16 }, { start_time: patch.since - 1 }, { start_time: 9999999999 },
    { duration: 540 }, { times: [] }, { xp_t: null }].map((change,i) => ({ ...games[0], match_id: 900 + i, ...change }))];
  const group = report([...games, ...bad]).groups['3'];
  assert.equal(group.count, 8);
  assert.deepEqual(group.points.map(p => p.minute), [5, 10, 15]);
  assert.deepEqual(group.points[1].lh, { low: 42, median: 44, high: 45 });
  assert.equal(group.points[1].gpm.median, 420);
  assert.equal(group.points[1].xpm.median, 520);
  assert.deepEqual(group.items.map(x => [x.key, x.count, x.median, x.logs]), [['blink', 8, 704, 8]]);
});

test('role, minute and item samples independently suppress sparse data', () => {
  const games = rows(9, { partner_lh: 60 });
  games[0].partner_lh = 40; // tie
  games[1].lh_t[4] = null;
  games[1].purchase_log = null;
  const { groups } = report(games);
  assert.equal(groups['3'].count, 0);
  assert.equal(groups['4'].count, 8);
  assert.equal(groups.any.points[2].count, 8);
  assert.equal(groups.any.items[0].logs, 8);
  assert.equal(groups['4'].items.length, 0);
  assert.equal(groups['4'].points.length, 2);
  assert.equal(report(rows(7)).groups.any.points.length, 0);
  assert.equal(report(rows(8, { lane_role: 2, partners: 0 })).groups['2'].count, 8);
  assert.equal(report(rows(8, { lane_role: 1, partner_lh: 55 })).groups['5'].count, 8);
  assert.equal(report(rows(8, { lane_role: 1 })).groups['1'].count, 8);
  assert.equal(report([...rows(), ...rows(34,{ purchase_log:[{key:'tango',time:9}] }).map(r=>({...r,match_id:r.match_id+200}))]).groups.any.items.length, 0);
});

test('only local playing samples supply game clock, missing values are not zeros', () => {
  const p = packet();
  for (const map of [{ clock_time: -1 }, { clock_time: null }, { game_mode: 23 }, { customgamename: 'demo' },
    { game_state: 'DOTA_GAMERULES_STATE_POST_GAME' }]) {
    assert.equal(gameSample({ ...p, map: { ...p.map, ...map } }, heroes), null);
  }
  for (const player of [{ team_name: 'spectator' }, { team2: {} }, { ...p.player, activity: 'menu' }]) {
    assert.equal(gameSample({ ...p, player }, heroes), null);
  }
  assert.equal(gameSample(packet(50, 9999), heroes), null);
  p.map.paused = true;
  p.player.last_hits = 0;
  delete p.player.xpm;
  const sample = gameSample(p, heroes);
  assert.deepEqual([sample.seconds, sample.paused, sample.lh, sample.xpm], [650, true, 0, null]);
});

test('card labels the actual scope and advances after the checkpoint without extrapolating late games', () => {
  const card = (s, role = '3') => timingCard(report(), role, gameSample(packet(s), heroes));
  assert.equal(card(0).point.minute, 5);
  assert.equal(card(600).point.minute, 10);
  assert.equal(card(610).point.minute, 15);
  assert.equal(card(650, '2').scope, 'any');
  assert.equal(card(650).scope, '3');
  assert.equal(card(650).item.name, 'Blink Dagger');
  assert.equal(card(760).item, undefined);
  assert.equal(card(910), null);
  assert.equal(timingCard(report(), 'any', gameSample(packet(400, 16), heroes)), null);
});

test('requests are shared, fail closed, retry and never cross patch boundaries', async () => {
  let calls = 0, now = 20000000;
  const reports = createTimingReports({ now: () => now, fetchRows: async () => {
    if (++calls === 1) throw new Error('offline');
    return rows();
  } });
  assert.equal((await reports.load(97, null)).error, 'patch');
  const job = reports.load(97, patch);
  assert.equal(job, reports.load(97, patch));
  assert.equal((await job).error, 'network');
  now += 61000;
  assert.equal((await reports.load(97, patch)).groups.any.count, 8);
  assert.equal((await reports.load(97, { ...patch, since: 10003 })).groups.any.count, 0);
  await reports.load(97, { ...patch, name: '7.42b' });
  assert.equal(calls, 4);
  await assert.rejects(fetchTimingRows('97 OR true', 1));
  await assert.rejects(fetchTimingRows(97, null));
});

test('feed ignores old asynchronous results, hides on opt-out, match end or timeout and respects a paused clock', async () => {
  const jobs = [], cards = [];
  let now = 1000;
  const reports = createTimingReports({ fetchRows: () => new Promise(resolve => jobs.push(resolve)) });
  const feed = createTimingFeed({ reports, render: card => cards.push(card), now: () => now });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  feed.accept(packet(), heroes, { ...opts, enabled: false });
  feed.accept(packet(), heroes, { ...opts, mode: 'turbo' });
  assert.equal(jobs.length, 0);
  feed.accept(packet(), heroes, opts);
  feed.accept(packet(655, 16), heroes, opts);
  jobs[0](rows());
  await flush();
  assert.equal(cards.length, 0);
  jobs[1](rows(8, { hero_id: 16 }));
  await flush();
  assert.equal(cards.at(-1).heroId, 16);
  feed.accept(packet(), heroes, opts);
  await flush();
  assert.equal(cards.at(-1).heroId, 97);
  const paused = packet();
  paused.map.paused = true;
  feed.accept(paused, heroes, opts);
  now += 15000;
  const count = cards.length;
  feed.accept(paused, heroes, opts);
  assert.equal(cards.length, count);
  assert.equal(cards.at(-1).sample.seconds, 650);
  now += STALE_MS;
  feed.expire();
  assert.equal(cards.at(-1), null);
  feed.accept(packet(), heroes, opts);
  await flush();
  feed.sync({ ...opts, enabled: false });
  assert.equal(cards.at(-1), null);
  feed.sync(opts);
  await flush();
  assert.equal(cards.at(-1).heroId, 97);
  feed.accept({ map: { game_state: 'DOTA_GAMERULES_STATE_POST_GAME' } }, heroes, opts);
  assert.equal(cards.at(-1), null);
});

test('the timing overlay is opt-in with bounded screen settings', () => {
  assert.equal(cleanState({ timingOverlay: 'yes' }).timingOverlay, false);
  assert.equal(cleanState({ timingSide: 'up' }).timingSide, 'right');
  const state = cleanState({ timingOverlay: true, timingSide: 'left' });
  assert.equal(state.timingOverlay, true);
  assert.equal(state.timingSide, 'left');
});
