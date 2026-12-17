'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { recommend, buildPrompt, normalizeDraft, publicStats } = require('../core/engine.cjs');
const heroes = require('../data/heroes.json');
const { DEFAULT_STATE, cleanState, stateFromLayout } = require('../electron/state.cjs');

test('recommendations stay inside the pool and exclude both teams and bans', () => {
  const state = { heroPool: [1,2,3,5,7,99999,7], allies: [1], enemies: [2], banned: [3], role: '5' };
  const result = recommend(state, heroes, 20);
  assert.deepEqual(new Set(result.map(row => row.heroId)), new Set([5,7]));
  assert.ok(result.every(row => Number.isFinite(row.edge) && Array.isArray(row.reasons) && row.evidence));
  assert.deepEqual(recommend({ heroPool: [1], enemies: [1] }, heroes), []);
  assert.deepEqual(recommend({ heroPool: [] }, heroes), []);
});

test('position choice changes ranking in a meaningful way', () => {
  const pool = { heroPool: [1,5] };
  assert.equal(recommend({ ...pool, role: '1' }, heroes)[0].heroId, 1);
  assert.equal(recommend({ ...pool, role: '5' }, heroes)[0].heroId, 5);
  assert.match(recommend({ ...pool, role: '5' }, heroes).find(row => row.heroId === 1).roleFit, /Unusual/);
});

test('personal role groups restrict candidates, even when every role hero is unavailable', () => {
  const state = { heroPool: [1,2,5,7], rolePools: { 1: [1], 5: [5,7] }, role: '5' };
  assert.deepEqual(new Set(recommend(state, heroes).map(row => row.heroId)), new Set([5,7]));
  assert.deepEqual(recommend({ ...state, allies: [5], banned: [7] }, heroes), []);
  assert.deepEqual(recommend({ ...state, role: '1' }, heroes).map(row => row.heroId), [1]);
  const prompt = buildPrompt({ ...state, allies: [5], banned: [7] }, heroes);
  const payload = JSON.parse(prompt.split('DRAFT DATA (JSON):\n\n')[1]);
  assert.deepEqual(payload.allowedCandidates, []);
  assert.deepEqual(payload.poolHeroesAlreadyTaken.map(row => row.id), [5,7]);
  assert.match(payload.positionPoolRule, /Restricted/);
});

test('empty custom group intersection uses active pool; Any position uses all groups', () => {
  const state = { heroPool: [1,2], rolePools: { 5: [5] }, role: '5' };
  assert.equal(recommend(state, heroes).length, 2);
  assert.equal(recommend({ ...state, role: 'any' }, heroes).length, 2);
});

test('the saved Oleg-style grid imports role pools and omits the BANS group', () => {
  const layout = { id: 'oleg-grid', name: 'Oleg', groups: [
    { name: 'SAFE LINE', heroIds: [1,8] }, { name: 'MID LINE', heroIds: [11,39] },
    { name: 'HARD LINE', heroIds: [2,29] }, { name: 'SUPPORT', heroIds: [7,26] },
    { name: 'HARD SUPPORT', heroIds: [5,31] }, { name: 'BANS', heroIds: [12,44] },
  ] };
  const state = cleanState(stateFromLayout(DEFAULT_STATE, layout), heroes);
  assert.equal(state.layoutId, 'oleg-grid');
  assert.ok(!state.heroPool.includes(12) && !state.heroPool.includes(44));
  assert.deepEqual(state.banned, []); // A saved category is not a current-match ban.
  assert.deepEqual(state.rolePools, { 1: [1,8], 2: [11,39], 3: [2,29], 4: [7,26], 5: [5,31] });
  const forMid = { ...state, role: '2', enemies: [11] };
  assert.deepEqual(recommend(forMid, heroes).map(row => row.heroId), [39]);
  const payload = JSON.parse(buildPrompt(forMid, heroes, { layoutName: layout.name }).split('DRAFT DATA (JSON):\n\n')[1]);
  assert.equal(payload.personalPoolLayout, 'Oleg');
  assert.deepEqual(payload.allowedCandidates.map(row => row.id), [39]);
});

test('kit notes flag missing answers but never change the measured order', () => {
  const result = recommend({ heroPool: [7,44], role: 'any', allies: [1,6], enemies: [12] }, heroes, 10);
  assert.match(result.find(row => row.heroId === 44).cautions.join(' '), /extra units/);
  assert.ok(!result.find(row => row.heroId === 7).cautions.join(' ').includes('extra units'));
  // Without patch statistics nothing is measured, so nothing moves.
  assert.deepEqual(result.map(row => row.edge), [0, 0]);
});

test('comfort is a labelled ±1 assumption that never overrides eligibility', () => {
  const base = { heroPool: [7], comfort: { 7: 1 } };
  assert.equal(recommend({ ...base, comfort: { 7: 3 } }, heroes)[0].edge - recommend(base, heroes)[0].edge, 2);
  assert.deepEqual(recommend({ ...base, banned: [7] }, heroes), []);
});

test('malformed imported data is rejected and small personal samples are labelled', () => {
  assert.deepEqual(publicStats({ heroes: [{ hero_id: 2, games: -1, win: 5 }, { heroId: 2, games: 5, wins: 6 }] }), []);
  const result = recommend({ heroPool: [2], stats: { heroes: [{ hero_id: 2, games: 2, win: 2 }] } }, heroes)[0];
  assert.equal(result.evidence.personal.kind, 'imported');
  assert.equal(result.evidence.personal.games, 2);
  assert.equal(result.evidence.personal.small, true);
  // The record is shown once, on the card's own line, not repeated as a reason.
  assert.ok(![...result.reasons, ...result.cautions].some(note => /^You:|personal sample/.test(note)));
});

test('prompt carries evidence for every allowed hero, source times and unknown patch', () => {
  const state = {
    heroPool: [1,2,5], allies: [1], enemies: [3], banned: [2], role: '5',
    stats: { source: 'OpenDota', sourceUrl: 'https://api.opendota.com/players/123/heroes', retrievedAt: '2026-10-16T10:00:00Z', heroes: [{ hero_id: 5, games: 80, win: 45 }] },
  };
  const prompt = buildPrompt(state, heroes);
  const payload = JSON.parse(prompt.split('DRAFT DATA (JSON):\n\n')[1]);
  assert.deepEqual(payload.allowedCandidates.map(hero => hero.id), [5]);
  assert.deepEqual(payload.candidateEvidence.map(item => item.id), [5]);
  assert.deepEqual(payload.candidateEvidence[0].me.slice(0, 3), [45, 35, 'imported history']);
  assert.match(payload.method.columns.me, /wins.*losses/);
  assert.equal(payload.requestedPosition, 'Hard support · position 5');
  assert.match(payload.patch, /Unknown/);
  assert.match(payload.patchStatistics, /No patch statistics/);
  assert.equal(payload.myRecordSource.retrievedAt, state.stats.retrievedAt);
  assert.match(prompt, /NOT a win probability/);
  assert.match(prompt, /Never recommend a hero already picked/);
  assert.ok(!/score|out of 100/i.test(prompt), 'no invented scoring scale');
});

test('the brief names the rank from OpenDota unless the player typed one', () => {
  const state = { heroPool: [2], stats: { player: { accountId: '1234567', rankTier: 51 } } };
  const payload = JSON.parse(buildPrompt(state, heroes).split('DRAFT DATA (JSON):\n\n')[1]);
  assert.equal(payload.rank, 'Legend 1 (OpenDota profile)');
  assert.match(payload.myRecordSource, /No personal match history/);
  assert.equal(JSON.stringify(payload).includes('1234567'), false);
  const typed = JSON.parse(buildPrompt({ ...state, rank: 'Ancient' }, heroes).split('DRAFT DATA (JSON):\n\n')[1]);
  assert.equal(typed.rank, 'Ancient');
});

test('normalization is deterministic, handles unknown IDs and preserves user patch', () => {
  const state = { heroPool: ['2',2,{},null,Infinity,99999], allies: [99999], role: 'bad', patch: '7.xx', comfort: { 2: 9 } };
  const normalized = normalizeDraft(state, heroes);
  assert.deepEqual(normalized.eligible, [2]);
  assert.equal(normalized.comfort[2], 3);
  assert.equal(normalized.role, 'any');
  assert.equal(normalized.patch, '7.xx');
  assert.deepEqual(recommend(state, heroes), recommend(state, heroes));
  assert.deepEqual(recommend(state, heroes, 0), []);
});

test('bundled data is complete, unique, and names every hero', () => {
  assert.ok(heroes.length >= 128);
  assert.ok(heroes.some(hero => hero.id === 150 && hero.localized_name === 'Bex'));
  assert.equal(new Set(heroes.map(hero => hero.id)).size, heroes.length);
  assert.ok(heroes.every(hero => hero.localized_name && hero.name && hero.roles && hero.img));
  assert.ok(heroes.some(hero => hero.id === 145 && hero.localized_name === 'Kez'));
  assert.ok(heroes.some(hero => hero.id === 155 && hero.localized_name === 'Largo'));
});

test('patch meta observes the position pool, sample minimum, patch override, picks and bans', () => {
  const { recommendMeta } = require('../core/engine.cjs');
  const state = { heroPool: [2, 5, 7, 8, 12, 26, 31], role: '5', rolePools: { 5: [2, 5, 7, 8, 26, 31] },
    enemies: [7], banned: [26], stats: { patch: { name: '7.42a' }, meta: { patch: '7.42a', heroes: [
      { heroId: 2, wins: 12, games: 19 }, { heroId: 5, wins: 154, games: 250 },
      { heroId: 7, wins: 154, games: 250 }, { heroId: 8, wins: 15, games: 24 },
      { heroId: 12, wins: 600, games: 900 }, { heroId: 26, wins: 20, games: 25 },
      { heroId: 31, wins: 66, games: 120 },
    ] }, history: { accountId: '1234567', heroes: [{ heroId: 5, games: 40, wins: 26 }] } } };
  assert.deepEqual(recommendMeta(state, heroes).map(row => row.heroId), [5, 31, 8]);
  assert.deepEqual(recommendMeta({ ...state, patch: '7.42' }, heroes), []);
  const fit = recommend(state, heroes).find(rec => rec.heroId === 5);
  assert.equal(fit.evidence.personal.games, 40);
  assert.equal(fit.evidence.hero.games, 250);
  const payload = JSON.parse(buildPrompt(state, heroes).split('DRAFT DATA (JSON):\n\n')[1]);
  assert.equal(payload.patch, '7.42a');
  assert.deepEqual(payload.candidateEvidence.find(item => item.id === 5).heroWinRate, [61.6, 250]);
  assert.equal(JSON.stringify(payload).includes('1234567'), false);
});

test('opponent history predicts only available picks in unresolved slots and anonymizes the prompt', () => {
  const { draftThreats } = require('../core/engine.cjs');
  const window = (matches, lancer, axe) => ({ matches, heroes: [
    { heroId: 12, games: lancer, wins: 2 }, { heroId: 2, games: axe, wins: 2 },
  ] });
  const foe = { accountId: '41414141', last20: window(20, 14, 3), last50: window(50, 17, 25) };
  const { pairKey } = require('../core/opponents.cjs');
  const meta = { patch: '7.42a', heroes: [2, 7, 12, 44].map(heroId => ({ heroId, games: 2000, wins: 1000 })),
    matchups: { [pairKey(7, 12)]: { games: 300, wins: 200 } } };
  const state = { heroPool: [7, 44], opponents: [null, foe], stats: { meta } };
  assert.deepEqual(draftThreats(state, heroes).map(row => row.heroId), [12, 2]);
  assert.deepEqual(draftThreats({ ...state, banned: [12], allies: [2] }, heroes), []);
  assert.deepEqual(draftThreats({ ...state, enemies: [26], opponents: [{ ...foe, confirmedHeroId: 26 }] }, heroes), []);
  assert.ok(recommend(state, heroes).find(row => row.heroId === 7).counterNotes?.some(note => note.includes('Phantom Lancer')));
  const prompt = buildPrompt(state, heroes);
  const data = JSON.parse(prompt.split('DRAFT DATA (JSON):\n\n')[1]);
  assert.equal(data.opponentHistory[0].slot, 2);
  assert.equal(data.opponentHistory[0].last20.matches, 20);
  assert.equal(data.opponentHistory[0].last50.matches, 50);
  assert.ok(!prompt.includes(foe.accountId));
});

test('same-patch head-to-head results change counter-pick ranking when a foe is confirmed', () => {
  const { pairKey } = require('../core/opponents.cjs');
  const meta = { patch: '7.42a', heroes: [7, 12, 44].map(heroId => ({ heroId, games: 200, wins: 100 })),
    matchups: { [pairKey(7, 12)]: { games: 100, wins: 20 }, [pairKey(44, 12)]: { games: 100, wins: 20 } } };
  const state = { heroPool: [7, 44], enemies: [12], stats: { meta } };
  assert.equal(recommend(state, heroes)[0].heroId, 44);
  assert.equal(recommend(state, heroes)[0].evidence.vs[0].wins, 80);
  assert.equal(recommend({ ...state, patch: '7.42' }, heroes)[0].heroId, 7);
});

test('pair records are pulled toward the rate the two heroes predict, then summed with synergy', () => {
  const { pairKey } = require('../core/opponents.cjs');
  const rows = { 5: [1100, 2000], 7: [1000, 2000], 12: [900, 2000], 26: [1000, 2000] };
  const meta = { patch: '7.42a', heroes: Object.entries(rows).map(([heroId, [wins, games]]) => ({ heroId: Number(heroId), wins, games })),
    matchups: { [pairKey(7, 12)]: { games: 400, wins: 260 } }, synergy: { [pairKey(5, 7)]: { games: 400, wins: 240 } } };
  const [shaker] = recommend({ heroPool: [7], allies: [5], enemies: [12], stats: { meta } }, heroes);
  const vs = shaker.evidence.vs[0];
  // Earthshaker 50% vs Phantom Lancer 45% (45.8% after the hero pull): 54.2% expected; 65% observed over 400 games.
  assert.equal(vs.expected, 54.2);
  assert.equal(vs.rate, 65);
  assert.ok(vs.delta > 4 && vs.delta < 5.5, `delta ${vs.delta}`);
  assert.equal(shaker.evidence.with[0].heroId, 5);
  assert.ok(shaker.evidence.with[0].delta > 0);
  assert.equal(shaker.edge, Math.round((vs.delta + shaker.evidence.with[0].delta) * 10) / 10);
  // Below the minimum sample the pair is reported as unmeasured.
  const small = { ...meta, matchups: { [pairKey(7, 12)]: { games: 19, wins: 19 } } };
  const [unmeasured] = recommend({ heroPool: [7], enemies: [12], stats: { meta: small } }, heroes);
  assert.deepEqual(unmeasured.evidence.vs, []);
  assert.match(unmeasured.cautions.join(' '), /No measured games yet vs Phantom Lancer/);
});

test('your record counts against the hero rate and your overall level, with auto comfort from yearly games', () => {
  const totals = { accountId: '1', heroes: [{ heroId: 29, games: 38, wins: 21 }, { heroId: 2, games: 60, wins: 24 }, { heroId: 7, games: 3, wins: 2 }] };
  const meta = { patch: '7.42a', heroes: [{ heroId: 29, games: 4000, wins: 2000 }, { heroId: 2, games: 4000, wins: 2000 }, { heroId: 7, games: 4000, wins: 2000 }] };
  const result = recommend({ heroPool: [2, 7, 29], stats: { meta, heroTotals: totals } }, heroes, 10);
  const tide = result.find(row => row.heroId === 29);
  assert.equal(tide.evidence.personal.period, 'last year');
  assert.ok(tide.evidence.personal.delta > 0);
  assert.deepEqual([tide.evidence.comfort.level, tide.evidence.comfort.source], [3, 'auto']);
  assert.ok(result.find(row => row.heroId === 2).evidence.personal.delta < 0);
  assert.deepEqual(result.find(row => row.heroId === 7).evidence.comfort.level, 1);
  assert.equal(result[0].heroId, 29);
  // A manual level replaces the automatic one.
  const manual = recommend({ heroPool: [29], comfort: { 29: 1 }, stats: { meta, heroTotals: totals } }, heroes)[0];
  assert.deepEqual([manual.evidence.comfort.level, manual.evidence.comfort.source], [1, 'manual']);
});

test('without a position group, off-position heroes sort last and are flagged in the brief', () => {
  const state = { heroPool: [1, 5], role: '5' };
  assert.deepEqual(recommend(state, heroes).map(row => [row.heroId, row.fits]), [[5, true], [1, false]]);
  const payload = JSON.parse(buildPrompt(state, heroes).split('DRAFT DATA (JSON):\n\n')[1]);
  assert.equal(payload.candidateEvidence.find(item => item.id === 1).offPosition, true);
  assert.equal(payload.candidateEvidence.find(item => item.id === 5).offPosition, undefined);
});

test('the Any-position brief lists the positions each hero is grouped under', () => {
  const state = { heroPool: [1, 5, 7], rolePools: { 1: [1], 4: [5, 7], 5: [5] }, role: 'any' };
  const payload = JSON.parse(buildPrompt(state, heroes).split('DRAFT DATA (JSON):\n\n')[1]);
  assert.deepEqual(payload.candidateEvidence.find(item => item.id === 5).myPositions, [4, 5]);
  assert.match(payload.positionPoolRule, /Any position/);
});

const briefOf = prompt => JSON.parse(prompt.split('DRAFT DATA (JSON):\n\n')[1]);

test('open counters list the available heroes that beat a candidate, most picked first, without changing the sum', () => {
  const { pairKey } = require('../core/opponents.cjs');
  const meta = { patch: '7.42a', matches: 10000, heroes: [
    { heroId: 7, games: 2000, wins: 1000 }, { heroId: 12, games: 3000, wins: 1500 },
    { heroId: 44, games: 500, wins: 250 }, { heroId: 2, games: 2000, wins: 1000 },
  ], matchups: { [pairKey(7, 12)]: { games: 400, wins: 120 }, [pairKey(7, 44)]: { games: 400, wins: 100 }, [pairKey(2, 7)]: { games: 400, wins: 200 } } };
  const state = { heroPool: [7], stats: { meta } };
  const [shaker] = recommend(state, heroes);
  // Phantom Lancer: −10 points in 30% of matches outranks Phantom Assassin: −12.5 in 5%.
  assert.deepEqual(shaker.evidence.counters, [
    { heroId: 12, games: 400, delta: -10, pickRate: 30 }, { heroId: 44, games: 400, delta: -12.5, pickRate: 5 }]);
  assert.equal(shaker.edge, 0);
  assert.deepEqual(recommend({ ...state, banned: [12] }, heroes)[0].evidence.counters.map(row => row.heroId), [44]);
  const early = briefOf(buildPrompt(state, heroes));
  assert.deepEqual(early.pickOrder.openEnemySlots, 5);
  assert.match(early.pickOrder.note, /Most enemy slots are still open/);
  assert.deepEqual(early.candidateEvidence[0].counters, [['Phantom Lancer', 400, -10, 30], ['Phantom Assassin', 400, -12.5, 5]]);
  assert.ok(early.method.columns.counters);
  // A complete enemy team leaves nothing to counter-pick.
  const last = briefOf(buildPrompt({ ...state, enemies: [12, 2, 44, 3, 4] }, heroes));
  assert.match(last.pickOrder.note, /enemy team is complete/);
  assert.equal(last.candidateEvidence[0].counters, undefined);
});

test('teammates’ hovers count as possible allies at half weight and flag the hovered candidate', () => {
  const { pairKey } = require('../core/opponents.cjs');
  const meta = { patch: '7.42a', matches: 10000, heroes: [7, 5, 26].map(heroId => ({ heroId, games: 2000, wins: 1000 })),
    synergy: { [pairKey(5, 7)]: { games: 400, wins: 280 } } };
  const state = { heroPool: [7, 26], prePicks: [{ heroId: 5, slot: 2 }, { heroId: 26, slot: 3 }], stats: { meta } };
  const result = recommend(state, heroes, 10);
  const shaker = result.find(row => row.heroId === 7);
  assert.deepEqual(shaker.evidence.hovered, [{ heroId: 5, slot: 2, games: 400, rate: 70, delta: 10 }]);
  assert.equal(shaker.edge, 5);
  assert.match(shaker.reasons.join(' '), /Crystal Maiden \(hovered by a teammate\)/);
  const lion = result.find(row => row.heroId === 26);
  assert.match(lion.cautions[0], /A teammate is hovering Lion \(slot 4\)/);
  // Once Crystal Maiden is locked, the same record counts in full as an ally.
  const locked = recommend({ ...state, allies: [5] }, heroes, 10).find(row => row.heroId === 7);
  assert.deepEqual(locked.evidence.hovered, []);
  assert.equal(locked.evidence.with[0].delta, 10);
  const brief = briefOf(buildPrompt(state, heroes));
  assert.deepEqual(brief.teammatesHovering, [{ id: 5, name: 'Crystal Maiden', slot: 3 }, { id: 26, name: 'Lion', slot: 4 }]);
  assert.equal(brief.candidateEvidence.find(item => item.id === 26).hoveredByTeammate, true);
  assert.deepEqual(brief.candidateEvidence.find(item => item.id === 7).withHovered, [['Crystal Maiden', 400, 10]]);
});

test('your record against each confirmed enemy is shown but never summed', () => {
  const meta = { patch: '7.42a', matches: 10000, heroes: [7, 12].map(heroId => ({ heroId, games: 2000, wins: 1000 })) };
  const vsRecords = { 12: { heroes: [{ heroId: 7, games: 5, wins: 4 }, { heroId: 2, games: 3, wins: 0 }], overall: { games: 20, wins: 9 } } };
  const base = { heroPool: [7], enemies: [12], stats: { meta } };
  const [plain] = recommend(base, heroes);
  const [known] = recommend({ ...base, stats: { meta, vsRecords } }, heroes);
  assert.deepEqual(known.evidence.meVs, [{ heroId: 12, games: 5, wins: 4 }]);
  assert.equal(known.edge, plain.edge);
  const brief = briefOf(buildPrompt({ ...base, stats: { meta, vsRecords } }, heroes));
  assert.deepEqual(brief.candidateEvidence[0].meVs, [['Phantom Lancer', 4, 1]]);
  assert.deepEqual(brief.myRecordAgainstEnemies, [['Phantom Lancer', 9, 11]]);
  assert.ok(brief.method.columns.meVs && brief.method.columns.myRecordAgainstEnemies);
  // Records for heroes that are not confirmed enemies are ignored.
  assert.deepEqual(recommend({ ...base, enemies: [], stats: { meta, vsRecords } }, heroes)[0].evidence.meVs, []);
});

test('a full team or a locked hero ends the shortlist; the lane plan names your likely lane', () => {
  const { lanePlan } = require('../core/engine.cjs');
  const { pairKey } = require('../core/opponents.cjs');
  const full = { heroPool: [7, 29], allies: [1, 2, 3, 4, 6] };
  assert.deepEqual(recommend(full, heroes), []);
  assert.deepEqual(normalizeDraft(full, heroes).eligible, []);
  const meta = { patch: '7.42a', matches: 10000, heroes: [29, 26, 8, 5, 11].map(heroId => ({ heroId, games: 2000, wins: 1000 })),
    matchups: { [pairKey(8, 29)]: { games: 400, wins: 160 } }, synergy: { [pairKey(26, 29)]: { games: 400, wins: 240 } } };
  const state = { heroPool: [29], role: '3', allies: [29, 26], enemies: [8, 5, 11], myHero: 29, stats: { meta } };
  const plan = lanePlan(state, heroes);
  assert.deepEqual([plan.position, plan.lane, plan.positionBasis], ['3', 'Off lane', 'selected']);
  // Juggernaut is the carry; Crystal Maiden may be the 5 rather than the 4.
  assert.deepEqual(plan.opponents.map(row => [row.heroId, row.sure]), [[8, true], [5, false]]);
  assert.deepEqual([plan.opponents[0].vs.rate, plan.opponents[0].vs.delta], [60, 5]);
  assert.equal(plan.partner.heroId, 26);
  assert.ok(plan.partner.with.delta > 0);
  assert.deepEqual(plan.others.map(row => row.heroId), [11]);
  assert.equal(lanePlan({ ...state, myHero: 8 }, heroes), null, 'only one of your team’s picks can be yours');
  const prompt = buildPrompt(state, heroes);
  assert.match(prompt, /^I have locked Tidehunter/);
  const brief = briefOf(prompt);
  assert.equal(brief.myHero.position, '3 · Offlane');
  assert.deepEqual(brief.likelyLaneOpponents, ['Juggernaut', 'Crystal Maiden (maybe)']);
  assert.equal(brief.likelyLanePartner, 'Lion');
  assert.equal(brief.candidateEvidence, undefined);
  assert.deepEqual(brief.myEvidence.vs[0].slice(0, 3), ['Juggernaut', 60, 400]);
});

test('the ban helper ranks your ban list with the heroes that cost your position heroes most', () => {
  const { recommendBans } = require('../core/engine.cjs');
  const { pairKey } = require('../core/opponents.cjs');
  const meta = { patch: '7.42a', matches: 10000, heroes: [
    { heroId: 93, games: 2000, wins: 1060 }, { heroId: 12, games: 3000, wins: 1500 }, { heroId: 44, games: 500, wins: 250 },
    { heroId: 29, games: 2000, wins: 1000 }, { heroId: 7, games: 2000, wins: 1000 },
  ], matchups: { [pairKey(29, 93)]: { games: 400, wins: 160 }, [pairKey(12, 29)]: { games: 400, wins: 200 } } };
  const state = { heroPool: [29, 7], rolePools: { 3: [29] }, role: '3', banList: [93, 44], stats: { meta } };
  const bans = recommendBans(state, heroes);
  assert.deepEqual(bans.map(row => [row.heroId, row.fromList]), [[93, true], [12, false], [44, true]]);
  // Slark: 53% (52.5% after the pull) in 20% of matches, and 3.75 points worse for Tidehunter than expected.
  assert.deepEqual([bans[0].pickRate, bans[0].rate, bans[0].worst[0].heroId], [20, 53, 29]);
  assert.ok(Math.abs(bans[0].threat - 3.75) < 0.1, `threat ${bans[0].threat}`);
  assert.ok(bans[0].cost > bans[1].cost);
  assert.ok(bans.every(row => row.fromList || !state.heroPool.includes(row.heroId)), 'never suggests banning your own heroes');
  assert.ok(!recommendBans({ ...state, banned: [93] }, heroes).some(row => row.heroId === 93));
  assert.ok(!recommendBans({ ...state, enemies: [12] }, heroes).some(row => row.heroId === 12));
  assert.deepEqual(recommendBans({ ...state, stats: {} }, heroes), []);
});

test('the ban helper never suggests a hero you play, even outside your pool', () => {
  const { recommendBans } = require('../core/engine.cjs');
  const meta = { patch: '7.42a', matches: 10000, heroes: [31, 29, 102].map(heroId => ({ heroId, games: 2000, wins: 1100 })) };
  const totals = { accountId: '1', heroes: [{ heroId: 31, games: 18, wins: 12 }, { heroId: 102, games: 3, wins: 1 }] };
  const rows = recommendBans({ heroPool: [29], stats: { meta, heroTotals: totals } }, heroes);
  assert.deepEqual(rows.map(row => row.heroId), [102], 'Lich (18 games last year) is yours; Abaddon (3) is not');
  assert.deepEqual(recommendBans({ heroPool: [29], banList: [31], stats: { meta, heroTotals: totals } }, heroes).map(row => row.heroId).sort(), [102, 31]);
});
