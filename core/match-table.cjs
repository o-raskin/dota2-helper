'use strict';

/*
 * Compact table of public ranked All Pick matches and the plain counts drawn
 * from it: hero games/wins, hero-vs-hero records (opposing teams) and
 * hero-with-hero records (same team). Nothing here is fitted or tuned.
 *
 * One record is 34 bytes: float64 match ID, uint32 start time, uint8 average
 * rank tier (0 = unknown), uint8 Radiant win, ten uint16 hero IDs
 * (Radiant first). 100,000 matches take about 3.4 MB.
 */
const RECORD_BYTES = 34;
const MAX_HERO_ID = 1023;
const pairKey = (a, b) => Math.min(a, b) * 65536 + Math.max(a, b);

function validLineup(radiant, dire) {
  if (!Array.isArray(radiant) || !Array.isArray(dire) || radiant.length !== 5 || dire.length !== 5) return false;
  const lineup = [...radiant, ...dire];
  return lineup.every(id => Number.isInteger(id) && id > 0 && id <= MAX_HERO_ID) && new Set(lineup).size === 10;
}

function createMatchTable(initialCapacity = 1024) {
  let capacity = Math.max(16, initialCapacity | 0);
  let size = 0;
  let ids = new Float64Array(capacity);
  let times = new Uint32Array(capacity);
  let ranks = new Uint8Array(capacity);
  let results = new Uint8Array(capacity);
  let lineups = new Uint16Array(capacity * 10);
  const seen = new Set();

  function grow(minimum) {
    if (minimum <= capacity) return;
    let next = capacity;
    while (next < minimum) next *= 2;
    const copy = (Type, old, width = 1) => { const array = new Type(next * width); array.set(old.subarray(0, size * width)); return array; };
    ids = copy(Float64Array, ids); times = copy(Uint32Array, times); ranks = copy(Uint8Array, ranks);
    results = copy(Uint8Array, results); lineups = copy(Uint16Array, lineups, 10);
    capacity = next;
  }

  /** Add one match; returns false for invalid or duplicate matches. */
  function add({ matchId, startTime, avgRankTier, radiantWin, radiant, dire } = {}) {
    if (!Number.isSafeInteger(matchId) || matchId < 1 || seen.has(matchId)) return false;
    if (!Number.isSafeInteger(startTime) || startTime <= 0 || startTime > 0xffffffff) return false;
    if (typeof radiantWin !== 'boolean' || !validLineup(radiant, dire)) return false;
    const rank = Number.isInteger(avgRankTier) && avgRankTier >= 10 && avgRankTier <= 89 ? avgRankTier : 0;
    grow(size + 1);
    ids[size] = matchId; times[size] = startTime; ranks[size] = rank; results[size] = radiantWin ? 1 : 0;
    lineups.set([...radiant, ...dire], size * 10);
    seen.add(matchId);
    size++;
    return true;
  }

  function toBuffer() {
    const buffer = Buffer.alloc(size * RECORD_BYTES);
    for (let i = 0; i < size; i++) {
      const offset = i * RECORD_BYTES;
      buffer.writeDoubleLE(ids[i], offset);
      buffer.writeUInt32LE(times[i], offset + 8);
      buffer.writeUInt8(ranks[i], offset + 12);
      buffer.writeUInt8(results[i], offset + 13);
      for (let slot = 0; slot < 10; slot++) buffer.writeUInt16LE(lineups[i * 10 + slot], offset + 14 + slot * 2);
    }
    return buffer;
  }

  /** Append records from a buffer written by toBuffer; returns how many were added. */
  function addBuffer(buffer) {
    let added = 0;
    const count = Math.floor(buffer.length / RECORD_BYTES);
    grow(size + count);
    for (let i = 0; i < count; i++) {
      const offset = i * RECORD_BYTES;
      const lineup = Array.from({ length: 10 }, (_, slot) => buffer.readUInt16LE(offset + 14 + slot * 2));
      const rank = buffer.readUInt8(offset + 12);
      if (add({ matchId: buffer.readDoubleLE(offset), startTime: buffer.readUInt32LE(offset + 8), avgRankTier: rank || null,
        radiantWin: buffer.readUInt8(offset + 13) === 1, radiant: lineup.slice(0, 5), dire: lineup.slice(5) })) added++;
    }
    return added;
  }

  function startTimes() { return times.subarray(0, size); }

  // Keep a spread across the patch. Thin out the busiest time buckets first,
  // retaining the freshest games within each bucket. Compact in place so the
  // binary format and the deduplication index survive a rolling refresh.
  function trim(limit, since, bucketSeconds = 10800) {
    if (size <= limit) return;
    const buckets = new Map();
    for (let i = 0; i < size; i++) {
      const bucket = Math.floor((times[i] - since) / bucketSeconds);
      if (!buckets.has(bucket)) buckets.set(bucket, []);
      buckets.get(bucket).push(i);
    }
    const groups = [...buckets].sort(([a], [b]) => b - a).map(([, group]) => group);
    let low = 0, high = size;
    while (low < high) {
      const mid = Math.ceil((high + low) / 2);
      if (groups.reduce((n, group) => n + Math.min(mid, group.length), 0) > limit) high = mid - 1;
      else low = mid;
    }
    let spare = limit - groups.reduce((n, group) => n + Math.min(low, group.length), 0);
    const discard = new Uint8Array(size);
    for (const group of groups) {
      if (group.length <= low) continue;
      const keep = low + (spare > 0 ? 1 : 0);
      if (spare > 0) spare--;
      group.sort((a, b) => times[b] - times[a] || ids[b] - ids[a]);
      for (let i = keep; i < group.length; i++) discard[group[i]] = 1;
    }
    let to = 0;
    for (let i = 0; i < size; i++) {
      if (discard[i]) { seen.delete(ids[i]); continue; }
      if (i !== to) {
        ids[to] = ids[i]; ranks[to] = ranks[i]; results[to] = results[i]; times[to] = times[i];
        lineups.copyWithin(to * 10, i * 10, i * 10 + 10);
      }
      to++;
    }
    size = to;
  }

  /**
   * Count heroes and hero pairs.
   * medals: Set of rank medals (1 Herald … 8 Immortal) to keep; null keeps all.
   * minPairGames: pairs below this sample size are left out of the output.
   */
  function aggregate({ medals = null, since = 0, until = Infinity, minPairGames = 20, pairs = true } = {}) {
    let maxHero = 0;
    for (let i = 0; i < size * 10; i++) if (lineups[i] > maxHero) maxHero = lineups[i];
    const width = maxHero + 1;
    const heroGames = new Uint32Array(width), heroWins = new Uint32Array(width);
    const vsGames = new Uint32Array(width * width), vsWins = new Uint32Array(width * width);
    const withGames = new Uint32Array(width * width), withWins = new Uint32Array(width * width);
    let matches = 0, oldest = Infinity, newest = 0;
    for (let i = 0; i < size; i++) {
      if (times[i] < since || times[i] >= until) continue;
      if (medals && !(ranks[i] && medals.has(Math.floor(ranks[i] / 10)))) continue;
      matches++;
      oldest = Math.min(oldest, times[i]);
      newest = Math.max(newest, times[i]);
      const base = i * 10;
      const radiantWin = results[i] === 1;
      for (let slot = 0; slot < 10; slot++) {
        const hero = lineups[base + slot];
        const won = slot < 5 ? radiantWin : !radiantWin;
        heroGames[hero]++;
        if (won) heroWins[hero]++;
        if (!pairs) continue;
        for (let other = slot + 1; other < 10; other++) {
          const ally = lineups[base + other];
          const sameTeam = (slot < 5) === (other < 5);
          if (sameTeam) {
            withGames[hero * width + ally]++; withGames[ally * width + hero]++;
            if (won) { withWins[hero * width + ally]++; withWins[ally * width + hero]++; }
          } else {
            vsGames[hero * width + ally]++; vsGames[ally * width + hero]++;
            if (won) vsWins[hero * width + ally]++; else vsWins[ally * width + hero]++;
          }
        }
      }
    }
    const heroes = [];
    for (let hero = 1; hero < width; hero++) if (heroGames[hero]) heroes.push({ heroId: hero, games: heroGames[hero], wins: heroWins[hero] });
    // Pair records keep the existing convention: wins belong to the lower hero ID.
    const matchups = {}, synergy = {};
    for (let a = 1; pairs && a < width; a++) {
      for (let b = a + 1; b < width; b++) {
        const against = vsGames[a * width + b];
        if (against >= minPairGames) matchups[pairKey(a, b)] = { games: against, wins: vsWins[a * width + b] };
        const together = withGames[a * width + b];
        if (together >= minPairGames) synergy[pairKey(a, b)] = { games: together, wins: withWins[a * width + b] };
      }
    }
    return { matches, oldest: matches ? oldest : 0, newest, heroes, matchups, synergy };
  }

  return { add, addBuffer, toBuffer, aggregate, startTimes, trim, has: id => seen.has(id), get size() { return size; } };
}

/** Validated API row → table record, or null. */
function recordFromRow(row) {
  if (!row || typeof row !== 'object') return null;
  const matchId = Number(row.match_id);
  const rank = row.avg_rank_tier == null ? null : Number(row.avg_rank_tier);
  return { matchId, startTime: row.start_time, avgRankTier: Number.isInteger(rank) ? rank : null,
    radiantWin: row.radiant_win, radiant: row.radiant_team, dire: row.dire_team };
}

const MEDALS = Object.freeze(['', 'Herald', 'Guardian', 'Crusader', 'Archon', 'Legend', 'Ancient', 'Divine', 'Immortal']);

function rankLabel(rankTier) {
  const tier = Number(rankTier);
  if (!Number.isInteger(tier) || tier < 10 || tier > 89) return null;
  const medal = MEDALS[Math.floor(tier / 10)];
  if (!medal) return null;
  const stars = tier % 10;
  return medal === 'Immortal' || !stars ? medal : `${medal} ${stars}`;
}

/** The player's medal and one medal either side. */
function rankBand(rankTier) {
  const medal = Math.floor(Number(rankTier) / 10);
  if (!Number.isInteger(medal) || medal < 1 || medal > 8) return null;
  const medals = [medal - 1, medal, medal + 1].filter(value => value >= 1 && value <= 8);
  const label = `${MEDALS[medals[0]]}–${MEDALS[medals.at(-1)]}`;
  return { medals, label };
}

module.exports = { createMatchTable, recordFromRow, rankLabel, rankBand, pairKey, RECORD_BYTES, MEDALS };
