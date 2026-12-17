'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createMatchTable, rankLabel, rankBand, pairKey, RECORD_BYTES } = require('../core/match-table.cjs');
const { createMatchStore } = require('../electron/match-store.cjs');

const row = (id, extra = {}) => ({ match_id: id, start_time: 1000 + id, avg_rank_tier: 53, radiant_win: id % 2 === 0,
  radiant_team: [1, 2, 3, 4, 5], dire_team: [6, 7, 8, 9, 150], ...extra });

test('the match table rejects invalid and repeated matches and survives a byte round trip', () => {
  const table = createMatchTable(2);
  const valid = { matchId: 9000000001, startTime: 1795995540, avgRankTier: 51, radiantWin: true, radiant: [1, 2, 3, 4, 5], dire: [6, 7, 8, 9, 150] };
  assert.equal(table.add(valid), true);
  assert.equal(table.add(valid), false, 'duplicate');
  assert.equal(table.add({ ...valid, matchId: 2, dire: [6, 7, 8, 9, 9] }), false, 'repeated hero');
  assert.equal(table.add({ ...valid, matchId: 3, radiantWin: 'yes' }), false, 'unknown result');
  assert.equal(table.add({ ...valid, matchId: 4, radiant: [1, 2, 3, 4] }), false, 'short lineup');
  for (let id = 10; id < 40; id++) table.add({ ...valid, matchId: id, avgRankTier: null, radiantWin: id % 3 === 0 });
  assert.equal(table.size, 31);
  const buffer = table.toBuffer();
  assert.equal(buffer.length, 31 * RECORD_BYTES);
  const copy = createMatchTable();
  assert.equal(copy.addBuffer(buffer), 31);
  assert.deepEqual(copy.aggregate(), table.aggregate());
  assert.ok(copy.has(9000000001));
});

test('rank filters keep only matches of the chosen medals', () => {
  const table = createMatchTable();
  table.add({ matchId: 1, startTime: 10, avgRankTier: 45, radiantWin: true, radiant: [1, 2, 3, 4, 5], dire: [6, 7, 8, 9, 10] });
  table.add({ matchId: 2, startTime: 11, avgRankTier: 75, radiantWin: false, radiant: [1, 2, 3, 4, 5], dire: [6, 7, 8, 9, 10] });
  table.add({ matchId: 3, startTime: 12, avgRankTier: null, radiantWin: false, radiant: [1, 2, 3, 4, 5], dire: [6, 7, 8, 9, 10] });
  const archon = table.aggregate({ medals: new Set([4]), minPairGames: 1 });
  assert.equal(archon.matches, 1);
  assert.deepEqual(archon.matchups[pairKey(1, 6)], { games: 1, wins: 1 });
  assert.equal(table.aggregate({ minPairGames: 1 }).matches, 3);
  assert.equal(table.aggregate({ since: 12 }).matches, 1);
});

test('rank labels and bands follow Dota medals', () => {
  assert.equal(rankLabel(51), 'Legend 1');
  assert.equal(rankLabel(80), 'Immortal');
  assert.equal(rankLabel(7), null);
  assert.deepEqual(rankBand(51), { medals: [4, 5, 6], label: 'Archon–Ancient' });
  assert.deepEqual(rankBand(15), { medals: [1, 2], label: 'Herald–Guardian' });
  assert.deepEqual(rankBand(80), { medals: [7, 8], label: 'Divine–Immortal' });
  assert.equal(rankBand(null), null);
});

test('the store keeps one patch on disk, deduplicates and stops at its cap', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'draftdesk-store-'));
  try {
    const file = path.join(directory, 'match-store.bin');
    const store = createMatchStore({ file, maxMatches: 5 });
    assert.equal(store.load(), false);
    assert.equal(store.addRows([row(1)]), 0, 'no patch yet');
    store.reset({ name: '7.42a', since: 1003 });
    assert.equal(store.addRows([row(1), row(4), row(4), row(5), { ...row(6), radiant_team: null }]), 2, 'too early, duplicate and broken rows are skipped');
  assert.equal(store.addRows([row(7), row(8), row(9), row(10)]), 4);
  assert.equal(store.table().has(4), false);
  assert.equal(store.table().has(10), true);
    assert.equal(store.full(), true);
    store.save();
    const reloaded = createMatchStore({ file, maxMatches: 5 });
    assert.equal(reloaded.load(), true);
    assert.deepEqual(reloaded.patch(), { name: '7.42a', since: 1003 });
    assert.equal(reloaded.size(), 5);
    assert.ok(reloaded.updatedAt());
    assert.equal(reloaded.samePatch({ name: '7.42a', since: 1003 }), true);
    assert.equal(reloaded.samePatch({ name: '7.42b', since: 2000 }), false);
    assert.equal(reloaded.table().aggregate({ minPairGames: 1 }).heroes.find(hero => hero.heroId === 150).games, 5);
    fs.writeFileSync(file, 'not a store');
    assert.equal(createMatchStore({ file }).load(), false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
