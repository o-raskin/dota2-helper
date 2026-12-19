'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildTimings, typicalStart, targetMinute, MIN_GAMES } = require('../core/timings.cjs');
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
// Every minute of a 30-minute game, with a starting purchase before the horn.
const minutes = Array.from({ length: 31 }, (_, m) => m * 60);
const minuteRows = (n = MIN_GAMES) => rows(n, {
  times: [-90, ...minutes], lh_t: [0, ...minutes.map(t => t / 15)], gold_t: [0, ...minutes.map(t => t * 5)], xp_t: [0, ...minutes.map(t => t * 6)],
}).map((row, i) => ({ ...row, purchase_log: [{ key: 'tango', time: -80 }, { key: 'branches', time: -80 }, { key: 'branches', time: -75 },
  ...(i < 3 ? [{ key: 'branches', time: -70 }] : []), ...(i < 5 ? [{ key: 'faerie_fire', time: -60 }] : [{ key: 'quelling_blade', time: 0 }]),
  { key: 'recipe_blink', time: -50 }, { key: 'blink', time: 700 + i }] }));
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
    { game_state: 'DOTA_GAMERULES_STATE_POST_GAME' }, { game_state: 'DOTA_GAMERULES_STATE_STRATEGY_TIME', clock_time: -60 },
    { game_state: 'DOTA_GAMERULES_STATE_PRE_GAME', clock_time: -700 }]) {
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
  assert.equal(gameSample({ ...p, map: { game_state: 'DOTA_GAMERULES_STATE_PRE_GAME', clock_time: -89.5 } }, heroes).seconds, -90);
});

test('the card aims at the next whole minute and never extrapolates past the games', () => {
  const minuteReport = report(minuteRows());
  const card = (s, role = '3') => timingCard(minuteReport, role, gameSample(packet(s), heroes));
  assert.deepEqual([-45, 0, 1, 59, 60, 61, 599, 600].map(targetMinute), [1, 1, 1, 1, 2, 2, 10, 11]);
  assert.deepEqual(minuteReport.groups['3'].points.map(p => p.minute), Array.from({ length: 30 }, (_, i) => i + 1));
  assert.deepEqual([0, 59, 60, 599, 600].map(s => card(s).point.minute), [1, 1, 2, 10, 11]);
  assert.deepEqual(card(600).point.lh, { low: 44, median: 44, high: 44 });
  assert.equal(card(600).point.gpm.median, 300);
  assert.equal(card(1799).point.minute, 30);
  assert.equal(card(1800), null);
  assert.equal(card(650, '2').scope, 'any');
  assert.equal(card(650).scope, '3');
  assert.equal(card(650).item.name, 'Blink Dagger');
  assert.equal(card(760).item, undefined);
  assert.equal(timingCard(minuteReport, 'any', gameSample(packet(400, 16), heroes)), null);
});

test('before the horn the card shows the starting purchase: the rank bracket first, league games otherwise', () => {
  const minuteReport = { ...report(minuteRows()), shop: { tango: { name: 'Tango' }, branches: { name: 'Iron Branch' } }, icons: { tango: 'tango.png' } };
  const pre = (clock, items) => ({ ...packet(clock), map: { game_state: 'DOTA_GAMERULES_STATE_PRE_GAME', clock_time: clock },
    ...(items && { items: Object.fromEntries(items.map((key, i) => ['slot' + i, { name: 'item_' + key }])) }) });
  const league = minuteReport.groups['3'].start;
  // Faerie Fire in 5 of 8 games, a third branch in 3 of 8, Quelling Blade at 0:00 in 3 of 8.
  assert.deepEqual(league, { games: 8, items: [{ key: 'branches', count: 2, games: 8 }, { key: 'tango', count: 1, games: 8 }, { key: 'faerie_fire', count: 1, games: 5 }] });
  assert.deepEqual(typicalStart([{ key: 'mantle', copy: 0, games: 90 }, { key: 'mantle', copy: 1, games: 50 }, { key: 'clarity', copy: 0, games: 49 },
    { key: 'Bad key', copy: 0, games: 99 }, { key: 'ward_observer', copy: 3, games: 60 }], 100), [{ key: 'mantle', count: 2, games: 90 }]);
  const card = timingCard(minuteReport, '3', gameSample(pre(-45, ['tango', 'branches']), heroes));
  assert.equal(card.sample.seconds, -45);
  assert.equal(card.point.minute, 1);
  assert.equal(card.plan, undefined);
  assert.deepEqual(card.start.items.map(item => [item.name, item.count, item.owned, item.icon]),
    [['Iron Branch', 2, false, null], ['Tango', 1, true, 'tango.png'], ['faerie fire', 1, false, null]]);
  assert.equal(card.start.source, 'league');
  const rank = { label: 'Legend–Ancient', games: 900, items: [{ key: 'circlet', name: 'Circlet', count: 1, games: 900, icon: 'c.png' }] };
  const ranked = timingCard(minuteReport, '3', gameSample(pre(-30, ['circlet']), heroes), rank);
  assert.deepEqual([ranked.start.source, ranked.start.label, ranked.start.items[0].owned], ['stratz', 'Legend–Ancient', true]);
  // Without league games or a bracket there is nothing to show before the horn.
  assert.equal(timingCard({ ...minuteReport, groups: { any: { count: 0, points: [], items: [], paths: [], start: null } } }, '3', gameSample(pre(-30), heroes)), null);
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
  jobs[0](minuteRows());
  await flush();
  assert.equal(cards.length, 0);
  jobs[1](minuteRows().map(row => ({ ...row, hero_id: 16 })));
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

test('before the horn the feed asks for the bracket start once and redraws with it', async () => {
  const cards = [], asked = [];
  let answer;
  const reports = createTimingReports({ fetchRows: async () => minuteRows() });
  const feed = createTimingFeed({ reports, render: card => cards.push(card), rankStart: (heroId, role) => {
    asked.push([heroId, role]);
    return new Promise(resolve => { answer = resolve; });
  } });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const pre = clock => ({ ...packet(clock), map: { game_state: 'DOTA_GAMERULES_STATE_PRE_GAME', clock_time: clock } });
  feed.accept(pre(-60), heroes, opts);
  await flush();
  assert.equal(cards.at(-1).start.source, 'league');
  assert.equal(cards.at(-1).point.minute, 1);
  feed.accept(pre(-59), heroes, opts);
  await flush();
  assert.deepEqual(asked, [[97, '3']]);
  answer({ label: 'Legend–Ancient', games: 500, items: [{ key: 'circlet', name: 'Circlet', count: 1, games: 500 }] });
  await flush();
  assert.deepEqual([cards.at(-1).start.source, cards.at(-1).start.items[0].name], ['stratz', 'Circlet']);
  // From the horn on: targets and purchases, no starting items.
  feed.accept(packet(0), heroes, opts);
  await flush();
  assert.equal(cards.at(-1).start, undefined);
  assert.equal(cards.at(-1).point.minute, 1);
  assert.equal(asked.length, 1);
});

test('starting items are named even when the shop leaves them out', async () => {
  const reports = createTimingReports({ getShop: () => ({ tango: { name: 'Tango', cost: 90 } }),
    fetchRows: async () => minuteRows().map(row => ({ ...row, purchase_log: [{ key: 'ward_observer', time: -85 }, ...row.purchase_log] })) });
  const names = Object.fromEntries((await reports.load(97, patch)).groups['3'].start.items.map(item => [item.key, item.name]));
  // Observer Ward is free, so the shop has no entry for it.
  assert.deepEqual([names.ward_observer, names.tango, names.branches], ['Observer Ward', 'Tango', 'branches']);
});

test('league timings are saved for the patch, and a saved copy is shown when OpenDota fails', async () => {
  const saved = new Map();
  let now = Date.UTC(2026, 11, 19), calls = 0, fail = false;
  const store = { get: key => saved.get(key) ?? null, set: (key, value, until) => saved.set(key, { key, at: now, until, value }) };
  // A two-day-old patch: a saved copy is fresh for one day.
  const fresh = { name: '7.42b', since: Math.floor(now / 1000) - 2 * 86400 };
  const make = () => createTimingReports({ now: () => now, store, getShop: () => null,
    fetchRows: async () => { calls++; if (fail) throw new Error('offline'); return minuteRows().map(row => ({ ...row, start_time: fresh.since + 100 })); } });
  assert.equal((await make().load(97, fresh)).at, now);
  assert.equal(calls, 1);
  now += 20 * 3600000;
  assert.equal((await make().load(97, fresh)).groups['3'].points.length, 30);
  assert.equal(calls, 1);
  now += 5 * 3600000;
  fail = true;
  const old = await make().load(97, fresh);
  assert.deepEqual([calls, old.stale, old.groups['3'].count], [2, true, 8]);
  assert.equal((await make().load(97, { ...fresh, name: '7.42c' })).error, 'network');
});

test('the timing overlay is opt-in with bounded screen settings', () => {
  assert.equal(cleanState({ timingOverlay: 'yes' }).timingOverlay, false);
  assert.equal(cleanState({ timingSide: 'up' }).timingSide, 'right');
  const state = cleanState({ timingOverlay: true, timingSide: 'left' });
  assert.equal(state.timingOverlay, true);
  assert.equal(state.timingSide, 'left');
});
