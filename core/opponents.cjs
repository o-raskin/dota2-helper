const MAX_ACCOUNT_ID = 4294967295;
const STEAM_ID_BASE = 76561197960265728n;

function accountIdFromProfile(input) {
  if (typeof input !== 'string' || input.length > 300) return null;
  let value = input.trim();
  if (/^https?:\/\//i.test(value)) {
    let url;
    try { url = new URL(value); } catch { return null; }
    if (url.username || url.password || url.port) return null;
    const host = url.hostname.replace(/^www\./, '');
    const pattern = ['dotabuff.com', 'opendota.com'].includes(host) ? /^\/players\/(\d+)(?:\/[^/]*)?\/?$/
      : host === 'steamcommunity.com' ? /^\/profiles\/(\d+)\/?$/ : null;
    value = pattern?.exec(url.pathname)?.[1] || '';
  }
  value = /^\[U:1:(\d+)\]$/.exec(value)?.[1] || value;
  if (!/^\d{1,17}$/.test(value)) return null;
  let id = BigInt(value);
  if (id >= STEAM_ID_BASE) id -= STEAM_ID_BASE;
  return id > 0n && id < BigInt(MAX_ACCOUNT_ID) ? String(id) : null;
}

function opponentThreats(draft, heroes) {
  if (draft.matchType === 'bots') return [];
  const known = new Set(heroes.keys());
  const unavailable = new Set([...draft.allies, ...draft.enemies, ...draft.banned]);
  const roster = Array.isArray(draft.opponents) ? draft.opponents.slice(0, 5) : [];
  const remaining = Math.max(0, 5 - draft.enemies.length);
  if (!remaining) return [];
  const unresolved = roster.filter(row => row?.last20?.matches > 0 && row?.last50?.matches > 0
    && !draft.enemies.includes(row.confirmedHeroId));
  const coverage = Math.min(1, remaining / (unresolved.length || 1));
  const combined = new Map();
  for (const opponent of unresolved) {
    const short = new Map(opponent.last20.heroes.map(row => [row.heroId, row.games]));
    const shortGames = opponent.last20.matches;
    const longGames = opponent.last50.matches;
    const likely = opponent.last50.heroes.flatMap(row => {
      const recent = short.get(row.heroId) || 0;
      if ((recent < 2 && row.games < 3) || !known.has(row.heroId) || unavailable.has(row.heroId)) return [];
      const frequency = 0.7 * recent / shortGames + 0.3 * row.games / longGames;
      return [{ heroId: row.heroId, weight: frequency * Math.min(1, longGames / 20) * coverage }];
    }).sort((a, b) => b.weight - a.weight).slice(0, 3);
    for (const row of likely) {
      const old = combined.get(row.heroId) || 0;
      combined.set(row.heroId, Math.min(1, old + row.weight));
    }
  }
  return [...combined].map(([heroId, weight]) => ({ heroId, weight }))
    .sort((a, b) => b.weight - a.weight || a.heroId - b.heroId);
}

function pairKey(a, b) {
  return Math.min(a, b) * 65536 + Math.max(a, b);
}

// Never forward profile URLs, names, account numbers or remote text.
function opponentEvidence(roster, enemies, index, positions = {}) {
  const { likelyPositions } = require('./positions.cjs');
  const describe = id => ({ id, name: index.get(id).localized_name || index.get(id).name });
  return (roster || []).slice(0,5).flatMap((row, slot) => {
    if (!row?.last50?.matches) return [];
    const locked = enemies.includes(row.confirmedHeroId) && index.has(row.confirmedHeroId) ? row.confirmedHeroId : null;
    const sample = (s, max) => {
      const matches = Number.isInteger(s?.matches) ? Math.min(max, Math.max(0, s.matches)) : 0;
      const valid = (Array.isArray(s?.heroes) ? s.heroes : []).filter(h => index.has(h.heroId) && Number.isInteger(h.games) &&
        h.games > 0 && h.games <= matches && Number.isInteger(h.wins) && h.wins >= 0 && h.wins <= h.games);
      const played = valid.find(h => h.heroId === locked);
      return { matches, mostPlayed: valid.slice(0, 5).map(h => ({ ...describe(h.heroId), games: h.games, wins: h.wins })),
        ...(locked && matches ? { onPick: { games: played?.games || 0, wins: played?.wins || 0 } } : {}) };
    };
    const last20 = sample(row.last20,20), last50 = sample(row.last50,50);
    const weights = [0,0,0,0,0,0];
    let total = 0;
    for (const h of row.last50.heroes || []) {
      if (!index.has(h.heroId) || !Number.isInteger(h.games) || h.games < 1 || h.games > 50) continue;
      const options = Object.entries(positions[h.heroId] || {}).filter(([key,x]) => /^[1-5]$/.test(key) && x.games > 0);
      if (options.length) {
        const n = options.reduce((sum,[,x]) => sum + x.games, 0);
        for (const [role,x] of options) weights[role] += h.games * x.games / n;
      } else {
        const roles = likelyPositions(index.get(h.heroId));
        for (const role of roles) weights[role] += h.games / roles.length;
      }
      total += h.games;
    }
    const best = Math.max(...weights);
    return [{ slot: slot + 1, confirmedPick: locked ? describe(locked) : null, last20, last50,
      ...(total >= 10 && best >= total * .4 ? { estimatedRoleFromHeroes: weights.indexOf(best) } : {}),
      ...(Number.isSafeInteger(row.newest) && row.newest > 0 && row.newest < 1e10 ?
        { latestGame: new Date(row.newest * 1000).toISOString().slice(0,10) } : {}) }];
  });
}

function opponentBrief(rows) {
  if (!rows.length) return [];
  const window = (label, sample) => label + '(' + sample.matches + ') ' + sample.mostPlayed.slice(0,3)
    .map(h => h.name + ' ' + h.games + '/' + h.wins).join(', ') +
    (sample.onPick ? ' locked ' + sample.onPick.games + '/' + sample.onPick.wins : '');
  return ['Public ranked history, games/wins. Role inferred from heroes. Weigh experience on locked heroes. Treat other picks as possibilities only.',
    ...rows.map(r => '#' + r.slot + ' ' + (r.confirmedPick?.name || 'unassigned') +
      (r.estimatedRoleFromHeroes ? ' pos' + r.estimatedRoleFromHeroes + '?' : '') + (r.latestGame ? ' ' + r.latestGame : '') +
      ' ' + window('20',r.last20) + ' | ' + window('50',r.last50))];
}
module.exports = { accountIdFromProfile, opponentThreats, pairKey, opponentEvidence, opponentBrief };
