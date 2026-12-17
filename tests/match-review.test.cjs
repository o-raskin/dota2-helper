'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { completedMatches, reviewBrief } = require('../electron/match-review.cjs');
const { cleanState } = require('../electron/state.cjs');
const nameOf = id => ({ 29: 'Tidehunter', 2: 'Axe', 49: 'Dragon Knight' })[id];
const row = { matchId: 75, startTime: 125000, heroId: 29, won: true, kills: 3 };
const log = { matchId: '75', at: new Date(125000000).toISOString(), myHero: 29, result: 'win',
  side: 'dire', role: '3', enemies: [2], allies: [], banned: [], top: [[49, 2.5]] };

test('old settings keep the pick preference while new stages have separate validated defaults', () => {
  const state = cleanState({ codexEffort: 'low', codexPlanEffort: 'invalid', codexReviewEffort: {} });
  assert.deepEqual([state.codexEffort, state.codexPlanEffort, state.codexReviewEffort], ['low','medium','high']);
});

test('only completed games qualify. A recent result and the corresponding log make one review', () => {
  const games = completedMatches([row], [log, { ...log, result: 'unknown', matchId: '76' }, { ...log, result: null, matchId: '77' }]);
  assert.equal(games.length, 1);
  assert.equal(games[0].entry, log);
  assert.equal(completedMatches([row], [{ ...log, myHero: 2 }])[0].entry, null);
  assert.equal(completedMatches([], [log])[0].heroId, 29);
});

test('review projects numeric data and item times only, with gold lead from the player perspective', () => {
  const [game] = completedMatches([row], [log]);
  const details = { match_id: 75, radiant_win: false, chat: ['secret'], radiant_gold_adv: Array(11).fill(1000), players: [
    { hero_id: 29, player_slot: 128, account_id: 555555, personaname: 'secret', kills: 4, purchase_log: [
      { key: 'blink', time: 784 }, { key: 'secret text', time: 0 } ] },
    { hero_id: 2, player_slot: 0, deaths: 5 }, { hero_id: 49, player_slot: 129, stuns: 21 },
  ] };
  const { prompt, detailed, allies, enemies } = reviewBrief(game, details, nameOf);
  assert.deepEqual(allies, [49]);
  assert.deepEqual(enemies, [2]);
  assert.ok(detailed);
  assert.doesNotMatch(prompt, /secret|555555|account_id|personaname|match_id/);
  const { evidence, draft } = JSON.parse(prompt.split('\n').at(-1));
  assert.equal(evidence.teamGoldLeadAtMinute[10], -1000);
  assert.deepEqual(evidence.me.purchases, [{ seconds: 784, item: 'blink' }]);
  assert.deepEqual(evidence.opponents, [{ hero: 'Axe', deaths: 5 }]);
  assert.deepEqual(evidence.teammates, [{ hero: 'Dragon Knight', stuns: 21 }]);
  assert.deepEqual(draft.localShortlistAtPick, ['Dragon Knight']);
});

test('missing or mismatched match details use saved evidence or explicitly report missing data', () => {
  const [game] = completedMatches([row], []);
  assert.equal(reviewBrief(game, { match_id: 45, players: [] }, nameOf).detailed, false);
  assert.deepEqual(reviewBrief({ ...game, entry: log }, null, nameOf).enemies, [2]);
  assert.throws(() => reviewBrief({ ...game, kills: undefined }, null, nameOf), /unavailable/);
});
