'use strict';

// STRATZ statistics for one rank bracket, read with the player's own API token.
// The token goes to STRATZ only. Keep aggregate counts and rates: never a match,
// account or player ID.
const { typicalStart } = require('../core/timings.cjs');
const { cacheLife } = require('./disk-cache.cjs');

const ENDPOINT = 'https://api.stratz.com/graphql';
const MAX_BYTES = 4000000;
// Without a known patch an answer lives 6 hours, in memory only.
const ITEM_TTL_MS = 6 * 3600000;
// After a failed request an older saved answer is shown, and asked again after 10 minutes.
const RETRY_SAVED_MS = 10 * 60000;
const MAX_CACHED = 60;
// Saved answers of another shape are not read.
const FORMAT = 2;
// STRATZ pairs adjacent medals; Immortal shares the top bracket with Divine.
const BRACKETS = Object.freeze({
  HERALD_GUARDIAN: Object.freeze({ medals: [1, 2], label: 'Herald–Guardian' }),
  CRUSADER_ARCHON: Object.freeze({ medals: [3, 4], label: 'Crusader–Archon' }),
  LEGEND_ANCIENT: Object.freeze({ medals: [5, 6], label: 'Legend–Ancient' }),
  DIVINE_IMMORTAL: Object.freeze({ medals: [7, 8], label: 'Divine–Immortal' }),
});
const POSITIONS = ['POSITION_1', 'POSITION_2', 'POSITION_3', 'POSITION_4', 'POSITION_5'];
const TOKEN_MESSAGE = 'STRATZ rejected the token. Copy it again from stratz.com/api.';

class StratzError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind;
  }
}

/** The bracket of a rank medal (OpenDota rank_tier such as 54), or null. */
function bracketFor(rankTier) {
  const medal = Math.floor(Number(rankTier) / 10);
  return Object.keys(BRACKETS).find(key => BRACKETS[key].medals.includes(medal)) || null;
}

/** A pasted token, with "Bearer " and surrounding spaces tolerated; null when it cannot be one. */
function cleanToken(value) {
  const token = String(value ?? '').trim().replace(/^Bearer\s+/i, '');
  return /^[A-Za-z0-9._~+/=-]{20,4096}$/.test(token) ? token : null;
}

async function readCapped(response) {
  const parts = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    if ((bytes += chunk.length) > MAX_BYTES) throw new StratzError('network', 'STRATZ returned too much data.');
    parts.push(Buffer.from(chunk));
  }
  return Buffer.concat(parts).toString('utf8');
}

/** One-line reason from GraphQL errors, never more than a short sentence. */
function errorText(errors) {
  const message = String(errors?.[0]?.message || 'no details').replace(/\s+/g, ' ').trim().slice(0, 160);
  return `STRATZ did not accept the request: ${message}`;
}

/** Hero win rates on each position in one bracket, in the shape of the other position feeds. */
function parsePositions(stats, heroes, patch, bracket, at) {
  if (!Array.isArray(stats)) throw new StratzError('api', 'STRATZ did not return hero statistics.');
  const known = new Set(heroes.map(hero => hero.id));
  const rows = {};
  for (const row of stats) {
    const role = POSITIONS.indexOf(row?.position) + 1;
    const games = row?.matchCount, wins = row?.winCount;
    if (!known.has(row?.heroId) || !role || !Number.isSafeInteger(games) || games <= 0 || games >= 100000000 ||
        !Number.isSafeInteger(wins) || wins < 0 || wins > games) continue;
    (rows[row.heroId] ||= {})[role] = { games, rate: Math.round(10000 * wins / games) / 100 };
  }
  const count = Object.keys(rows).length;
  if (count < 90) throw new StratzError('empty', 'STRATZ returned too few heroes for this rank bracket.');
  return { rows, at, patch: patch.name, bracket, count };
}

/** STRATZ item IDs to Dota item keys ("blink") and display names. */
function parseItemNames(items) {
  const names = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    const key = typeof item?.shortName === 'string' ? item.shortName.replace(/^item_/, '') : '';
    if (!Number.isSafeInteger(item?.id) || !/^[a-z][a-z0-9_]{0,60}$/.test(key) || key.startsWith('recipe_')) continue;
    const name = typeof item.displayName === 'string' && item.displayName.trim() ? item.displayName.trim().slice(0, 70) : key.replaceAll('_', ' ');
    names.set(item.id, { key, name });
  }
  if (names.size < 50) throw new StratzError('api', 'STRATZ did not return the item list.');
  return names;
}

/** Quartiles of a purchase-minute histogram, in seconds. */
function quartiles(minutes) {
  const sorted = minutes.toSorted((a, b) => a[0] - b[0]);
  const total = sorted.reduce((sum, [, count]) => sum + count, 0);
  const at = share => {
    let seen = 0;
    for (const [minute, count] of sorted) if ((seen += count) >= share * total) return minute * 60;
    return sorted.at(-1)[0] * 60;
  };
  return { low: at(.25), median: at(.5), high: at(.75) };
}

/**
 * The first purchase of each item, its usual minute and the win rate of games
 * that bought it. STRATZ logs every purchase, components and consumables too:
 * with `equipment`, only those item keys count. Rare items are left out: below
 * 8% of the most common item, or under 30 games.
 */
function summarizeItems(rows, names, { limit = 18, equipment = null } = {}) {
  if (!Array.isArray(rows)) throw new StratzError('api', 'STRATZ did not return item purchases.');
  const byItem = new Map();
  for (const row of rows) {
    const item = names.get(row?.itemId);
    const minute = row?.time, games = row?.matchCount, wins = row?.winCount;
    if (row?.instance !== 0 || !item || (equipment && !equipment.has(item.key)) || !Number.isInteger(minute) || minute < 0 || minute > 150 ||
        !Number.isSafeInteger(games) || games <= 0 || !Number.isSafeInteger(wins) || wins < 0 || wins > games) continue;
    const entry = byItem.get(item.key) || { ...item, games: 0, wins: 0, minutes: [] };
    entry.games += games;
    entry.wins += wins;
    entry.minutes.push([minute, games]);
    byItem.set(item.key, entry);
  }
  const most = Math.max(0, ...[...byItem.values()].map(entry => entry.games));
  return [...byItem.values()]
    .filter(entry => entry.games >= Math.max(30, most * .08))
    .map(({ key, name, games, wins, minutes }) => ({ key, name, games, rate: Math.round(1000 * wins / games) / 10, ...quartiles(minutes) }))
    .sort((a, b) => a.median - b.median || b.games - a.games)
    .slice(0, limit);
}

/**
 * The usual starting purchase in a bracket. STRATZ counts the games that bought each
 * copy of an item before the horn, but gives no total: the most common first copy
 * stands in for it.
 */
function summarizeStart(rows, names) {
  if (!Array.isArray(rows)) return null;
  const copies = new Map();
  for (const row of rows) {
    const item = names.get(row?.itemId), games = row?.matchCount, copy = row?.instance;
    if (!item || !Number.isInteger(copy) || copy < 0 || copy > 8 || !Number.isSafeInteger(games) || games <= 0) continue;
    const id = item.key + '/' + copy;
    copies.set(id, { key: item.key, name: item.name, copy, games: (copies.get(id)?.games || 0) + games });
  }
  const total = Math.max(0, ...[...copies.values()].filter(row => row.copy === 0).map(row => row.games));
  if (total < 30) return null;
  const named = new Map([...copies.values()].map(row => [row.key, row.name]));
  return { games: total, items: typicalStart([...copies.values()], total).map(entry => ({ ...entry, name: named.get(entry.key) })) };
}

function createStratz({ endpoint = ENDPOINT, fetchImpl = (...args) => fetch(...args), now = Date.now, timeout = 15000, equipment = null, store = null } = {}) {
  // names: the pending or loaded item list, shared by requests that start together.
  let token = null, names = null;
  const cache = new Map();

  async function call(query) {
    if (!token) throw new StratzError('token', 'Connect STRATZ in Settings first.');
    let response;
    try {
      response = await fetchImpl(endpoint, {
        method: 'POST',
        signal: AbortSignal.timeout(timeout),
        // STRATZ refuses API requests without this exact User-Agent.
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${token}`, 'User-Agent': 'STRATZ_API' },
        body: JSON.stringify({ query }),
      });
    } catch (error) {
      const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
      throw new StratzError('network', timedOut ? 'STRATZ timed out.' : 'STRATZ could not be reached.');
    }
    if (response.status === 401 || response.status === 403) throw new StratzError('token', TOKEN_MESSAGE);
    if (response.status === 429) throw new StratzError('limit', 'STRATZ request limit reached. Try again in a minute.');
    if (!response.ok) throw new StratzError('network', `STRATZ returned HTTP ${response.status}.`);
    let body;
    try { body = JSON.parse(await readCapped(response)); }
    catch (error) { throw error instanceof StratzError ? error : new StratzError('network', 'STRATZ returned an unreadable response.'); }
    const errors = Array.isArray(body?.errors) ? body.errors : [];
    if (errors.some(error => /AUTH|UNAUTHORI[SZ]ED|FORBIDDEN/i.test(String(error?.extensions?.code || '')) ||
        /not authori[sz]ed|bearer token|invalid token/i.test(String(error?.message || '')))) throw new StratzError('token', TOKEN_MESSAGE);
    if (!body?.data) throw new StratzError('api', errorText(errors));
    return { data: body.data, errors };
  }

  function itemNames() {
    if (!names) {
      const pending = (async () => {
        const { data, errors } = await call('{ constants { items { id shortName displayName } } }');
        if (!Array.isArray(data.constants?.items)) throw new StratzError('api', errorText(errors));
        return parseItemNames(data.constants.items);
      })();
      names = pending;
      // A failed load is not kept: the next request tries again.
      pending.catch(() => { if (names === pending) names = null; });
    }
    return names;
  }

  return {
    connected: () => Boolean(token),
    /** Use this token from now on. Null disconnects and forgets the saved answers too. */
    setToken(value) {
      token = value ? cleanToken(value) : null;
      cache.clear();
      if (!token) store?.clear();
    },
    /** One request that proves the token works; it also loads the item names. */
    async check() {
      names = null;
      await itemNames();
      return true;
    },
    /** Win rate and games of every hero on each position in one bracket. */
    async positions(bracket, heroes, patch) {
      if (!BRACKETS[bracket]) throw new Error('Unknown rank bracket.');
      if (!patch?.name) throw new Error('The current patch is not known yet.');
      const { data, errors } = await call(`{ heroStats { stats(bracketBasicIds: [${bracket}], groupByPosition: true) { heroId position matchCount winCount } } }`);
      if (!Array.isArray(data.heroStats?.stats)) throw new StratzError('api', errorText(errors));
      return parsePositions(data.heroStats.stats, heroes, patch, bracket, now());
    },
    /**
     * Usual purchases of a hero in one bracket: the starting items and the first
     * purchase of each item. Role "any" covers every position. With the patch the
     * answer is also saved on disk, for up to a week (see cacheLife).
     */
    async items(heroId, role, bracket, patch = null) {
      if (!Number.isSafeInteger(heroId) || heroId < 1 || heroId > 1000) throw new Error('Unknown hero.');
      if (!['any', '1', '2', '3', '4', '5'].includes(role)) throw new Error('Unknown position.');
      if (!BRACKETS[bracket]) throw new Error('Unknown rank bracket.');
      const known = typeof patch?.name === 'string' && Number.isSafeInteger(patch.since);
      const key = [bracket, heroId, role, known ? patch.name + '@' + patch.since : ''].join('/');
      const hit = cache.get(key);
      if (hit && hit.until > now()) return hit.result;
      const record = { until: now() + (known ? cacheLife(patch.since, now()) : ITEM_TTL_MS) };
      const saveKey = `items/${FORMAT}/${key}`;
      record.result = (async () => {
        const saved = known ? store?.get(saveKey) : null;
        if (saved && saved.until > now()) {
          record.until = saved.until;
          return saved.value;
        }
        try {
          const list = await itemNames();
          const filters = [`heroId: ${heroId}`, `bracketBasicIds: [${bracket}]`, ...(role === 'any' ? [] : [`positionIds: [${POSITIONS[Number(role) - 1]}]`])];
          // One request for both tables: purchases during the game and before the horn.
          const { data, errors } = await call(`{ heroStats { itemFullPurchase(${[...filters, 'matchLimit: 0'].join(', ')}) { itemId instance time matchCount winCount } ` +
            `itemStartingPurchase(${filters.join(', ')}) { itemId instance matchCount winCount } } }`);
          if (!Array.isArray(data.heroStats?.itemFullPurchase)) throw new StratzError('api', errorText(errors));
          const value = { heroId, role, bracket, label: BRACKETS[bracket].label, at: now(),
            items: summarizeItems(data.heroStats.itemFullPurchase, list, { equipment }), start: summarizeStart(data.heroStats.itemStartingPurchase, list) };
          if (known) store?.set(saveKey, value, record.until);
          return value;
        } catch (error) {
          // A saved answer for the same patch beats an error, a request limit for one. A rejected token is reported.
          if (!saved || error.kind === 'token') throw error;
          record.until = now() + RETRY_SAVED_MS;
          return { ...saved.value, stale: true };
        }
      })();
      // A failed request is not kept: the next view asks again.
      record.result.catch(() => { if (cache.get(key) === record) cache.delete(key); });
      cache.set(key, record);
      if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value);
      return record.result;
    },
  };
}

module.exports = { createStratz, bracketFor, cleanToken, parsePositions, parseItemNames, summarizeItems, summarizeStart, quartiles, BRACKETS, POSITIONS, StratzError, ENDPOINT };
