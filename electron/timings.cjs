'use strict';

const { buildTimings, targetMinute } = require('../core/timings.cjs');
const { fetchTimingRows } = require('./draft-stats.cjs');
const { readInventory, planItems, THREATS } = require('../core/item-plan.cjs');
const { cacheLife } = require('./disk-cache.cjs');
const bundled = require('../data/shop.json');

// Saved league timings of another shape are not read.
const FORMAT = 2;
// After a failed request an older saved copy is shown, and asked again after 10 minutes.
const RETRY_SAVED_MS = 10 * 60_000;
// The shop leaves out items that cost nothing; the starting purchase still names them.
const FREE_ITEMS = { ward_observer: 'Observer Ward' };
const itemName = (shop, key) => shop?.[key]?.name || FREE_ITEMS[key] || key.replaceAll('_', ' ');
// Starting items carry their names, for the Timings page and the overlay alike.
const nameStarts = (groups, shop) => Object.fromEntries(Object.entries(groups).map(([role, group]) => [role, !group.start ? group
  : { ...group, start: { ...group.start, items: group.start.items.map(item => ({ ...item, name: itemName(shop, item.key) })) } }]));

// Only aggregate data survives the request. No match, account or team IDs
// from the current game are needed by Explorer.
function createTimingReports({ fetchRows = fetchTimingRows, icon = () => null, now = Date.now, store = null,
  getShop = patch => patch === bundled.patch ? bundled.shop : null } = {}) {
  const cache = new Map();
  // League timings of one hero, saved on disk for up to a week (see cacheLife).
  async function timings(heroId, name, since, record) {
    const key = `timings/${FORMAT}/${name}@${since}/${heroId}`;
    const saved = store?.get(key);
    if (saved && saved.until > now()) {
      record.until = saved.until;
      return saved.value;
    }
    try {
      const value = { ...buildTimings(await fetchRows(heroId, since), heroId, since, now() / 1000), at: now() };
      record.until = now() + cacheLife(since, now());
      store?.set(key, value, record.until);
      return value;
    } catch (error) {
      // A saved copy for the same patch beats an error.
      if (!saved) throw error;
      record.until = now() + RETRY_SAVED_MS;
      return { ...saved.value, stale: true };
    }
  }
  function load(heroId, patch) {
    const { name, since } = patch || {};
    if (!name || !Number.isSafeInteger(since)) return Promise.resolve({ error: 'patch' });
    const key = [name, since, heroId].join('/');
    const existing = cache.get(key);
    if (existing && existing.until > now()) return existing.result;
    const record = { until: now() + 3 * 3600_000 };
    record.result = (async () => {
      try {
        const [report, shop] = await Promise.all([timings(heroId, name, since, record), getShop(name)]);
        const keys = new Set(Object.values(report.groups).flatMap(g => [...g.items, ...(g.start?.items || [])].map(item => item.key)));
        if (shop) {
          for (const item of [...THREATS, 'dust','monkey_king_bar','black_king_bar','manta','cyclone','lotus_orb',
            'nullifier','skadi','spirit_vessel','sphere','pipe','abyssal_blade']) keys.add(item);
          for (const key of keys) for (const part of shop[key]?.recipes?.flat() || []) {
            if (!part.startsWith('recipe_')) keys.add(part);
          }
        } else record.until = Math.min(record.until, now() + 60_000);
        const images = await Promise.all([...keys].map(async key => [key, await icon(key)]));
        return { ...report, groups: nameStarts(report.groups, shop), patch: name, since, shop, retryAt: shop ? undefined : record.until,
          threats: THREATS.filter(k => shop?.[k]), icons: Object.fromEntries(images) };
      } catch {
        record.until = now() + 60_000;
        return { error: 'network', heroId, patch: name, since, retryAt: record.until };
      }
    })();
    cache.set(key, record);
    if (cache.size > 16) cache.delete(cache.keys().next().value);
    return record.result;
  }
  return { load };
}

const PLAY = 'DOTA_GAMERULES_STATE_GAME_IN_PROGRESS', PRE = 'DOTA_GAMERULES_STATE_PRE_GAME';
const STALE_MS = 22000; // allow the configured 15 s heartbeat during pauses
const stat = x => Number.isInteger(x) && x >= 0 && x <= 10000 ? x : null;

// Only accept the local player's flat form, never spectator team/player trees.
// Heroes are on the map from the pre-game, while the clock counts down to the horn.
function gameSample(payload, heroes, now = Date.now()) {
  const { map, player, hero } = payload || {};
  if (![PLAY, PRE].includes(map?.game_state) || !Number.isFinite(map.clock_time) || map.clock_time < (map.game_state === PRE ? -600 : 0) ||
      map.customgamename || map.custom_game_name || Number(map.game_mode) === 23 ||
      !['radiant', 'dire'].includes(player?.team_name) || (player.activity && player.activity !== 'playing')) return null;
  const own = heroes.find(h => h.id === Number(hero?.id));
  if (!own) return null;
  return { heroId: own.id, name: own.localized_name, seconds: Math.floor(map.clock_time), at: now,
    inventory: readInventory(payload), gold: Number.isInteger(player.gold) && player.gold >= 0 ? player.gold : null,
    roles: own.roles, attack_type: own.attack_type,
    paused: map.paused === true, lh: stat(player.last_hits), gpm: stat(player.gpm), xpm: stat(player.xpm) };
}

function shoppingPlan(report, scope, hero, { inventory, enemies, seconds, gold }, role = scope) {
  const { shop, icons } = report;
  const steps = planItems({ group: report.groups?.[scope], shop, hero, role, inventory, enemies, seconds, gold });
  return steps?.map(step => ({ ...step, name: shop[step.key].name, icon: icons[step.key],
    part: shop[step.next].name, against: shop[step.enemy]?.name })) ?? null;
}

// Items that stack in one inventory slot: one slot holds every copy bought.
const STACKS = new Set(['tango', 'flask', 'clarity', 'enchanted_mango', 'ward_observer', 'ward_sentry', 'smoke_of_deceit', 'dust', 'tpscroll']);

/**
 * The starting purchase to show: the player's STRATZ bracket when it is loaded,
 * otherwise league games. Items already in the inventory are marked.
 */
function startCard(report, rank, league, inventory) {
  const source = rank?.items?.length ? { ...rank, source: 'stratz' } : league?.items?.length ? { ...league, source: 'league', label: null } : null;
  if (!source) return null;
  const copies = key => Array.isArray(inventory) ? inventory.filter(k => k === key).length : 0;
  return { source: source.source, label: source.label || null, games: source.games,
    items: source.items.map(item => ({ key: item.key, count: item.count, games: item.games,
      name: item.name || itemName(report.shop, item.key),
      icon: item.icon ?? report.icons?.[item.key] ?? null,
      owned: copies(item.key) >= (STACKS.has(item.key) ? 1 : item.count) })) };
}

function timingCard(report, role, sample, rankStart = null) {
  if (!report?.groups || report.heroId !== sample.heroId) return null;
  const scope = report.groups[role]?.points.length ? role : 'any';
  const group = report.groups[scope];
  // The next whole minute: 1:00 from the start, 2:00 as soon as 1:00 is reached.
  const point = group.points.find(p => p.minute === targetMinute(sample.seconds));
  const base = { heroId: sample.heroId, name: sample.name, patch: report.patch, scope, point, sample };
  if (sample.seconds < 0) {
    const start = startCard(report, rankStart, group.start?.items.length ? group.start : report.groups.any?.start, sample.inventory);
    return point || start ? { ...base, start } : null;
  }
  const plan = shoppingPlan(report, scope, sample, sample, role);
  if (!point && !plan) return null;
  const item = group.items.find(i => i.median >= sample.seconds - 15 && i.median <= sample.seconds + 300);
  return { ...base, plan, options: plan && report.threats?.map(k => ({ key: k, name: report.shop[k].name, icon: report.icons[k] })),
    item: !plan && item ? { ...item, icon: report.icons[item.key] } : undefined };
}

function createTimingFeed({ reports, render, onStatus = () => {}, now = Date.now, rankStart = null }) {
  let sample, pending, last, status = 'idle', session = 0, matchId, lastPlayer, enemies = [], start = null;
  // Before the horn: the starting purchase in the player's bracket, asked once per match, hero and role.
  function rankItems(role) {
    if (!rankStart || !sample || sample.seconds >= 0) return null;
    const key = [session, sample.heroId, role].join('/');
    if (start?.key !== key) {
      const job = start = { key, value: null };
      Promise.resolve().then(() => rankStart(sample.heroId, role)).then(value => {
        if (start !== job || !value) return;
        job.value = value;
        if (pending?.report) draw(pending);
      }, () => {});
    }
    return start.value;
  }
  function show(card, next) {
    status = next;
    if (!card && !last) return;
    last = card;
    render(card);
  }
  function sync({ enabled, mode, role, patch, locale, side }) {
    if (!enabled || !sample || now() - sample.at >= STALE_MS || mode === 'turbo') {
      pending = null;
      return show(null, 'idle');
    }
    if (!patch) {
      pending = null;
      return show(null, 'patch');
    }
    const request = reports.load(sample.heroId, patch);
    const settings = { role, locale, side };
    if (pending?.request === request) {
      pending.settings = settings;
      if (pending.report) draw(pending);
      return;
    }
    show(null, 'loading');
    const job = pending = { request, settings };
    request.then(report => {
      if (pending !== job) return;
      job.report = report;
      draw(job);
      onStatus();
    });
  }
  function draw({ report, settings }) {
    if (!sample || now() - sample.at >= STALE_MS) return show(null, 'idle');
    if (report.error) return show(null, report.error);
    const card = timingCard(report, settings.role, sample, rankItems(settings.role));
    if (!card) return show(null, 'sparse');
    const { locale, side } = settings;
    const { at, ...values } = sample;
    const key = JSON.stringify([session, values, settings, report.since, card.point?.minute, card.point?.count, !!card.plan,
      card.start?.source, card.start?.items.map(item => item.owned)]);
    if (last?.key !== key) show({ ...card, locale, side, key, session }, 'live');
  }
  return {
    accept(payload, heroes, settings) {
      const next = gameSample(payload, heroes, now());
      const id = Number(payload?.map?.matchid) > 0 ? String(payload.map.matchid) : null;
      // Hide on a transient menu/partial packet, but keep the marks until
      // the game ends or a different player/game clock confirms a new match.
      const ended = payload?.map?.game_state && ![PLAY, PRE].includes(payload.map.game_state);
      if (ended || (id && matchId && matchId !== id) || (next && (lastPlayer?.heroId !== next.heroId ||
          next.seconds < lastPlayer.seconds - 10 || (!id && now() - lastPlayer.at >= STALE_MS)))) {
        enemies = [];
        session++;
        matchId = lastPlayer = null;
      }
      if (next) lastPlayer = next;
      if (next && id) matchId = id;
      const changed = String(sample?.inventory) !== String(next?.inventory) || sample?.heroId !== next?.heroId;
      sample = next && { ...next, enemies };
      sync(settings);
      return changed;
    },
    mark(key, expectedSession, settings) {
      if (!sample || now() - sample.at >= STALE_MS || expectedSession !== session || !THREATS.includes(key)) return false;
      enemies = enemies.includes(key) ? enemies.filter(k => k !== key) : [...enemies, key];
      sample = { ...sample, enemies };
      sync(settings);
      return true;
    },
    sync,
    expire() {
      if (sample && now() - sample.at >= STALE_MS) {
        sample = pending = null;
        show(null, 'idle');
        onStatus();
      }
    },
    status: () => ({ status, heroId: sample?.heroId, session, inventory: sample?.inventory,
      lh: sample?.lh, gpm: sample?.gpm, xpm: sample?.xpm, paused: sample?.paused,
      seconds: sample?.seconds, gold: sample?.gold, enemies: sample ? enemies : [] })
  };
}

module.exports = { createTimingReports, createTimingFeed, gameSample, timingCard, shoppingPlan, STALE_MS };
