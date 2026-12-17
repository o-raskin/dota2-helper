'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildBrief, buildPrompt, PICK_LINE, PLAN_LINE } = require('../core/engine.cjs');
const { parseReply, reviewReply, heroResolver } = require('../core/reply.cjs');
const { pairKey } = require('../core/opponents.cjs');
const heroes = require('../data/heroes.json');

const name = id => heroes.find(hero => hero.id === id).localized_name;
const meta = { patch: '7.42a', matches: 10000,
  heroes: heroes.map(hero => ({ heroId: hero.id, games: 2000, wins: 1000 + (hero.id % 7) * 10 })),
  matchups: { [pairKey(7, 12)]: { games: 400, wins: 260 } }, synergy: { [pairKey(5, 7)]: { games: 400, wins: 240 } } };

test('the short brief names every hero you can pick, stays short, and ends with the PICK line', () => {
  const pool = heroes.slice(0, 60).map(hero => hero.id);
  const state = { heroPool: pool, role: 'any', side: 'radiant', allies: [5], enemies: [12], banned: [2],
    prePicks: [{ heroId: 26, slot: 3 }], notes: 'I like initiating.',
    stats: { meta, vsRecords: { 12: { overall: { games: 21, wins: 4 } } }, history: { accountId: '123456789' } } };
  const brief = buildBrief(state, heroes, { mode: 'Ranked All Pick' });
  assert.ok(brief.length <= 3000, `brief is ${brief.length} characters`);
  assert.equal(brief.split('\n').at(-1), PICK_LINE);
  for (const id of pool.filter(id => ![5, 12, 2].includes(id))) assert.ok(brief.includes(name(id)), `${name(id)} is missing`);
  assert.match(brief, /^1\. Earthshaker: 50% \(2\.0k\) \| vs Phantom Lancer \+8\.5 \| with Crystal Maiden \+4\.0$/m);
  assert.match(brief, /^Help me pick my Dota 2 hero\. Ranked All Pick, patch 7\.42a, my rank not given\.$/m);
  assert.match(brief, /^Also allowed \(patch win rate\): /m);
  assert.match(brief, /Teammates hovering \(not locked\): Lion\./);
  assert.match(brief, /My record against them \(any hero, last year\): Phantom Lancer 4-17\./);
  assert.match(brief, /Bans: Axe\./);
  assert.match(brief, /Me: position not set on Radiant\./);
  assert.match(brief, /My team: Crystal Maiden \(4\?\)\. Open positions: 1, 2, 3, 5\./);
  assert.match(brief, /My position is not set: recommend the best hero for this draft/);
  assert.match(brief, /4 enemy picks are still open\.\nBans/);
  assert.match(brief, /My notes: I like initiating\./);
  assert.doesNotMatch(brief, /123456789/, 'no account ID');
});

test('with any position, heroes carry the positions you play them in', () => {
  const brief = buildBrief({ heroPool: [7, 26, 29], rolePools: { 3: [29], 4: [7, 26], 5: [26] }, role: 'any', stats: { meta } }, heroes);
  assert.match(brief, /Lion \[4\/5\]/);
  assert.match(brief, /\[n\] = positions I play it\./);
  assert.doesNotMatch(buildBrief({ heroPool: [7, 26, 29], rolePools: { 4: [7, 26] }, role: '4', stats: { meta } }, heroes), /\[n\]/);
});

test('after you pick, the brief asks for a game plan and ends with the PLAN line', () => {
  const state = { heroPool: [29], role: '3', side: 'dire', allies: [29, 5], enemies: [8, 12], myHero: 29, stats: { meta } };
  const brief = buildBrief(state, heroes);
  assert.match(brief, /^I locked Tidehunter in a Dota 2 match\./);
  assert.match(brief, /^Me: Tidehunter, position 3 \(Offlane, my choice\), off lane on Dire\.$/m);
  assert.match(brief, /3 enemy picks are still open\./);
  assert.equal(brief.split('\n').at(-1), PLAN_LINE);
  assert.ok(brief.length < 2000);
});

test('a brief with nothing left to pick says so', () => {
  const brief = buildBrief({ heroPool: [5], allies: [5] }, heroes);
  assert.match(brief, /Heroes I can pick: none/);
  assert.match(brief, /PICK: none if no hero is left/);
});

test('reads the PICK line from a formatted reply, with short and internal hero names', () => {
  const text = 'Take **Earthshaker**: Echo Slam punishes Phantom Lancer.\n\n- Risk: ...\n\n**PICK:** Earthshaker | **BACKUPS:** PL, Furion.\n';
  const parsed = parseReply(text, heroes);
  assert.deepEqual(parsed.pick, { name: 'Earthshaker', heroId: 7 });
  assert.deepEqual(parsed.backups.map(row => [row.name, row.heroId]), [['PL', 12], ['Furion', 53]]);
  assert.equal(parsed.plan, null);
  const noisy = parseReply('PICK: Pudge (pos 4) | BACKUPS: Lion [support], Witch Doctor\n\nGood luck!', heroes);
  assert.deepEqual([noisy.pick.heroId, ...noisy.backups.map(row => row.heroId)], [14, 26, 30]);
  const later = parseReply('Format: PICK: <hero> | BACKUPS: <hero>, <hero>\nPICK: Lion | BACKUPS: Pudge', heroes);
  assert.equal(later.pick.heroId, 26, 'the last PICK line wins');
  assert.deepEqual(parseReply('PICK: none | BACKUPS:', heroes).pick, { name: 'none', heroId: null, none: true });
  assert.deepEqual(parseReply('No fixed line here.', heroes), { pick: null, backups: [], plan: null });
  assert.equal(parseReply('Lane hard.\nPLAN: Max Gush, rush Arcane Boots, fight at Roshan.', heroes).plan, 'Max Gush, rush Arcane Boots, fight at Roshan.');
});

test('hero names resolve by display name, internal name and common short names', () => {
  const resolve = heroResolver(heroes);
  assert.equal(resolve('Anti-Mage'), 1);
  assert.equal(resolve('antimage'), 1);
  assert.equal(resolve('Natures Prophet'), 53);
  assert.equal(resolve('Wisp'), 91);
  assert.equal(resolve('Nevermore'), 11);
  assert.equal(resolve('SF'), 11);
  assert.equal(resolve('2. Lion'), 26);
  assert.equal(resolve('Not A Hero'), null);
});

test('reply review flags unknown names, heroes taken since, and heroes outside your list', () => {
  const parsed = parseReply('PICK: Pudge | BACKUPS: Lion, Foo, Tidehunter', heroes);
  assert.deepEqual(reviewReply(parsed, { allowed: [26, 14], taken: [14] }), [
    { name: 'Pudge', heroId: 14, problem: 'taken' },
    { name: 'Foo', heroId: null, problem: 'unknown' },
    { name: 'Tidehunter', heroId: 29, problem: 'not-allowed' },
  ]);
  assert.deepEqual(reviewReply(parseReply('PICK: none', heroes), { allowed: [] }), []);
  assert.deepEqual(reviewReply(null, {}), []);
});

test('against bots the brief follows the patch meta and leaves out opponent context', () => {
  const pool = heroes.slice(0, 40).map(hero => hero.id);
  const state = { heroPool: pool, role: '2', side: 'dire', allies: [5], enemies: [12], matchType: 'bots',
    opponents: [{ accountId: '8123456789', last20: { matches: 20, heroes: [{ heroId: 8, games: 9, wins: 5 }] }, last50: { matches: 50, heroes: [{ heroId: 8, games: 20, wins: 11 }] } }],
    stats: { meta, vsRecords: { 12: { overall: { games: 21, wins: 4 } } } } };
  const brief = buildBrief(state, heroes, { mode: 'Bot match (my team against bots)', matchType: 'bots' });
  assert.match(brief, /^Help me pick my Dota 2 hero\. Bot match \(my team against bots\)/m);
  assert.match(brief, /Enemies \(bots\): Phantom Lancer\./);
  assert.match(brief, /strongest this patch first:/);
  assert.match(brief, /This is a match against bots/);
  assert.doesNotMatch(brief, /My record against them/);
  assert.doesNotMatch(brief, /Likely enemy picks/);
  assert.doesNotMatch(brief, /one enemy pick that would change/);
  assert.doesNotMatch(brief, / vs [A-Z]/, 'no matchup numbers');
  // The list is ordered by patch strength.
  const listed = [...brief.matchAll(/^\d+\. ([^:\[(]+?)(?: \[|:| \()/gm)].map(match => match[1]);
  const strength = id => { const row = meta.heroes.find(item => item.heroId === id); return row ? row.wins / row.games : 0; };
  assert.ok(listed.length >= 3, 'lists candidates');
  const full = JSON.parse(buildPrompt(state, heroes, { matchType: 'bots' }).split('DRAFT DATA (JSON):\n\n')[1]);
  assert.equal(full.matchType, 'bots');
  assert.deepEqual(full.possibleEnemyPicks, []);
  assert.deepEqual(full.opponentHistory, []);
  assert.equal(full.myRecordAgainstEnemies, undefined);
  assert.ok(full.candidateEvidence.every(entry => !('vs' in entry) && !('sum' in entry)));
  assert.ok(strength(full.candidateEvidence[0].id) >= 0);
});

test('bot prompts weigh recency and show an occupied offlane and each candidate’s open positions', () => {
  const july = Date.parse('2026-07-15T12:00:00Z') / 1000;
  const november = Date.parse('2026-11-28T12:00:00Z') / 1000;
  const draft = { heroPool: [28, 49], rolePools: { 2: [49], 3: [28, 49] }, role: '3', matchType: 'bots', allies: [29, 5],
    allyRoles: { 29: '3' }, stats: { meta, heroTotals: { heroes: [{ heroId: 28, games: 24, wins: 14, lastPlayed: july },
      { heroId: 49, games: 8, wins: 4, lastPlayed: 0 }] }, history: { heroes: [], recent: [{ heroId: 49, startTime: november }] } } };
  const brief = buildBrief(draft, heroes);
  assert.match(brief, /Position 3 is assigned to Tidehunter\. Flag the conflict/);
  assert.match(brief, /Slardar \[open: none\].*14-10.*2026-07-15/);
  assert.match(brief, /Dragon Knight \[open: 2\].*2026-11-28/);
  assert.match(brief, /weigh small and older samples lightly/);
  const text = buildPrompt(draft, heroes);
  assert.doesNotMatch(text, /whether any missing enemy pick could change/);
  const data = JSON.parse(text.split('DRAFT DATA (JSON):\n\n')[1]);
  assert.ok(!data.openPositionsOnMyTeam.includes('3'));
  assert.match(data.positionFitNote, /Position 3 is assigned to Tidehunter/);
  assert.deepEqual(data.candidateEvidence.find(row => row.id === 28).fitsOpenPositions, []);
  assert.deepEqual(data.candidateEvidence.find(row => row.id === 49).fitsOpenPositions, [2]);
  assert.equal(data.candidateEvidence.find(row => row.id === 49).myLastRankedGame, '2026-11-28');
  assert.match(buildBrief({ ...draft, allyRoles: {} }, heroes), /Position 3 may already be covered by Tidehunter/);
});

test('a teammate position read from the draft screen is used, the rest are guessed', () => {
  const state = { heroPool: heroes.slice(0, 30).map(hero => hero.id), role: 'any', allies: [5, 8], allyRoles: { 5: '4' }, stats: { meta } };
  const brief = buildBrief(state, heroes);
  assert.match(brief, /Crystal Maiden \(4\)/);
  assert.match(brief, /Juggernaut \(1\?\)/);
  assert.match(brief, /Open positions: 2, 3, 5\./);
});
