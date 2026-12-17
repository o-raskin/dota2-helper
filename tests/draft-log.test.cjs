'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createDraftLog } = require('../electron/draft-log.cjs');

function tempLog(t, start = Date.parse('2026-12-10T18:00:00Z')) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'draftdesk-log-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const clock = { now: start };
  const file = path.join(dir, 'draft-log.json');
  return { file, clock, log: createDraftLog({ file, now: () => clock.now }) };
}

test('a draft is logged once with the shortlist rank from the moment you picked', t => {
  const { log, file, clock } = tempLog(t);
  log.record({ key: 'match:1', myHero: 29, role: '3', side: 'dire', allies: [26], enemies: [8], rank: 1, candidates: 12, top: [[29, 4.1], [2, 3]] });
  clock.now += 60_000;
  // More picks arrive later; the lineup updates but the rank stays.
  log.record({ key: 'match:1', myHero: 29, role: '3', side: 'dire', allies: [26, 5], enemies: [8, 11], rank: 4, candidates: 9, top: [[2, 2]] });
  const [entry] = log.entries();
  assert.deepEqual([entry.rank, entry.candidates, entry.top[0][0], entry.enemies], [1, 12, 29, [8, 11]]);
  // A corrected hero replaces the rank.
  log.record({ key: 'match:1', myHero: 2, rank: 3, candidates: 9, top: [[29, 4.1]] });
  assert.deepEqual([log.entries()[0].myHero, log.entries()[0].rank], [2, 3]);
  const reloaded = createDraftLog({ file });
  reloaded.load();
  assert.equal(reloaded.entries().length, 1);
  assert.equal(log.record({ key: 'x', myHero: 'Tidehunter' }), null);
});

test('results settle from your match history by match ID or by hero and start time', t => {
  const { log, clock } = tempLog(t);
  const at = clock.now / 1000;
  log.record({ key: 'match:777', matchId: '777', myHero: 29, rank: 1 });
  log.record({ key: 'draft:b', myHero: 5, rank: 3 });
  log.record({ key: 'draft:c', myHero: 8, rank: null });
  assert.equal(log.pending(), 3);
  const games = [
    { matchId: 777, startTime: at + 120, heroId: 29, won: true },
    { matchId: 778, startTime: at + 7200, heroId: 5, won: true }, // two hours later: another game
    { matchId: 779, startTime: at + 180, heroId: 5, won: false },
  ];
  assert.equal(log.resolve(games), 2);
  const results = Object.fromEntries(log.entries().map(entry => [entry.key, [entry.result, entry.matchId]]));
  assert.deepEqual(results, { 'match:777': ['win', '777'], 'draft:b': ['loss', '779'], 'draft:c': [null, null] });
  assert.deepEqual(log.summary().first, { wins: 1, losses: 0 });
  assert.deepEqual(log.summary().topFive, { wins: 0, losses: 1 });
  assert.equal(log.summary().waiting, 1);
  // A game that never reaches OpenDota stops waiting after three days.
  clock.now += 4 * 24 * 60 * 60 * 1000;
  assert.equal(log.resolve([]), 1);
  assert.equal(log.entries().find(entry => entry.key === 'draft:c').result, 'unknown');
  assert.equal(log.summary().waiting, 0);
  log.forget('draft:c');
  assert.equal(log.entries().length, 2);
});
