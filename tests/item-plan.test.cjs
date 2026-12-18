'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readInventory, recipe, planItems, THREATS } = require('../core/item-plan.cjs');
const { buildTimings } = require('../core/timings.cjs');
const { createTimingFeed, createTimingReports, timingCard } = require('../electron/timings.cjs');
const { shopForPatch } = require('../electron/shop.cjs');
const { patch, shop } = require('../data/shop.json');

const hero = { id: 97, localized_name: 'Magnus', attack_type: 'Melee', roles: ['Initiator'] };
const path = (...pairs) => pairs.map(([key, time]) => ({ key, time }));
const games = (...batches) => batches.flatMap(([count, purchases]) => Array(count).fill(purchases))
  .map((purchase_log, i) => ({ hero_id: 97, match_id: 1000 + i, start_time: 1000, duration: 2700,
    times: [600], lh_t: [58], gold_t: [4000], xp_t: [5100], lane_role: 3, partners: 1, partner_lh: 10, purchase_log }));
const a = path(['black_king_bar', 1100], ['blink', 550], ['ultimate_scepter', 1800]);
const b = path(['manta', 700], ['butterfly', 1350], ['ultimate_scepter', 1700]);
const report = buildTimings(games([10, a], [9, b]), 97, 999);
const group = report.groups['3'];
const plan = extra => planItems({ group, hero, shop, role: '3', seconds: 500, inventory: [], ...extra });
const keys = plans => plans.map(p => p.key);

test('flat player slots include backpack and stash once and distinguish empty from unavailable', () => {
  for (const items of [undefined, {}, { team2: {} }, { stash0: { name: 'item_blink' } }, { slot1: {} }]) {
    assert.equal(readInventory({ items }), null);
  }
  assert.deepEqual(readInventory({ items: { slot0: { name: 'empty' } } }), []);
  const items = { slot0: { name: 'item_blink' }, slot1: { name: 'item_ultimate_scepter' },
    slot6: { name: 'item_branches' }, backpack0: { name: 'item_branches' }, backpack1: { name: 'item_branches' },
    stash5: { name: 'item_ogre_axe' }, stash6: { name: 'item_blink' }, slot9: { name: 'item_blink' } };
  assert.deepEqual(readInventory({ items, hero: { aghanims_scepter: true, has_shard: '0' } }),
    ['blink', 'branches', 'branches', 'ogre_axe', 'ultimate_scepter']);
  assert.deepEqual(readInventory({ items: { slot0: { name: 'empty' } }, hero: { has_shard: true, has_scepter: 1 } }),
    ['aghanims_shard','ultimate_scepter']);
  assert.equal(plan({ inventory: null }), null);
  assert.equal(plan({ shop: null }), null);
});

test('the bundled shop balances every recipe, handles alternate parts and consumes repeated parts just once', () => {
  assert.equal(shopForPatch(patch), shop);
  for (const key of THREATS) assert.ok(shop[key], key);
  for (const [key, item] of Object.entries(shop)) {
    assert.equal(recipe(shop, key, []).cost, item.cost, key);
    for (const parts of item.recipes || []) assert.equal(parts.reduce((n, k) => n + shop[k].cost, 0), item.cost);
  }
  const bag = ['robe', 'boots', 'blink'];
  assert.deepEqual(recipe(shop, 'power_treads', bag), { left: ['blink'], missing: ['gloves'], cost: shop.gloves.cost });
  assert.deepEqual(bag, ['robe', 'boots', 'blink']);
  assert.deepEqual(recipe(shop, 'magic_wand', ['magic_stick','branches','recipe_magic_wand']).missing, ['branches']);
  assert.deepEqual(recipe(shop, 'wind_waker', ['cyclone','mystic_staff']).missing, ['recipe_wind_waker']);
});

test('ordering uses one vote per game, stays on the selected branch and measures time within it', () => {
  const steps = plan();
  assert.deepEqual(keys(steps), ['blink','black_king_bar','ultimate_scepter']);
  assert.deepEqual(steps.map(s => [s.votes, s.games, s.median]), [[10,19,550],[10,10,1100],[10,10,1800]]);
  assert.deepEqual(keys(plan({ inventory: ['manta'] })), ['butterfly','ultimate_scepter']);
  assert.deepEqual(keys(plan({ inventory: ['blink','black_king_bar'] })), ['ultimate_scepter']);
  assert.equal(plan({ inventory: ['overwhelming_blink'] }).some(s => s.key === 'blink'), false);
  assert.deepEqual(plan({ seconds: 2600 }), []);
  assert.deepEqual(plan({ group: buildTimings(games([7,a]),97,999).groups.any }), []);
  assert.deepEqual(plan({ group: buildTimings(games([10,a]),97,1001).groups.any }), []);
});

test('boot variants are mutually exclusive and do not count as owning other boots or their abilities', () => {
  const boots = buildTimings(games([12,path(['boots',150],['power_treads',380],['blink',650])]),97,999).groups.any;
  assert.deepEqual(keys(plan({ group: boots, seconds: 100, inventory: ['arcane_boots'] })), ['blink']);
  assert.equal(plan({ inventory: ['power_treads'], enemies: ['orchid'] })[0].reason, 'silence');
  assert.equal(plan({ inventory: ['guardian_greaves'], enemies: ['orchid'] })[0].reason, 'history');
  assert.equal(plan({ inventory: ['arcane_boots'], enemies: ['butterfly'] })[0].reason, 'history');
});

test('the next part and missing gold reflect loose components, current gold and already owned counters', () => {
  const inventory = ['blink','ogre_axe','mithril_hammer','power_treads'];
  const [step] = plan({ inventory, gold: 1250, enemies: ['orchid'] });
  assert.deepEqual([step.key, step.reason, step.enemy, step.next, step.price, step.cost, step.need],
    ['black_king_bar','silence','orchid','recipe_black_king_bar',1450,1450,200]);
  assert.deepEqual(step.keep, ['blink','power_treads']);
  assert.equal(plan({ inventory, gold: 1450 })[0].need, 0);
  assert.equal(plan({ inventory })[0].need, null);
  assert.deepEqual(keys(plan({ inventory: [...step.keep,step.key], enemies: ['orchid'] })), ['ultimate_scepter']);
  assert.equal(plan({ inventory: ['wind_waker'], enemies: ['bloodthorn'] })[0].reason, 'history');
});

test('situational rules account for role, several threats and detection already carried', () => {
  const enemies = ['butterfly','ghost','glimmer_cape'];
  assert.equal(plan({ enemies, role: '1' })[0].key, 'dust');
  assert.equal(plan({ enemies, role: '1', inventory: ['dust'] })[0].key, 'monkey_king_bar');
  assert.equal(plan({ enemies, role: '1', inventory: ['gem','monkey_king_bar'] })[0].key, 'nullifier');
  assert.equal(plan({ enemies, role: '5', inventory: ['gem'] })[0].key, 'blink');
  assert.equal(plan({ enemies: ['black_king_bar'], role: '1' })[0].key, 'abyssal_blade');
  assert.equal(plan({ enemies: ['black_king_bar'], role: '1', hero: { attack_type: 'Ranged' } })[0].key, 'blink');
  const card = timingCard({ ...report, icons: {}, shop }, '5', { ...hero, heroId: 97, seconds: 500,
    inventory: [], enemies: ['orchid'] });
  assert.equal(card.scope, 'any');
  assert.equal(card.plan[0].key, 'cyclone');
});

test('marks stay local to the active match, survive menus, and reject events from an old picker', async () => {
  const reports = createTimingReports({ fetchRows: async () => games([10, a]) });
  const settings = { enabled: true, patch: { name: patch, since: 999 }, role: '3' };
  let card;
  const feed = createTimingFeed({ reports, render: v => { card = v; } });
  const send = (id, activity = 'playing', clock_time = 500) => feed.accept({
    map: { game_state: 'DOTA_GAMERULES_STATE_GAME_IN_PROGRESS', matchid: id, clock_time },
    hero, player: { activity, team_name: 'dire', gold: 50 }, items: { slot0: { name: 'empty' } }
  }, [hero], settings);
  send(123);
  await reports.load(97, settings.patch);
  const first = card.session;
  assert.equal(feed.mark('not_an_item', first, settings), false);
  assert.equal(feed.mark('glimmer_cape', first, settings), true);
  assert.equal(card.plan[0].key, 'dust');
  send(123,'menu');
  assert.equal(card, null);
  send(123);
  await reports.load(97, settings.patch);
  assert.equal(card.plan[0].key, 'dust');
  assert.equal(feed.mark('glimmer_cape', first, settings), true);
  assert.deepEqual(feed.status().enemies, []);
  send(123, 'playing', 3601);
  assert.equal(card.point, undefined);
  assert.equal(feed.mark('orchid', first, settings), true);
  assert.equal(card.plan[0].reason, 'silence');
  send(124, 'playing', 3601);
  assert.notEqual(card.session, first);
  assert.equal(feed.mark('orchid', first, settings), false);
  assert.deepEqual(feed.status().enemies, []);
  feed.accept({ map: { game_state: 'DOTA_GAMERULES_STATE_POST_GAME' } }, [hero], settings);
  assert.equal(card, null);
});
