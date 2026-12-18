const API = 'https://api.opendota.com/api';
const PATCH_URL = 'https://www.dota2.com/datafeed/patchnoteslist?language=english';
const NEWS_URL = 'https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/?appid=570&count=50&maxlength=1&feeds=steam_community_announcements';
const MATCH_URL = `${API}/publicMatches`;
const EXPLORER_URL = `${API}/explorer`;
const AGGREGATE_URL = `${API}/heroStats`;
const USER_AGENT = 'DraftDesk/1.10';
const MIN_META_MATCHES = 150;
// The rank band is used once it holds this many matches; otherwise all ranks.
const MIN_BAND_MATCHES = 15000;
const PROBES = 48, PROBE_STEP = 2000000;
const WINDOWS = 48, PER_WINDOW = 500, WINDOW_SPAN = 200000, BUCKET_SECONDS = 3 * 3600;

async function json(url, source, timeout = 10000) {
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(timeout),
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
    });
    if (!response.ok) throw new Error(`${source} returned HTTP ${response.status}.`);
    return await response.json();
  } catch (error) {
    // Name the service in network failures, which otherwise read "fetch failed".
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') throw new Error(`${source} timed out.`);
    if (error instanceof SyntaxError) throw new Error(`${source} returned an unreadable response.`);
    if (error instanceof TypeError) throw new Error(`${source} could not be reached.`);
    throw error;
  }
}

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

/** The OpenDota explorer fails now and then; retry it, except on a rate limit. */
async function withRetry(task, { attempts = 3, delays = [2000, 5000], wait = delay } = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await task();
    } catch (error) {
      if (attempt >= attempts || error.message.includes('HTTP 429')) throw error;
      await wait(delays[Math.min(attempt, delays.length) - 1]);
    }
  }
}

async function explorer(sql, source, timeout) {
  const result = await json(`${EXPLORER_URL}?sql=${encodeURIComponent(sql)}`, source, timeout);
  if (result?.err) throw new Error(`${source} failed: ${String(result.err).slice(0, 160)}`);
  if (!Array.isArray(result?.rows)) throw new Error(`${source} returned an unexpected response.`);
  return result.rows;
}

function countHero(rows, heroId, won) {
  const counts = rows.get(heroId) || { heroId, games: 0, wins: 0 };
  counts.games++;
  if (won) counts.wins++;
  rows.set(heroId, counts);
}

function rankedAllPick(match) {
  return match?.lobby_type === 7 && match.game_mode === 22
    && match.duration >= 600 && typeof match.radiant_win === 'boolean';
}

function validAccount(accountId) {
  if (accountIdFromProfile(accountId) !== accountId) throw new Error('Invalid Dota account ID.');
}

async function fetchHistory(accountId) {
  const rows = await fetchRankedHistory(accountId, 100);
  return {
    accountId, source: 'OpenDota', fetchedAt: new Date().toISOString(),
    scope: 'Up to 100 recent public ranked All Pick matches for your account',
    newest: rows[0]?.start_time || 0, ...summarizeHistory(rows),
    // The latest games settle results in the draft log.
    recent: rows.slice(0, 30).map(row => ({ matchId: row.match_id, startTime: row.start_time, heroId: row.hero_id,
      side: row.player_slot < 5 ? 'radiant' : 'dire', duration: row.duration,
      kills: row.kills, deaths: row.deaths, assists: row.assists,
      won: row.radiant_win === (row.player_slot < 5) })),
  };
}

async function fetchMatchDetails(matchId) {
  if (!/^[1-9]\d{0,19}$/.test(String(matchId))) throw new Error('Invalid match ID.');
  return json(`${API}/matches/${matchId}`, 'OpenDota match', 8000);
}

// Explorer's parsed player timelines are a separate league sample. The large
// public_matches table used for the draft has no per-minute player stats.
async function fetchTimingRows(heroId, since) {
  if (!Number.isSafeInteger(heroId) || heroId < 1 || !Number.isSafeInteger(since) || since < 1) {
    throw new Error('Invalid timing query.');
  }
  return explorer(`SELECT m.match_id, m.start_time, m.duration, p.hero_id, p.lane_role,
      p.times, p.lh_t, p.gold_t, p.xp_t, p.purchase_log, lane.partners, lane.partner_lh
    FROM matches m JOIN player_matches p USING (match_id)
    CROSS JOIN LATERAL (
      SELECT count(*)::int AS partners, max(q.lh_t[array_position(q.times,600)]) AS partner_lh
      FROM player_matches q WHERE q.match_id = p.match_id AND q.player_slot <> p.player_slot
        AND (q.player_slot < 128) = (p.player_slot < 128) AND q.lane_role = p.lane_role
    ) lane
    WHERE m.start_time >= ${since} AND m.duration >= 900 AND m.leagueid > 0
      AND m.game_mode IN (2,22) AND m.radiant_win IS NOT NULL AND p.hero_id = ${heroId}
      AND p.times IS NOT NULL AND p.lh_t IS NOT NULL AND p.gold_t IS NOT NULL AND p.xp_t IS NOT NULL
    ORDER BY m.match_id DESC LIMIT 300`, 'OpenDota league timings', 15000);
}

async function fetchLiveMatches() {
  const rows = await json(`${API}/live`, 'OpenDota live games', 4500);
  return Array.isArray(rows) ? rows : [];
}

/** Rank medal from the public OpenDota profile (only rank_tier is kept). */
async function fetchPlayer(accountId) {
  validAccount(accountId);
  const profile = await json(`${API}/players/${accountId}`, 'OpenDota profile');
  const rankTier = Number(profile?.rank_tier);
  return { accountId, rankTier: Number.isInteger(rankTier) && rankTier >= 10 && rankTier <= 89 ? rankTier : null,
    fetchedAt: new Date().toISOString() };
}

/** Ranked games and wins per hero over the last year. */
async function fetchHeroTotals(accountId, days = 365) {
  validAccount(accountId);
  const rows = await json(`${API}/players/${accountId}/heroes?date=${days}&lobby_type=7`, 'OpenDota hero totals');
  if (!Array.isArray(rows)) throw new Error('OpenDota returned unexpected hero totals.');
  const heroes = rows.flatMap(row => {
    const heroId = Number(row?.hero_id), games = Number(row?.games), wins = Number(row?.win);
    if (!Number.isInteger(heroId) || heroId < 1 || !Number.isInteger(games) || games < 1
      || !Number.isInteger(wins) || wins < 0 || wins > games) return [];
    const lastPlayed = Number(row.last_played);
    return [{ heroId, games, wins, lastPlayed: Number.isSafeInteger(lastPlayed) && lastPlayed > 0 ? lastPlayed : 0 }];
  }).sort((a, b) => b.games - a.games || a.heroId - b.heroId).slice(0, 300);
  return { accountId, days, source: 'OpenDota', fetchedAt: new Date().toISOString(),
    scope: `Public ranked games per hero over the last ${days} days`, heroes };
}

/**
 * Your ranked games per hero over the last year in matches where one enemy
 * hero was on the other team, plus your overall record against that hero.
 */
async function fetchVsRecords(accountId, enemyId, days = 365) {
  validAccount(accountId);
  if (!Number.isInteger(enemyId) || enemyId < 1 || enemyId > 1000) throw new Error('Invalid hero ID.');
  const rows = await json(`${API}/players/${accountId}/heroes?date=${days}&lobby_type=7&against_hero_id=${enemyId}`, 'OpenDota matchup record');
  if (!Array.isArray(rows)) throw new Error('OpenDota returned an unexpected matchup record.');
  const count = (games, wins) => Number.isInteger(games) && games > 0 && Number.isInteger(wins) && wins >= 0 && wins <= games;
  const heroes = rows.flatMap(row => {
    const heroId = Number(row?.hero_id), games = Number(row?.games), wins = Number(row?.win);
    return Number.isInteger(heroId) && heroId > 0 && count(games, wins) ? [{ heroId, games, wins }] : [];
  }).sort((a, b) => b.games - a.games || a.heroId - b.heroId).slice(0, 300);
  const own = rows.find(row => Number(row?.hero_id) === enemyId);
  const against = Number(own?.against_games), againstWins = Number(own?.against_win);
  return { enemyId, days, heroes, fetchedAt: new Date().toISOString(),
    overall: count(against, againstWins) ? { games: against, wins: againstWins } : null };
}

function recentRankedHistory(rows, limit) {
  const seen = new Set(), recent = [];
  for (const row of rows.slice().sort((a, b) => (b?.start_time || 0) - (a?.start_time || 0) || (b?.match_id || 0) - (a?.match_id || 0))) {
    if (!rankedAllPick(row) || !Number.isSafeInteger(row.match_id) || row.match_id < 1 || seen.has(row.match_id)
      || !Number.isSafeInteger(row.start_time) || row.start_time <= 0
      || !Number.isInteger(row.hero_id) || row.hero_id < 1 || !Number.isInteger(row.player_slot)
      || !((row.player_slot >= 0 && row.player_slot < 5) || (row.player_slot >= 128 && row.player_slot < 133))) continue;
    seen.add(row.match_id);
    recent.push(row);
    if (recent.length === limit) break;
  }
  return recent;
}

function summarizeHistory(rows) {
  const counts = new Map();
  for (const row of rows) {
    countHero(counts, row.hero_id, row.radiant_win === (row.player_slot < 5));
  }
  return { matches: rows.length, heroes: [...counts.values()].sort((a, b) => b.games - a.games || a.heroId - b.heroId) };
}

async function fetchRankedHistory(accountId, limit) {
  validAccount(accountId);
  const url = `${API}/players/${accountId}/matches?limit=${limit}&lobby_type=7&game_mode=22&significant=1`;
  const rows = await json(url, 'OpenDota');
  if (!Array.isArray(rows)) throw new Error('OpenDota returned an unexpected match history.');
  let recent = recentRankedHistory(rows, limit);
  if (rows.length === limit && recent.length < limit) {
    const more = await json(`${url}&offset=${limit}`, 'OpenDota').catch(() => []);
    if (Array.isArray(more)) recent = recentRankedHistory([...rows, ...more], limit);
  }
  return recent;
}

async function fetchOpponentHistory(accountId, before = null) {
  let rows;
  if (before === null) rows = await fetchRankedHistory(accountId, 50);
  else {
    validAccount(accountId);
    if (!Number.isSafeInteger(before) || before <= 0) throw new Error('Missing match start.');
    const url = `${API}/players/${accountId}/matches?limit=100&lobby_type=7&game_mode=22&significant=1`;
    const games = [];
    for (let offset = 0; offset < 300; offset += 100) {
      const page = await json(url + (offset ? '&offset=' + offset : ''), 'OpenDota');
      if (!Array.isArray(page)) throw new Error('Invalid history.');
      games.push(...page.filter(row => Number.isInteger(row?.duration) && row.start_time + row.duration < before));
      rows = recentRankedHistory(games, 50);
      if (page.length < 100 || rows.length >= 50) break;
    }
  }
  return { last20: summarizeHistory(rows.slice(0, 20)), last50: summarizeHistory(rows),
    newest: rows[0]?.start_time || 0, fetchedAt: new Date().toISOString() };
}

async function fetchPatch() {
  const [result, announcements] = await Promise.all([
    json(PATCH_URL, 'Valve'),
    json(NEWS_URL, 'Steam News').catch(() => null),
  ]);
  const now = Date.now() / 1000;
  const candidates = (Array.isArray(result?.patches) ? result.patches : []).filter(row =>
    /^\d+\.\d+[a-z]?$/.test(row?.patch_name) && Number.isSafeInteger(row.patch_timestamp)
    && row.patch_timestamp > 0 && row.patch_timestamp <= now);
  const latest = candidates.sort((a, b) => b.patch_timestamp - a.patch_timestamp)[0];
  if (!latest) throw new Error('Valve’s latest gameplay patch was unavailable.');
  const items = announcements?.appnews?.newsitems || [];
  const published = items.find(item => typeof item?.title === 'string' && /gameplay (patch|update)/i.test(item.title)
    && item.title.match(/\b\d+\.\d+[a-z]?\b/i)?.[0]?.toLowerCase() === latest.patch_name
    && Number.isSafeInteger(item.date) && Math.abs(item.date - latest.patch_timestamp) < 86400 && item.date <= now);
  // The patch list timestamps start Valve's calendar day. Use the dated
  // release announcement, or skip the first day if that announcement is unavailable.
  const since = published?.date ?? latest.patch_timestamp + 86400;
  return { name: latest.patch_name, since, checkedAt: new Date().toISOString() };
}

async function fetchHeroAggregates(heroes) {
  const result = await json(AGGREGATE_URL, 'OpenDota hero aggregates');
  if (!Array.isArray(result) || result.length < 100) throw new Error('OpenDota returned an unexpected hero catalogue.');
  const known = new Set(heroes.map(hero => hero.id));
  const fields = ['pro_pick', 'pro_win', 'turbo_picks', 'turbo_wins'];
  for (let rank = 1; rank <= 8; rank++) fields.push(`${rank}_pick`, `${rank}_win`);
  const heroStats = result.filter(row => known.has(row?.id)).map(row =>
    Object.fromEntries(['id', ...fields].filter(field => Number.isSafeInteger(row[field])).map(field => [field, row[field]])));
  return { source: 'OpenDota', sourceUrl: AGGREGATE_URL, fetchedAt: new Date().toISOString(), heroStats, error: null };
}

/** Count a list of API match rows (ranked All Pick on this patch only). */
function summarizeMatches(rows, patch) {
  const table = createMatchTable();
  for (const row of rows) {
    if (!rankedAllPick(row) || !(row.start_time >= patch.since)) continue;
    table.add(recordFromRow(row));
  }
  return { patch: patch.name, patchSince: patch.since, ...table.aggregate({ since: patch.since }) };
}

/** Match ID → start time samples covering about six weeks, newest first. */
async function fetchTimeline() {
  const rows = await explorer(`WITH head AS (SELECT max(match_id) AS id FROM public_matches)
    SELECT p.id AS probe, (SELECT start_time FROM public_matches WHERE match_id <= p.id ORDER BY match_id DESC LIMIT 1) AS t
    FROM head CROSS JOIN generate_series(0, ${PROBES - 1}) AS g(i) CROSS JOIN LATERAL (SELECT head.id - g.i * ${PROBE_STEP}::bigint AS id) AS p`,
  'OpenDota match timeline', 20000);
  const points = rows.map(row => ({ id: Number(row.probe), t: Number(row.t) }))
    .filter(point => Number.isSafeInteger(point.id) && point.id > 0 && Number.isSafeInteger(point.t) && point.t > 0)
    .sort((a, b) => a.t - b.t || a.id - b.id);
  if (points.length < 2) throw new Error('OpenDota did not return a match timeline.');
  return points;
}

function idAtTime(timeline, time) {
  if (time <= timeline[0].t) return timeline[0].id;
  for (let i = 1; i < timeline.length; i++) {
    const a = timeline[i - 1], b = timeline[i];
    if (time <= b.t) return Math.round(a.id + (b.id - a.id) * (time - a.t) / Math.max(1, b.t - a.t));
  }
  return timeline.at(-1).id;
}

/**
 * Choose match-ID cursors for the next batch: the patch is split into
 * three-hour buckets and the buckets with the fewest stored matches go first,
 * so repeated refreshes spread the sample across the whole patch.
 */
function planCursors({ since, now, timeline, storedTimes = [], windows = WINDOWS, bucketSeconds = BUCKET_SECONDS, random = Math.random }) {
  const start = Math.max(since, timeline[0].t);
  const end = Math.min(now, timeline.at(-1).t) - 600;
  if (!(end > start)) return [];
  const count = Math.max(1, Math.ceil((end - start) / bucketSeconds));
  const stored = new Array(count).fill(0);
  for (const time of storedTimes) {
    const bucket = Math.floor((time - start) / bucketSeconds);
    if (bucket >= 0 && bucket < count) stored[bucket]++;
  }
  const order = stored.map((games, index) => ({ games, index }));
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  order.sort((a, b) => a.games - b.games);
  return order.slice(0, windows).map(({ index }) => {
    const time = Math.min(end, start + (index + random()) * bucketSeconds);
    return idAtTime(timeline, time);
  }).sort((a, b) => b - a);
}

/** Up to PER_WINDOW ranked All Pick matches ending at each cursor. */
async function fetchWindows(cursors, since) {
  if (!cursors.length) return [];
  const fields = 'match_id, start_time, avg_rank_tier, radiant_win, radiant_team, dire_team';
  const rows = await explorer(`SELECT ${fields} FROM unnest(ARRAY[${cursors.map(Number).filter(Number.isSafeInteger).join(',')}]::bigint[]) AS c(cursor_id)
    CROSS JOIN LATERAL (
      SELECT ${fields} FROM public_matches
      WHERE match_id <= c.cursor_id AND match_id > c.cursor_id - ${WINDOW_SPAN}
        AND lobby_type = 7 AND game_mode = 22 AND duration >= 600 AND start_time >= ${Math.floor(since)}
      ORDER BY match_id DESC LIMIT ${PER_WINDOW}
    ) AS sampled`, 'OpenDota ranked sample', 60000);
  return rows.filter(row => typeof row?.radiant_win === 'boolean' && row.start_time >= since);
}

/** Public match list pages: a small fallback when the explorer is unavailable. */
async function fetchRecentPages(since) {
  const head = await json(MATCH_URL, 'OpenDota');
  const latestId = head?.[0]?.match_id;
  if (!Number.isSafeInteger(latestId) || latestId < 1) throw new Error('OpenDota did not return a match cursor.');
  const offsets = [3000, 8000, 16000, 32000, 64000, 100000, 400000, 1500000];
  const pages = await Promise.allSettled(offsets.map(offset =>
    json(`${MATCH_URL}?less_than_match_id=${latestId - offset}`, 'OpenDota')));
  const rows = pages.flatMap(page => page.status === 'fulfilled' && Array.isArray(page.value) ? page.value : []);
  return [...head, ...rows].filter(row => rankedAllPick(row) && row.start_time >= since);
}

/**
 * Add more ranked matches for this patch to the store; returns how many.
 * batches: explorer batches of up to WINDOWS × PER_WINDOW matches.
 * If the explorer still fails after retries, the store gets the
 * recent public matches, and the error is thrown anyway so the app reports it.
 */
async function topUpStore(store, patch, { batches = 1, now = Date.now() / 1000, wait } = {}) {
  let added = 0;
  try {
    const timeline = await withRetry(fetchTimeline, { wait });
    for (let batch = 0; batch < batches; batch++) {
      const planned = planCursors({ since: patch.since, now, timeline, storedTimes: store.table().startTimes() });
      const cursors = [...new Set([timeline.at(-1).id, ...planned])].slice(0, WINDOWS);
      const rows = await withRetry(() => fetchWindows(cursors, patch.since), { wait });
      added += store.addRows(rows.filter(row => row.start_time <= now));
    }
    return added;
  } catch (error) {
    if (!error.message.includes('HTTP 429')) {
      store.addRows(await fetchRecentPages(patch.since).catch(() => []));
    }
    throw error;
  }
}

/**
 * Plain counts for the draft engine: the player's rank band when it holds
 * enough matches (all ranks otherwise), plus all-rank hero totals.
 */
function buildMeta(table, { patch, rankTier = null, fetchedAt = null, minBandMatches = MIN_BAND_MATCHES, now = Math.floor(Date.now()/1000) } = {}) {
  if (!table || !patch) return null;
  const all = table.aggregate({ since: patch.since, until: now + 1 });
  if (all.matches < MIN_META_MATCHES) return null;
  const band = rankBand(rankTier);
  let scoped = null;
  if (band) {
    const inBand = table.aggregate({ since: patch.since, medals: new Set(band.medals), until: now + 1 });
    if (inBand.matches >= minBandMatches) scoped = { ...inBand, scope: { kind: 'band', medals: band.medals, label: band.label, rankTier } };
  }
  const base = scoped || { ...all, scope: { kind: 'all', label: 'All ranks', rankTier,
    ...(band ? { note: `Fewer than ${minBandMatches.toLocaleString('en-US')} matches in ${band.label} yet` } : {}) } };
  const day = 86400;
  const sample = (days, end = now + 1) => table.aggregate({ since: Math.max(patch.since, now - days * day), until: end,
    medals: scoped ? new Set(band.medals) : null, pairs: false });
  const three = sample(3), seven = sample(7), previous = sample(6, now - 3 * day);
  const windows = { three: three.matches, seven: seven.matches, previous: previous.matches, asOf: now };
  const trends = {};
  for (const [key, view] of Object.entries({ three, seven, previous })) {
    for (const row of view.heroes) {
      const hero = trends[row.heroId] ||= {};
      hero[key] = { games: row.games, wins: row.wins, presence: row.games / view.matches };
    }
  }
  return { patch: patch.name, patchSince: patch.since, source: 'OpenDota public ranked All Pick matches', windows, trends,
    sourceUrl: EXPLORER_URL, fetchedAt, totalMatches: all.matches, allHeroes: all.heroes, ...base };
}

module.exports = { fetchHistory, fetchMatchDetails, fetchTimingRows, fetchLiveMatches, fetchOpponentHistory, fetchVsRecords, fetchPatch, fetchHeroAggregates, fetchPlayer, fetchHeroTotals,
  topUpStore, buildMeta, planCursors, idAtTime, summarizeMatches, recentRankedHistory, summarizeHistory, rankedAllPick, MIN_META_MATCHES };
const { accountIdFromProfile } = require('../core/opponents.cjs');
const { createMatchTable, recordFromRow, rankBand } = require('../core/match-table.cjs');
