'use strict';

const PRICES = 'https://api.opendota.com/api/constants/items';
const RECIPES = 'https://www.dota2.com/datafeed/itemlist?language=english';

// Valve has all the alternative recipes (notably Power Treads). The paid
// scroll is implicit in Valve's list, but has a price of its own in OpenDota.
function parseShop(prices, valve) {
  const byId = new Map(valve.map(item => [item.id, item.name?.replace(/^item_/, '')]));
  const recipes = new Map(valve.filter(v => v.name?.startsWith('item_recipe_')).map(v => [v.name.slice(12), v.recipes]));
  const shop = {};
  for (const [key, item] of Object.entries(prices)) {
    if (!/^[a-z][a-z0-9_]{0,60}$/.test(key) || !Number.isInteger(item?.cost) || item.cost < 1 ||
        item.cost > 30000 || typeof item.dname !== 'string' || !item.dname || item.tier) continue;
    shop[key] = { name: item.dname.slice(0, 70), cost: item.cost };
  }
  for (const [key, entry] of Object.entries(shop)) {
    const scroll = 'recipe_' + key;
    const options = recipes.get(key)?.map(row => row.items.map(id => byId.get(id))) || [];
    if (!options.length && prices[key].components?.length) options.push([...prices[key].components]);
    if (!options.length) continue;
    entry.recipes = [];
    for (const parts of options) {
      if (shop[scroll] && !parts.includes(scroll)) parts.push(scroll);
      if (parts.length && parts.length <= 10 && parts.every(part => part !== key && Object.hasOwn(shop, part)) &&
          parts.reduce((sum, part) => sum + shop[part].cost, 0) === entry.cost) entry.recipes.push(parts);
    }
    // Inconsistent feeds: do not quote a misleading component breakdown.
    if (!entry.recipes.length) delete shop[key];
  }
  if (!shop.black_king_bar?.recipes || !shop.power_treads?.recipes || Object.keys(shop).length < 160) throw new Error('Incomplete shop');
  return shop;
}

async function fetchShop() {
  const [prices, items] = await Promise.all([PRICES, RECIPES].map(async url => {
    const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error('Item catalog unavailable');
    return response.json();
  }));
  return parseShop(prices, items.result.data.itemabilities);
}

let cached;
function shopForPatch(patch) {
  const bundled = require('../data/shop.json');
  if (bundled.patch === patch) return bundled.shop;
  if (cached?.patch !== patch || Date.now() >= cached.retry) {
    cached = { patch, retry: Infinity, result: fetchShop().catch(() => {
      if (cached.patch === patch) cached.retry = Date.now() + 60000;
      return null;
    }) };
  }
  return cached.result;
}

module.exports = { parseShop, fetchShop, shopForPatch, PRICES, RECIPES };
