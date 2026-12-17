const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { summarizeMatches, recentRankedHistory, summarizeHistory, planCursors, idAtTime, buildMeta, topUpStore } = require('../electron/draft-stats.cjs');
const { createMatchStore } = require('../electron/match-store.cjs');
const { accountIdFromProfile, pairKey } = require('../core/opponents.cjs');
const { createMatchTable } = require('../core/match-table.cjs');

test('the ranked sample excludes earlier patches, incomplete lineups and repeated matches', () => {
  const patch = { name: '7.42a', since: 1795507200 };
  const row = { match_id: 1, start_time: patch.since, lobby_type: 7, game_mode: 22, duration: 1200,
    radiant_win: false, radiant_team: [1, 2, 3, 4, 5], dire_team: [6, 7, 8, 9, 10] };
  const result = summarizeMatches([
    row, row, { ...row, match_id: 2, start_time: patch.since - 1 },
    { ...row, match_id: 3, dire_team: [6, 7, 8, 9, 9] },
    { ...row, match_id: 4, duration: 300 }, { ...row, match_id: 5, lobby_type: 0 },
  ], patch);
  assert.equal(result.matches, 1);
  assert.equal(result.oldest, patch.since);
  assert.deepEqual(result.heroes.find(hero => hero.heroId === 2), { heroId: 2, games: 1, wins: 0 });
  assert.deepEqual(result.heroes.find(hero => hero.heroId === 7), { heroId: 7, games: 1, wins: 1 });
});

test('recent history windows use unique, finished ranked games in newest-first order', () => {
  const rows = Array.from({ length: 50 }, (_, i) => ({ match_id: i + 1, start_time: i + 100, lobby_type: 7,
    game_mode: 22, duration: 1800, radiant_win: i % 2 === 0, player_slot: 0, hero_id: i < 30 ? 2 : 7 }));
  rows.push(rows[49], { ...rows[0], match_id: 100, start_time: 10000, lobby_type: 0 });
  const recent = recentRankedHistory(rows, 50);
  assert.deepEqual(summarizeHistory(recent.slice(0, 20)), { matches: 20, heroes: [{ heroId: 7, games: 20, wins: 10 }] });
  assert.deepEqual(summarizeHistory(recent).heroes.map(({ heroId, games }) => [heroId, games]), [[2, 30], [7, 20]]);
});

test('opposing-team samples attribute the wins to the correct hero across both sides', () => {
  const patch = { name: '7.42a', since: 100 };
  const rows = Array.from({ length: 24 }, (_, i) => {
    const squads = [[1, 2, 3, 4, 5], [6, 7, 8, 9, 10]];
    return { match_id: i + 1, start_time: patch.since + i, lobby_type: 7, game_mode: 22, duration: 1800,
      radiant_win: i % 2 === 0, radiant_team: squads[i % 2], dire_team: squads[1 - i % 2] };
  });
  const sample = summarizeMatches(rows, patch);
  assert.deepEqual(sample.matchups[pairKey(1, 6)], { games: 24, wins: 24 });
  assert.equal(sample.matchups[pairKey(1, 2)], undefined);
});

test('profile URLs resolve to Dota IDs without lookup by display name', () => {
  assert.equal(accountIdFromProfile('https://www.dotabuff.com/players/12345/matches'), '12345');
  assert.equal(accountIdFromProfile('https://steamcommunity.com/profiles/76561197960278073'), '12345');
  assert.equal(accountIdFromProfile('[U:1:12345]'), '12345');
  assert.equal(accountIdFromProfile('https://opendota.com.example/players/12345'), null);
  assert.equal(accountIdFromProfile('https://steamcommunity.com/id/12345'), null);
});

test('same-team records count synergy separately from opposing-team records', () => {
  const patch = { name: '7.42a', since: 100 };
  const rows = Array.from({ length: 30 }, (_, i) => ({ match_id: i + 1, start_time: 200 + i, lobby_type: 7, game_mode: 22, duration: 1800,
    radiant_win: i < 20, radiant_team: [1, 2, 3, 4, 5], dire_team: [6, 7, 8, 9, 10] }));
  const sample = summarizeMatches(rows, patch);
  assert.deepEqual(sample.synergy[pairKey(1, 2)], { games: 30, wins: 20 });
  assert.deepEqual(sample.synergy[pairKey(6, 7)], { games: 30, wins: 10 });
  assert.equal(sample.synergy[pairKey(1, 6)], undefined);
  assert.deepEqual(sample.matchups[pairKey(1, 6)], { games: 30, wins: 20 });
});

test('cursor planning fills the least-covered parts of the patch first', () => {
  const timeline = [{ id: 1000000, t: 0 }, { id: 2000000, t: 100000 }];
  const random = () => 0.5;
  const fresh = planCursors({ since: 0, now: 100000, timeline, windows: 5, bucketSeconds: 10000, random });
  assert.equal(fresh.length, 5);
  assert.ok(fresh.every(id => id >= 1000000 && id <= 2000000));
  // Buckets 0–7 already hold matches; the plan only targets the two empty ones.
  const stored = Array.from({ length: 8 }, (_, bucket) => Array(50).fill(bucket * 10000 + 5000)).flat();
  const later = planCursors({ since: 0, now: 100000, timeline, storedTimes: stored, windows: 2, bucketSeconds: 10000, random });
  assert.ok(later.every(id => id >= 1800000), `targets ${later}`);
  assert.equal(idAtTime(timeline, 50000), 1500000);
  assert.equal(idAtTime(timeline, -5), 1000000);
});

test('stats use the player’s rank band once it has enough matches', () => {
  const patch = { name: '7.42a', since: 100 };
  const table = createMatchTable();
  for (let i = 0; i < 400; i++) {
    table.add({ matchId: i + 1, startTime: 200 + i, avgRankTier: i < 300 ? 52 : 81, radiantWin: i % 3 !== 0,
      radiant: [1, 2, 3, 4, 5], dire: [6, 7, 8, 9, 10] });
  }
  const banded = buildMeta(table, { patch, rankTier: 51, minBandMatches: 200 });
  assert.equal(banded.scope.kind, 'band');
  assert.equal(banded.scope.label, 'Archon–Ancient');
  assert.equal(banded.matches, 300);
  assert.equal(banded.totalMatches, 400);
  assert.equal(banded.allHeroes.find(row => row.heroId === 1).games, 400);
  const fallback = buildMeta(table, { patch, rankTier: 51, minBandMatches: 1000 });
  assert.equal(fallback.scope.kind, 'all');
  assert.match(fallback.scope.note, /Fewer than 1,000 matches in Archon–Ancient/);
  assert.equal(buildMeta(table, { patch: { ...patch, since: 10000 } }), null);
});

/** A stand-in for OpenDota: the explorer can fail a set number of times or rate-limit. */
function fakeOpenDota(t, { explorerFailures = 0, rateLimited = false } = {}) {
  const patch = { name: '7.42a', since: 1_795_563_544 };
  const now = patch.since + 10 * 86400;
  const calls = { timeline: 0, windows: 0, pages: 0 };
  let failures = explorerFailures;
  let nextId = 9_000_000;
  const row = (id, start) => ({ match_id: id, start_time: start, avg_rank_tier: 51, radiant_win: id % 2 === 0,
    radiant_team: [1, 2, 3, 4, 5], dire_team: [6, 7, 8, 9, 10], lobby_type: 7, game_mode: 22, duration: 2400 });
  const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
  const original = globalThis.fetch;
  globalThis.fetch = async url => {
    if (url.includes('/explorer')) {
      const kind = decodeURIComponent(url.split('sql=')[1]).includes('generate_series') ? 'timeline' : 'windows';
      calls[kind]++;
      if (rateLimited) return reply({}, 429);
      if (failures > 0) { failures--; return reply({ err: 'canceling statement due to statement timeout' }); }
      if (kind === 'timeline') return reply({ rows: [{ probe: 9_000_000, t: now }, { probe: 1_000_000, t: patch.since - 86400 }] });
      return reply({ rows: Array.from({ length: 30 }, (_, i) => row(nextId--, patch.since + 3600 + i)) });
    }
    if (url.includes('/publicMatches')) { calls.pages++; return reply([row(8_000_000 + calls.pages, now - 7200)]); }
    throw new Error(`Unexpected request ${url}`);
  };
  t.after(() => { globalThis.fetch = original; });
  const store = createMatchStore({ file: path.join(os.tmpdir(), 'draftdesk-unsaved-store.bin') });
  store.reset(patch);
  return { store, calls, patch, now, wait: async () => {} };
}

test('a failed explorer query is retried before anything falls back', async t => {
  const env = fakeOpenDota(t, { explorerFailures: 1 });
  assert.equal(await topUpStore(env.store, env.patch, { now: env.now, wait: env.wait }), 30);
  assert.deepEqual(env.calls, { timeline: 2, windows: 1, pages: 0 });
  assert.equal(env.store.size(), 30);
});

test('when the explorer keeps failing, an empty store gets recent matches and the error is still reported', async t => {
  const env = fakeOpenDota(t, { explorerFailures: 99 });
  await assert.rejects(topUpStore(env.store, env.patch, { now: env.now, wait: env.wait }), /timeline failed: canceling statement/);
  assert.equal(env.calls.timeline, 3);
  assert.equal(env.calls.pages, 9);
  assert.equal(env.store.size(), 9);
});

test('a rate limit is neither retried nor replaced by recent matches', async t => {
  const env = fakeOpenDota(t, { rateLimited: true });
  await assert.rejects(topUpStore(env.store, env.patch, { now: env.now, wait: env.wait }), /HTTP 429/);
  assert.deepEqual(env.calls, { timeline: 1, windows: 0, pages: 0 });
  assert.equal(env.store.size(), 0);
});

test('your record against an enemy hero comes from one filtered OpenDota request', async t => {
  const { fetchVsRecords, fetchHistory } = require('../electron/draft-stats.cjs');
  const urls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async url => {
    urls.push(url);
    if (url.includes('/heroes?')) {
      return { ok: true, status: 200, json: async () => [
        { hero_id: 29, games: 6, win: 4, against_games: 0, against_win: 0 },
        { hero_id: 12, games: 0, win: 0, against_games: 21, against_win: 9 },
        { hero_id: 7, games: 2, win: 3 }, { hero_id: 5, games: 0, win: 0 },
      ] };
    }
    const match = (id, hero, start, slot, radiantWin) => ({ match_id: id, start_time: start, hero_id: hero, player_slot: slot,
      radiant_win: radiantWin, lobby_type: 7, game_mode: 22, duration: 2400 });
    return { ok: true, status: 200, json: async () => [match(11, 29, 2000, 129, false), match(10, 5, 1000, 0, false)] };
  };
  t.after(() => { globalThis.fetch = original; });
  const record = await fetchVsRecords('1234567', 12);
  assert.match(urls[0], /\/players\/1234567\/heroes\?date=365&lobby_type=7&against_hero_id=12$/);
  assert.deepEqual(record.heroes, [{ heroId: 29, games: 6, wins: 4 }]);
  assert.deepEqual(record.overall, { games: 21, wins: 9 });
  await assert.rejects(fetchVsRecords('1234567', 0), /Invalid hero ID/);
  // Recent games keep what the draft log needs to settle results.
  const history = await fetchHistory('1234567');
  const summary = { duration: 2400, kills: undefined, deaths: undefined, assists: undefined };
  assert.deepEqual(history.recent, [{ ...summary, matchId: 11, startTime: 2000, heroId: 29, won: true, side: 'dire' },
    { ...summary, matchId: 10, startTime: 1000, heroId: 5, won: false, side: 'radiant' }]);
});
