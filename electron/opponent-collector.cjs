'use strict';
const fs = require('node:fs');
const { accountIdFromProfile } = require('../core/opponents.cjs');
const { fetchMatchDetails, fetchOpponentHistory } = require('./draft-stats.cjs');

const idOf = value => /^[1-9]\d{0,16}$/.test(String(value)) ? accountIdFromProfile(String(value)) : null;
const hero = value => Number.isInteger(value) && value > 0 && value < 10000;
const slotOk = slot => Number.isInteger(slot) && slot >= 0 && slot < 5;
function liveRoster(players, own, enemies) {
  const result = Array(5).fill(null);
  const ids = new Set([own]);
  for (const { slot, accountId, heroId } of players) {
    if (!slotOk(slot) || !accountId || ids.has(accountId) || result[slot]) continue;
    const confirmed = hero(heroId) ? heroId : null;
    if (confirmed && !enemies.includes(confirmed)) continue;
    ids.add(accountId);
    result[slot] = { accountId, assignedHeroId: confirmed };
  }
  return result;
}

// Use a team roster only if the game actually exposes it and the user's
// identity or the player's own team confirms which side we should read.
function feedRoster(payload, { side, own, enemies }) {
  if (!['radiant','dire'].includes(side)) return [];
  const player = payload?.player;
  const allied = side === 'radiant' ? 'team2' : 'team3';
  const other = allied === 'team2' ? 'team3' : 'team2';
  const id = p => idOf(p?.accountid) || idOf(p?.steamid);
  if (!player?.[other] || !(player.team_name === side || (own && Object.values(player[allied] || {}).some(p => id(p) === own)))) return [];
  const slots = Object.entries(player[other]).flatMap(([key,p]) => {
    if (!/^player[0-9]$/.test(key)) return [];
    return [{ slot: slotOk(p?.team_slot) ? p.team_slot : Number(key.at(-1)) % 5,
      accountId: id(p), heroId: payload.hero?.[other]?.[key]?.id }];
  });
  return liveRoster(slots, own, enemies);
}

function publicRoster(matches, { matchId, side, own, enemies, myHero }) {
  const team = side === 'radiant' ? 0 : side === 'dire' ? 1 : null;
  if (!matchId || team == null || !own || !myHero) return [];
  const players = matches.find(row => String(row?.match_id) === matchId)?.players;
  if (!Array.isArray(players) || !players.some(p => p?.team === team && idOf(p.account_id) === own && p.hero_id === myHero)) return [];
  return liveRoster(players.filter(p => p?.team === 1 - team && hero(p.hero_id)).map(p => ({
    slot: p.team_slot - 1, accountId: idOf(p.account_id), heroId: p.hero_id,
  })), own, enemies);
}

function completedRoster(game, details, own) {
  if (String(details?.match_id) !== game.matchId || !Number.isSafeInteger(details.start_time) || details.start_time <= 0 ||
      !Array.isArray(details.players) || typeof details.radiant_win !== 'boolean') return null;
  const players = details.players.filter(p => hero(p?.hero_id) && (slotOk(p.player_slot) || slotOk(p.player_slot - 128)));
  const me = players.find(p => p.hero_id === game.heroId);
  if (!me || (own && idOf(me.account_id) && own !== idOf(me.account_id))) return null;
  const radiant = me.player_slot < 5;
  if ((radiant === details.radiant_win) !== game.won || (['radiant','dire'].includes(game.side) && (game.side === 'radiant') !== radiant)) return null;
  const ids = new Set([own]);
  const foes = players.filter(p => (p.player_slot < 5) !== radiant).sort((a,b) => a.player_slot - b.player_slot);
  if (!foes.length || foes.length > 5 || new Set(foes.map(p => p.player_slot)).size !== foes.length) return null;
  return foes.map(p => {
    let accountId = idOf(p.account_id);
    if (ids.has(accountId)) accountId = null;
    ids.add(accountId);
    return { accountId, confirmedHeroId: p.hero_id, status: accountId ? 'loading' : 'unavailable' };
  });
}

// The archive is independent from the live roster, keyed by the actual match.
// Only count windows are retained, with numeric IDs for opening public profiles.
function createOpponentArchive({ file, match = fetchMatchDetails, history = fetchOpponentHistory,
    wait = () => new Promise(resolve => setTimeout(resolve, 1100)), now = Date.now } = {}) {
  const cache = new Map(), pending = new Map();
  let queue = Promise.resolve();
  try {
    if (fs.statSync(file).size < 3000000) {
      for (const entry of JSON.parse(fs.readFileSync(file,'utf8')).slice(-30)) {
        if (/^[1-9]\d{0,19}$/.test(entry?.matchId) && Array.isArray(entry.rows) && entry.rows.length <= 5 &&
            entry.rows.every(r => hero(r?.confirmedHeroId) && (!r.accountId || idOf(r.accountId) === r.accountId) &&
              (!r.last50 || [r.last20,r.last50].every(s => Array.isArray(s?.heroes) && s.heroes.every(h => hero(h?.heroId) &&
                Number.isInteger(h.games) && Number.isInteger(h.wins)))))) cache.set(entry.matchId,entry);
      }
    }
  } catch {}
  function save(entry) {
    cache.set(entry.matchId,entry);
    while (cache.size > 30) cache.delete(cache.keys().next().value);
    if (file) {
      fs.writeFileSync(file + '.tmp', JSON.stringify([...cache.values()]));
      fs.renameSync(file + '.tmp', file);
    }
    return entry;
  }
  function get(game) {
    const entry = cache.get(game.matchId);
    return entry?.heroId === game.heroId && entry.won === game.won ? entry : null;
  }
  function collect(game, own, { details, retry = false, enabled = () => true } = {}) {
    const { matchId } = game;
    if (pending.has(matchId)) return pending.get(matchId);
    const old = get(game);
    if (old && !retry && (!old.incomplete || now() - old.at < 15 * 60000)) return Promise.resolve(old);
    async function run() {
      if (!enabled()) return old || null;
      const data = details || await match(matchId).catch(() => null);
      const rows = completedRoster(game, data, own);
      if (!rows) return old || null;
      let limited = false;
      for (const row of rows) {
        if (!row.accountId) continue;
        const previous = old?.rows.find(r => r.accountId === row.accountId && r.confirmedHeroId === row.confirmedHeroId);
        if (previous?.status === 'ready') { Object.assign(row, previous); continue; }
        if (limited) { row.status = 'error'; continue; }
        try {
          await wait();
          if (!enabled()) return old || null;
          const samples = await history(row.accountId, data.start_time);
          Object.assign(row, samples, { status: samples.last50.matches ? 'ready' : 'empty' });
        } catch (error) {
          row.status = 'error';
          if (String(error?.message).includes('429')) limited = true;
        }
      }
      if (!enabled()) return old || null;
      return save({ matchId, heroId: game.heroId, won: game.won, at: now(), rows,
        incomplete: rows.length < 5 || rows.some(r => r.status === 'error') });
    }
    const task = queue.then(run).finally(() => pending.delete(matchId));
    pending.set(matchId,task);
    queue = task.catch(() => {});
    return task;
  }
  return { get, collect };
}
module.exports = { feedRoster, publicRoster, completedRoster, createOpponentArchive };
