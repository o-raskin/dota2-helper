'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const heroes = require('../data/heroes.json');
const { DEFAULT_STATE, cleanState, stateFromLayout, applyHeroRoles } = require('../electron/state.cjs');
const { poolInsights } = require('../core/insights.cjs');
const { recommend } = require('../core/engine.cjs');

// The shape of a real grid: role categories plus cosmetic and ban categories.
const LAYOUT = { id: 'grid', name: 'My pool', groups: [
  { name: 'HARD LINE', heroIds: [2, 28] }, { name: 'HARD SUPPORT', heroIds: [5, 26] },
  { name: 'ARCANA', heroIds: [29, 14, 5] }, { name: 'Persona', heroIds: [1, 5] }, { name: 'BANS', heroIds: [93] },
] };

test('each category can be a position, pool only, a ban list, or ignored, and the choice is remembered', () => {
  const defaults = cleanState(stateFromLayout(DEFAULT_STATE, LAYOUT), heroes);
  assert.deepEqual(defaults.categoryRoles, { 'HARD LINE': '3', 'HARD SUPPORT': '5', ARCANA: 'pool', Persona: 'pool', BANS: 'bans' });
  assert.ok(defaults.heroPool.includes(29) && !defaults.heroPool.includes(93));
  // A ban list feeds the ban helper and never joins the pool or the current draft.
  assert.deepEqual(defaults.banList, [93]);
  assert.deepEqual(defaults.banned, []);
  const ignored = cleanState(stateFromLayout(defaults, LAYOUT, { categoryRoles: { ...defaults.categoryRoles, BANS: 'ignore' } }), heroes);
  assert.deepEqual(ignored.banList, []);
  const mapped = cleanState(stateFromLayout(defaults, LAYOUT, { categoryRoles: { ...defaults.categoryRoles, ARCANA: 'ignore', Persona: '1' } }), heroes);
  assert.deepEqual(mapped.heroPool.sort((a, b) => a - b), [1, 2, 5, 26, 28]);
  assert.deepEqual(mapped.rolePools, { 1: [1, 5], 3: [2, 28], 5: [5, 26] });
  // A later re-import without a selection reuses the saved mapping.
  const again = cleanState(stateFromLayout(mapped, LAYOUT), heroes);
  assert.deepEqual(again.rolePools, mapped.rolePools);
  assert.deepEqual(cleanState({ categoryRoles: { A: 'admin', B: '3' } }, heroes).categoryRoles, { B: '3' });
});

test('single-hero positions join the pool, replace group positions and survive a re-import', () => {
  const base = cleanState(stateFromLayout(DEFAULT_STATE, LAYOUT), heroes);
  const tide = cleanState(applyHeroRoles(base, { 29: ['3'] }), heroes);
  assert.ok(tide.rolePools['3'].includes(29));
  assert.deepEqual(tide.heroRoles, { 29: ['3'] });
  const lich = cleanState(applyHeroRoles(tide, { 31: ['5'], 5: ['4'] }), heroes);
  assert.ok(lich.heroPool.includes(31) && lich.rolePools['5'].includes(31));
  assert.ok(!lich.rolePools['5'].includes(5) && lich.rolePools['4'].includes(5), 'Crystal Maiden moved to position 4 only');
  const reimported = cleanState(stateFromLayout(lich, LAYOUT), heroes);
  assert.ok(reimported.rolePools['3'].includes(29) && reimported.rolePools['5'].includes(31));
  assert.ok(!reimported.rolePools['5'].includes(5));
  assert.deepEqual(recommend({ ...reimported, role: '3' }, heroes, 10).map(row => row.heroId).sort((a, b) => a - b), [2, 28, 29]);
  // Removing a hero from the pool forgets its explicit positions.
  const removed = cleanState({ ...reimported, heroPool: reimported.heroPool.filter(id => id !== 29) }, heroes);
  assert.equal(removed.heroRoles[29], undefined);
});

test('ranked games suggest pool and position fixes, which can be dismissed', () => {
  const state = cleanState(stateFromLayout(DEFAULT_STATE, LAYOUT), heroes);
  const heroTotals = { heroes: [
    { heroId: 30, games: 74, wins: 33 }, { heroId: 29, games: 38, wins: 21 }, { heroId: 31, games: 18, wins: 12 },
    { heroId: 2, games: 30, wins: 15 }, { heroId: 41, games: 4, wins: 1 }, { heroId: 14, games: 3, wins: 1 },
  ] };
  const insights = poolInsights({ state, heroes, heroTotals });
  assert.deepEqual(insights.map(item => item.key), ['add-pool:30', 'add-role:29', 'add-pool:31']);
  assert.deepEqual(insights.find(item => item.heroId === 29).positions, ['3']);
  assert.match(insights.find(item => item.heroId === 29).text, /Tidehunter: 38 ranked games in the last year, 21 wins/);
  const dismissed = poolInsights({ state: { ...state, dismissedInsights: ['add-pool:30'] }, heroes, heroTotals });
  assert.deepEqual(dismissed.map(item => item.key), ['add-role:29', 'add-pool:31']);
  const fixed = cleanState(applyHeroRoles(state, { 29: ['3'] }), heroes);
  assert.ok(!poolInsights({ state: fixed, heroes, heroTotals }).some(item => item.heroId === 29));
  assert.deepEqual(poolInsights({ state, heroes, heroTotals: null }), []);
  assert.deepEqual(cleanState({ dismissedInsights: ['add-pool:30', 'bad key', 5] }, heroes).dismissedInsights, ['add-pool:30']);
});

test('older settings turn an ignored BANS category into the ban list once, and your hero must be an ally', () => {
  const { migrateBanList } = require('../electron/state.cjs');
  const old = cleanState({ ...DEFAULT_STATE, categoryRoles: { BANS: 'ignore', ARCANA: 'ignore' }, heroPool: [2] }, heroes);
  const migrated = cleanState(migrateBanList(old, LAYOUT), heroes);
  assert.deepEqual(migrated.banList, [93]);
  assert.deepEqual([migrated.categoryRoles.BANS, migrated.categoryRoles.ARCANA], ['bans', 'ignore']);
  assert.ok(!migrated.heroPool.includes(93));
  assert.equal(cleanState({ allies: [1], myHero: 2 }, heroes).myHero, null);
  assert.equal(cleanState({ allies: [1], myHero: 1 }, heroes).myHero, 1);
});
