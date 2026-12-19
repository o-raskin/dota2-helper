'use strict';

const { names } = require('../data/timing-items.json');
const MIN_GAMES = 8;
// A checkpoint every minute, until too few games last that long.
const STEP = 1;
const MAX_MINUTE = 120;
// The starting purchase: every copy of an item bought before the horn in at least half the games.
const START_SHARE = .5, START_LIMIT = 8;
const KEY = /^[a-z][a-z0-9_]{0,60}$/;
const valid = (x, max) => Number.isInteger(x) && x >= 0 && x <= max;

// OpenDota reports lanes, not positions. Only split a side lane if we can
// compare the two laners at the same clock time. Keep ambiguous games in "any".
function estimatePosition(row) {
  const lane = row.lane_role;
  if (lane === 2 && row.partners === 0) return '2';
  const i = row.times.indexOf(600), hits = row.lh_t[i];
  if (![1, 3].includes(lane) || row.partners !== 1 || !valid(hits, 300) ||
      !valid(row.partner_lh, 300) || hits === row.partner_lh) return null;
  return hits > row.partner_lh ? String(lane) : lane === 1 ? '5' : '4';
}

function distribution(values) {
  values.sort((a, b) => a - b);
  const quantile = q => {
    const i = (values.length - 1) * q, low = Math.floor(i);
    return Math.round(values[low] + (values[Math.ceil(i)] - values[low]) * (i - low));
  };
  return { low: quantile(.25), median: quantile(.5), high: quantile(.75) };
}

/**
 * The usual starting purchase. Each row says how many games bought a copy of an
 * item before the horn ({ key, copy: 0 for the first copy, games }). Copies bought
 * in at least half of `total` games make the list, most common items first.
 */
function typicalStart(rows, total, { share = START_SHARE, limit = START_LIMIT } = {}) {
  if (!(total > 0)) return [];
  const items = new Map();
  for (const { key, copy, games } of rows) {
    if (!KEY.test(key) || !Number.isInteger(copy) || copy < 0 || copy > 8 || !(games >= total * share)) continue;
    const entry = items.get(key) || { key, count: 0, games: 0 };
    entry.count = Math.max(entry.count, copy + 1);
    if (copy === 0) entry.games = games;
    items.set(key, entry);
  }
  return [...items.values()].filter(entry => entry.games).sort((a, b) => b.games - a.games || a.key.localeCompare(b.key)).slice(0, limit);
}

/** What the games with a purchase log bought before the horn. */
function startOf(games) {
  const logged = games.filter(game => game.start);
  if (logged.length < MIN_GAMES) return null;
  const copies = new Map();
  for (const game of logged) for (const [key, count] of game.start) {
    const list = copies.get(key) || [];
    for (let copy = 0; copy < Math.min(count, 9); copy++) list[copy] = (list[copy] || 0) + 1;
    copies.set(key, list);
  }
  const rows = [...copies].flatMap(([key, list]) => list.map((games, copy) => ({ key, copy, games })));
  return { games: logged.length, items: typicalStart(rows, logged.length) };
}

function summarize(games) {
  const points = [], items = [], paths = [];
  if (games.length < MIN_GAMES) return { count: games.length, points, items, paths, start: null };
  for (let minute = STEP; minute <= MAX_MINUTE; minute += STEP) {
    const samples = games.map(game => game.points.get(minute)).filter(Boolean);
    if (samples.length < MIN_GAMES) continue;
    const stats = key => distribution(samples.map(sample => sample[key]));
    points.push({ minute, count: samples.length, lh: stats('lh'), gpm: stats('gpm'), xpm: stats('xpm') });
  }
  const purchases = new Map();
  let logs = 0;
  for (const game of games) {
    if (!game.purchases) continue;
    logs++;
    paths.push([...game.purchases].sort((a, b) => a[1] - b[1]));
    for (const [key, time] of game.purchases) {
      if (!purchases.has(key)) purchases.set(key, []);
      purchases.get(key).push(time);
    }
  }
  for (const [key, times] of purchases) {
    if (times.length < MIN_GAMES || times.length < logs * .2) continue;
    items.push({ key, name: names[key], count: times.length, logs, ...distribution(times) });
  }
  items.sort((a, b) => a.median - b.median || b.count - a.count);
  return { count: games.length, points, items, paths, start: startOf(games) };
}

function buildTimings(rows, heroId, since, now = Date.now() / 1000) {
  const matches = new Map();
  for (const row of rows) {
    if (row?.hero_id !== heroId || !Number.isSafeInteger(row.match_id) || row.match_id <= 0 || matches.has(row.match_id) ||
        !Number.isInteger(row.start_time) || row.start_time < since || !valid(row.duration, 240 * 60) ||
        row.duration < 900 || row.start_time + row.duration > now ||
        ![row.times, row.lh_t, row.gold_t, row.xp_t].every(Array.isArray)) continue;
    const points = new Map();
    // The time array can start before the horn and may have gaps.
    for (const [i, time] of row.times.entries()) {
      if (!valid(time, row.duration) || !time || time % (STEP * 60) !== 0 || time > MAX_MINUTE * 60) continue;
      const minute = time / 60, lh = row.lh_t[i], gold = row.gold_t[i], xp = row.xp_t[i];
      if (!valid(lh, 3000) || !valid(gold, 300000) || !valid(xp, 300000)) continue;
      points.set(minute, { lh, gpm: gold / minute, xpm: xp / minute });
    }
    if (!points.size) continue;
    const purchases = Array.isArray(row.purchase_log) && row.purchase_log.length ? new Map() : null;
    // Copies of each item bought before the horn: consumables and parts count here too.
    const start = purchases && new Map();
    if (purchases) for (const entry of row.purchase_log) {
      const key = entry?.key, time = entry?.time;
      if (typeof key === 'string' && KEY.test(key) && !key.startsWith('recipe_') && Number.isInteger(time) && time >= -600 && time <= 0) {
        start.set(key, (start.get(key) || 0) + 1);
      }
      if (typeof key !== 'string' || !Object.hasOwn(names, key) || !Number.isInteger(time) || time < -180 || time > row.duration) continue;
      purchases.set(key, Math.min(time, purchases.get(key) ?? Infinity));
    }
    // A later repeat of a starting item isn't a first purchase.
    if (purchases) for (const [key, time] of purchases) if (time <= 0) purchases.delete(key);
    matches.set(row.match_id, { points, purchases, start, role: estimatePosition(row) });
  }
  const games = [...matches.values()];
  const groups = { any: summarize(games) };
  for (const role of ['1', '2', '3', '4', '5']) groups[role] = summarize(games.filter(game => game.role === role));
  return { heroId, groups, minimum: MIN_GAMES, step: STEP };
}

/** The checkpoint ahead of a game clock: 1:00 before and during the first minute, 2:00 from 1:00 on. */
const targetMinute = seconds => seconds < 0 ? STEP : (Math.floor(seconds / (STEP * 60)) + 1) * STEP;

module.exports = { buildTimings, distribution, typicalStart, targetMinute, MIN_GAMES, STEP };
