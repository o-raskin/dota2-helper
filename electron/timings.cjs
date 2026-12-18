'use strict';

const { buildTimings } = require('../core/timings.cjs');
const { fetchTimingRows } = require('./draft-stats.cjs');
const { readInventory, planItems, THREATS } = require('../core/item-plan.cjs');
const bundled = require('../data/shop.json');

// Only aggregate data survives the request. No match, account or team IDs
// from the current game are needed by Explorer.
function createTimingReports({ fetchRows = fetchTimingRows, icon = () => null, now = Date.now,
  getShop = patch => patch === bundled.patch ? bundled.shop : null } = {}) {
  const cache = new Map();
  function load(heroId, patch) {
    const { name, since } = patch || {};
    if (!name || !Number.isSafeInteger(since)) return Promise.resolve({ error: 'patch' });
    const key = [name, since, heroId].join('/');
    const existing = cache.get(key);
    if (existing && existing.until > now()) return existing.result;
    const record = { until: now() + 3 * 3600_000 };
    record.result = (async () => {
      try {
        const [rows, shop] = await Promise.all([fetchRows(heroId, since), getShop(name)]);
        const report = buildTimings(rows, heroId, since, now() / 1000);
        const keys = new Set(Object.values(report.groups).flatMap(g => g.items.map(item => item.key)));
        if (shop) {
          for (const item of [...THREATS, 'dust','monkey_king_bar','black_king_bar','manta','cyclone','lotus_orb',
            'nullifier','skadi','spirit_vessel','sphere','pipe','abyssal_blade']) keys.add(item);
          for (const key of keys) for (const part of shop[key]?.recipes?.flat() || []) {
            if (!part.startsWith('recipe_')) keys.add(part);
          }
        } else record.until = now() + 60_000;
        const images = await Promise.all([...keys].map(async key => [key, await icon(key)]));
        return { ...report, patch: name, since, shop, retryAt: shop ? undefined : record.until,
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

const PLAY = 'DOTA_GAMERULES_STATE_GAME_IN_PROGRESS';
const STALE_MS = 22000; // allow the configured 15 s heartbeat during pauses
const stat = x => Number.isInteger(x) && x >= 0 && x <= 10000 ? x : null;

// Only accept the local player's flat form, never spectator team/player trees.
function gameSample(payload, heroes, now = Date.now()) {
  const { map, player, hero } = payload || {};
  if (map?.game_state !== PLAY || !Number.isFinite(map.clock_time) || map.clock_time < 0 ||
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

function timingCard(report, role, sample) {
  if (!report?.groups || report.heroId !== sample.heroId) return null;
  const scope = report.groups[role]?.points.length ? role : 'any';
  const group = report.groups[scope];
  // Leave a checkpoint on screen briefly after the minute turns over.
  const point = group.points.find(p => p.minute * 60 >= sample.seconds - 8 && p.minute * 60 - sample.seconds <= report.step * 60);
  const plan = shoppingPlan(report, scope, sample, sample, role);
  if (!point && !plan) return null;
  const item = group.items.find(i => i.median >= sample.seconds - 15 && i.median <= sample.seconds + 300);
  return { heroId: sample.heroId, name: sample.name, patch: report.patch, scope, point, sample,
    plan, options: plan && report.threats?.map(k => ({ key: k, name: report.shop[k].name, icon: report.icons[k] })),
    item: !plan && item ? { ...item, icon: report.icons[item.key] } : undefined };
}

function createTimingFeed({ reports, render, onStatus = () => {}, now = Date.now }) {
  let sample, pending, last, status = 'idle', session = 0, matchId, lastPlayer, enemies = [];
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
    const card = timingCard(report, settings.role, sample);
    if (!card) return show(null, 'sparse');
    const { locale, side } = settings;
    const { at, ...values } = sample;
    const key = JSON.stringify([session, values, settings, report.since, card.point?.minute, card.point?.count, !!card.plan]);
    if (last?.key !== key) show({ ...card, locale, side, key, session }, 'live');
  }
  return {
    accept(payload, heroes, settings) {
      const next = gameSample(payload, heroes, now());
      const id = Number(payload?.map?.matchid) > 0 ? String(payload.map.matchid) : null;
      // Hide on a transient menu/partial packet, but keep the marks until
      // the game ends or a different player/game clock confirms a new match.
      const ended = payload?.map?.game_state && payload.map.game_state !== PLAY;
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
