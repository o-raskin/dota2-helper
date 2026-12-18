'use strict';

const { distribution, MIN_GAMES } = require('./timings.cjs');

const THREATS = ['invis_sword', 'silver_edge', 'glimmer_cape', 'orchid', 'bloodthorn',
  'butterfly', 'ghost', 'ethereal_blade', 'aeon_disk', 'wind_waker',
  'heart', 'satanic', 'sheepstick', 'dagon', 'black_king_bar'];
const BOOTS = ['power_treads', 'phase_boots', 'arcane_boots', 'tranquil_boots', 'travel_boots', 'guardian_greaves', 'boots_of_bearing', 'travel_boots_2'];

// Player GSI is a flat slot map. An absent feed must never look like an empty bag.
function readInventory(payload) {
  const items = payload?.items;
  if (!items || typeof items !== 'object' || Array.isArray(items) || items.team2 || items.team3) return null;
  const keys = [];
  let seen = false;
  for (const [slot, detail] of Object.entries(items)) {
    if (!/^(?:slot[0-8]|stash[0-5]|backpack[0-2])$/.test(slot) || typeof detail?.name !== 'string') continue;
    if (slot.startsWith('backpack') && items['slot' + (+slot.at(-1) + 6)]) continue;
    if (/^slot[0-5]$/.test(slot)) seen = true;
    if (/^item_[a-z0-9_]{1,60}$/.test(detail.name) && detail.name !== 'item_empty') keys.push(detail.name.slice(5));
  }
  if (!seen) return null;
  const hero = payload.hero || {};
  const enabled = v => v === true || v === 1 || v === '1';
  if ([hero.aghanims_scepter, hero.has_scepter].some(enabled) && !keys.includes('ultimate_scepter')) keys.push('ultimate_scepter');
  if ([hero.aghanims_shard, hero.has_shard].some(enabled) && !keys.includes('aghanims_shard')) keys.push('aghanims_shard');
  return keys.sort();
}

// Compare recipe variants against a multiset of free parts. A branch or a
// completed subassembly can only be spent once. Equipment in use is indivisible.
function recipe(shop, key, bag, depth = 0) {
  const item = shop[key];
  if (!item || depth > 8) return null;
  const index = bag.indexOf(key);
  if (index >= 0) return { left: bag.toSpliced(index, 1), missing: [], cost: 0 };
  if (!item.recipes) return { left: bag, missing: [key], cost: item.cost };
  let best = null;
  for (const parts of item.recipes) {
    let result = { left: bag, missing: [], cost: 0 };
    for (const part of parts) {
      const plan = recipe(shop, part, result.left, depth + 1);
      if (!plan) { result = null; break; }
      result.left = plan.left;
      result.missing.push(...plan.missing);
      result.cost += plan.cost;
    }
    if (result && (!best || result.cost < best.cost)) best = result;
  }
  return best;
}

// Also avoid buying a lower tier of an item that has already been upgraded.
function coveredItems(shop, bag) {
  const covered = new Set();
  function visit(key) {
    if (covered.has(key)) return;
    covered.add(key);
    const options = shop[key]?.recipes;
    if (options) for (const part of options[0]) if (options.every(parts => parts.includes(part))) visit(part);
  }
  bag.forEach(visit);
  return covered;
}

function incompatibleBoots(key, bag) {
  if (!BOOTS.includes(key) || !bag.some(k => BOOTS.includes(k))) return false;
  const upgrades = { guardian_greaves: 'arcane_boots', boots_of_bearing: 'tranquil_boots', travel_boots_2: 'travel_boots' };
  return !bag.includes(upgrades[key]);
}

// These are situational rules, never claimed as historical success rates.
// Give cheap detection its own priority and account for answers already owned.
function answerToThreats(hero, role, enemies, covered, pool, shop, bag) {
  const support = ['4','5'].includes(role) || (role === 'any' && hero.roles?.includes('Support'));
  const attacks = !support && (role === '1' || hero.roles?.includes('Carry') || bag.includes('power_treads') ||
    ['mask_of_madness','maelstrom','echo_sabre','bfury','desolator'].some(k => covered.has(k)));
  const rules = [
    ['detect', ['invis_sword','silver_edge','glimmer_cape'], ['dust'], ['gem']],
    ['silence', ['orchid','bloodthorn'], support ? ['cyclone','lotus_orb'] : ['black_king_bar','manta','cyclone'],
      ['black_king_bar','manta','cyclone','lotus_orb','satanic','disperser','guardian_greaves']],
    ['accuracy', ['butterfly'], attacks ? ['monkey_king_bar'] : []],
    ['purge', ['ghost','ethereal_blade','aeon_disk','wind_waker'], attacks ? ['nullifier'] : []],
    ['healing', ['heart','satanic'], attacks ? ['skadi'] : ['spirit_vessel'], ['skadi','spirit_vessel']],
    ['hex', ['sheepstick'], support ? ['aeon_disk'] : ['sphere','black_king_bar'], ['sphere','black_king_bar','aeon_disk']],
    ['magic', ['dagon'], support ? ['glimmer_cape','pipe'] : ['black_king_bar','pipe'], ['pipe','glimmer_cape','black_king_bar','shroud','eternal_shroud']],
    ['pierce', ['black_king_bar'], attacks && hero.attack_type === 'Melee' ? ['abyssal_blade'] : []],
  ];
  for (const [reason, threats, options, extra = []] of rules) {
    const enemy = threats.find(key => enemies.includes(key));
    if (!enemy || !options.length || [...options, ...extra].some(key => covered.has(key))) continue;
    // Prefer a suitable item already being assembled, then a common hero build.
    const candidates = options.map(key => {
      const cost = recipe(shop, key, bag)?.cost;
      return cost && { key, score: (1 - cost / shop[key].cost) + (pool.has(key) ? .25 : 0) };
    }).filter(Boolean);
    const key = candidates.sort((a, b) => b.score - a.score)[0]?.key;
    if (key) return { key, reason, enemy };
  }
  return null;
}

function planItems({ group, shop, hero, role, inventory, enemies = [], seconds, gold = null, minimum = MIN_GAMES }) {
  if (!shop || !group || !Array.isArray(inventory)) return null;
  const paths = group.paths || [];
  const candidates = new Map(group.items.filter(i => shop[i.key]).map(item => [item.key, item]));
  const steps = [];
  let bag = inventory.slice();
  let covered = coveredItems(shop, bag);
  const answer = answerToThreats(hero, role, enemies, covered, candidates, shop, bag);
  const add = (key, evidence) => {
    const cost = recipe(shop, key, bag);
    if (!cost?.cost || covered.has(key)) return false;
    const next = cost.missing[0];
    steps.push({ key, ...evidence, cost: cost.cost, next, price: shop[next].cost, keep: cost.left,
      need: Number.isInteger(gold) ? Math.max(0, shop[next].cost - gold) : null });
    bag = [...cost.left, key];
    covered = coveredItems(shop, bag);
    return true;
  };
  if (answer) add(answer.key, { reason: answer.reason, enemy: answer.enemy });

  // For each game, begin after the player's latest matching completed purchase.
  // Only use the subset with that equipment when enough games match.
  const anchors = [...new Set(bag.filter(key => candidates.has(key) && shop[key].cost >= 1000))];
  let routes = paths.map(path => {
    const keys = path.map(([key]) => key);
    const cursor = keys.findLastIndex(key => anchors.includes(key));
    return { path: path.slice(cursor + 1), matched: anchors.filter(key => keys.includes(key)).length };
  });
  let anchored = false;
  for (let i = anchors.length; i > 0; i--) {
    const similar = routes.filter(route => route.matched >= i);
    if (similar.length >= minimum) { routes = similar; anchored = true; break; }
  }
  // Vote on the next eligible purchase once per game. Subsequent steps must
  // follow the winning branch, never a combination of unrelated medians.
  while (steps.length < 3 && routes.length >= minimum) {
    const eligible = new Map();
    for (const [key, item] of candidates) {
      if (covered.has(key) || incompatibleBoots(key, bag)) continue;
      const cost = recipe(shop, key, bag);
      if (!cost?.cost) continue;
      const committed = 1 - cost.cost / shop[key].cost;
      const grace = shop[key].cost >= 2000 ? 420 : 150;
      if (item.high + grace < seconds && committed < .4) continue;
      // A player ahead of the clock can already have the previous purchases.
      if (item.median > seconds + 900 && committed < .4 && !anchored && !steps.length) continue;
      eligible.set(key, { item, committed });
    }
    const votes = new Map();
    for (const { path } of routes) {
      const i = path.findIndex(([k]) => eligible.has(k));
      if (i < 0) continue;
      const [key, time] = path[i];
      if (!votes.has(key)) votes.set(key, []);
      votes.get(key).push({ path: path.slice(i + 1), time });
    }
    let best;
    for (const [key, supporters] of votes) {
      if (supporters.length < 3) continue;
      const { item, committed } = eligible.get(key);
      const score = supporters.length / routes.length + committed * .85;
      if (!best || score > best.score || (score === best.score && item.median < best.item.median)) {
        best = { score, item, supporters };
      }
    }
    if (!best) break;
    const { item, supporters } = best;
    const median = supporters.length >= minimum ? distribution(supporters.map(r => r.time)).median : null;
    const time = steps.some(step => step.median > median) ? null : median;
    if (!add(item.key, { reason: 'history', votes: supporters.length, games: routes.length, median: time })) break;
    routes = supporters;
  }
  return steps;
}

module.exports = { readInventory, planItems, recipe, THREATS };
