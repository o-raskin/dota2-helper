'use strict';

const { likelyPositions } = require('./positions.cjs');

// A hero played this often in ranked over the last year probably belongs in the pool.
const MIN_POOL_GAMES = 8;
// A pool hero with this many games should sit in a position group, or position picks skip it.
const MIN_ROLE_GAMES = 8;

/**
 * Suggestions from your own ranked games: heroes you play that are missing
 * from your pool, and pool heroes that no position group includes.
 */
function poolInsights({ state = {}, heroes = [], heroTotals = null, limit = 8 } = {}) {
  const index = new Map(heroes.map(hero => [hero.id, hero]));
  const dismissed = new Set(state.dismissedInsights || []);
  const pool = new Set(state.heroPool || []);
  const groups = Object.values(state.rolePools || {}).filter(Array.isArray);
  const grouped = new Set(groups.flat());
  const usesGroups = groups.some(list => list.length);
  const explicit = state.heroRoles || {};
  const insights = [];
  for (const row of Array.isArray(heroTotals?.heroes) ? heroTotals.heroes : []) {
    const hero = index.get(row.heroId);
    if (!hero || !Number.isInteger(row.games) || !Number.isInteger(row.wins)) continue;
    const positions = likelyPositions(hero).slice(0, 2);
    const record = `${row.games} ranked games in the last year, ${row.wins} wins`;
    let insight = null;
    if (!pool.has(row.heroId)) {
      if (row.games >= MIN_POOL_GAMES) insight = { kind: 'add-pool', text: `${hero.localized_name}: ${record}. Not in your hero pool.` };
    } else if (usesGroups && !grouped.has(row.heroId) && !Object.hasOwn(explicit, row.heroId)) {
      if (row.games >= MIN_ROLE_GAMES) insight = { kind: 'add-role', text: `${hero.localized_name}: ${record}. In your pool but in no position group, so position picks skip it.` };
    }
    if (!insight) continue;
    const key = `${insight.kind}:${row.heroId}`;
    if (dismissed.has(key)) continue;
    insights.push({ key, ...insight, heroId: row.heroId, games: row.games, wins: row.wins, positions });
  }
  return insights.sort((a, b) => b.games - a.games || a.heroId - b.heroId).slice(0, limit);
}

module.exports = { poolInsights, MIN_POOL_GAMES, MIN_ROLE_GAMES };
