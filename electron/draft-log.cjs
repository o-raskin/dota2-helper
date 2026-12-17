'use strict';

const fs = require('node:fs');
const path = require('node:path');

/*
 * After-game log: each draft where your hero is known, what the shortlist said
 * before you picked, and the result once OpenDota lists the match. It only
 * counts outcomes; nothing here changes the ranking.
 */
const MAX_ENTRIES = 500;
const MATCH_BEFORE_S = 10 * 60, MATCH_AFTER_S = 40 * 60;
// A ranked match that has not appeared after three days will not settle.
const GIVE_UP_MS = 3 * 24 * 60 * 60 * 1000;

const heroId = value => Number.isInteger(value) && value > 0 && value < 10000;
const heroList = (value, max) => (Array.isArray(value) ? value : []).filter(heroId).slice(0, max);

function cleanEntry(raw) {
  if (!raw || typeof raw !== 'object' || !heroId(raw.myHero) || typeof raw.key !== 'string' || !Number.isFinite(Date.parse(raw.at))) return null;
  const top = (Array.isArray(raw.top) ? raw.top : []).filter(row => Array.isArray(row) && heroId(row[0]) && Number.isFinite(row[1]))
    .slice(0, 5).map(([id, edge]) => [id, Math.round(edge * 10) / 10]);
  return {
    key: raw.key.slice(0, 80), at: new Date(Date.parse(raw.at)).toISOString(), myHero: raw.myHero,
    patch: typeof raw.patch === 'string' ? raw.patch.slice(0, 20) : null,
    role: ['any', '1', '2', '3', '4', '5'].includes(raw.role) ? raw.role : 'any',
    side: ['radiant', 'dire'].includes(raw.side) ? raw.side : 'unknown',
    allies: heroList(raw.allies, 5), enemies: heroList(raw.enemies, 5), banned: heroList(raw.banned, 40),
    // Your hero's place in the shortlist before you picked (1 = first), or null when it was not a candidate.
    rank: Number.isInteger(raw.rank) && raw.rank > 0 ? raw.rank : null,
    candidates: Number.isInteger(raw.candidates) && raw.candidates >= 0 ? raw.candidates : 0,
    top,
    matchId: /^\d{1,20}$/.test(String(raw.matchId ?? '')) ? String(raw.matchId) : null,
    result: ['win', 'loss', 'unknown'].includes(raw.result) ? raw.result : null,
    // ChatGPT's pick and backups when you asked before picking.
    chat: heroId(raw.chat?.pick) ? { pick: raw.chat.pick, backups: heroList(raw.chat.backups, 3) } : null,
  };
}

function createDraftLog({ file, now = () => Date.now() }) {
  let entries = [];

  function load() {
    try {
      if (fs.statSync(file).size > 4 * 1024 * 1024) return;
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      entries = (Array.isArray(data?.entries) ? data.entries : []).map(cleanEntry).filter(Boolean).slice(-MAX_ENTRIES);
    } catch { entries = []; }
  }
  function persist() {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.tmp`;
    fs.writeFileSync(temp, JSON.stringify({ version: 1, entries }, null, 1), 'utf8');
    fs.renameSync(temp, file);
  }

  /**
   * Add the entry for this draft, or update it. The shortlist rank stays from
   * the moment you picked unless your hero changed (a corrected pick).
   */
  function record(raw) {
    const entry = cleanEntry({ at: new Date(now()).toISOString(), ...raw });
    if (!entry) return null;
    const index = entries.findIndex(old => old.key === entry.key);
    if (index >= 0) {
      const old = entries[index];
      const same = old.myHero === entry.myHero;
      entries[index] = { ...entry, at: old.at, rank: same ? old.rank : entry.rank, candidates: same ? old.candidates : entry.candidates,
        top: same ? old.top : entry.top, matchId: entry.matchId || old.matchId, result: same ? old.result : null,
        chat: same ? old.chat || entry.chat : entry.chat };
    } else {
      entries.push(entry);
      if (entries.length > MAX_ENTRIES) entries = entries.slice(-MAX_ENTRIES);
    }
    persist();
    return entries.find(old => old.key === entry.key);
  }

  /** Remove this draft's entry (for example when you unmark your hero). */
  function forget(key) {
    const before = entries.length;
    entries = entries.filter(entry => entry.key !== key);
    if (entries.length !== before) persist();
  }

  /**
   * Settle results from your recent ranked games: { matchId, startTime, heroId, won }.
   * The game feed's match ID decides when known; otherwise the closest game
   * on the same hero that started near the draft.
   */
  function resolve(matches) {
    const games = (Array.isArray(matches) ? matches : []).filter(row => row && heroId(row.heroId)
      && Number.isSafeInteger(row.matchId) && Number.isFinite(row.startTime) && typeof row.won === 'boolean');
    let changed = 0;
    for (const entry of entries) {
      if (entry.result) continue;
      const at = Date.parse(entry.at) / 1000;
      const match = entry.matchId ? games.find(row => String(row.matchId) === entry.matchId)
        : games.filter(row => row.heroId === entry.myHero && row.startTime >= at - MATCH_BEFORE_S && row.startTime <= at + MATCH_AFTER_S)
          .sort((a, b) => Math.abs(a.startTime - at) - Math.abs(b.startTime - at))[0];
      if (match && match.heroId === entry.myHero) {
        Object.assign(entry, { result: match.won ? 'win' : 'loss', matchId: String(match.matchId) });
        changed++;
      } else if (now() - Date.parse(entry.at) > GIVE_UP_MS) {
        entry.result = 'unknown';
        changed++;
      }
    }
    if (changed) persist();
    return changed;
  }

  function pending(maxAgeMs = 12 * 60 * 60 * 1000) {
    return entries.filter(entry => !entry.result && now() - Date.parse(entry.at) < maxAgeMs).length;
  }

  function summary() {
    const record = test => {
      const rows = entries.filter(entry => ['win', 'loss'].includes(entry.result) && test(entry));
      const wins = rows.filter(entry => entry.result === 'win').length;
      return { wins, losses: rows.length - wins };
    };
    return {
      logged: entries.length,
      settled: entries.filter(entry => ['win', 'loss'].includes(entry.result)).length,
      waiting: entries.filter(entry => !entry.result).length,
      first: record(entry => entry.rank === 1),
      topFive: record(entry => entry.rank >= 2 && entry.rank <= 5),
      other: record(entry => !entry.rank || entry.rank > 5),
      asked: entries.filter(entry => entry.chat).length,
      tookChat: record(entry => entry.chat?.pick === entry.myHero),
      ignoredChat: record(entry => entry.chat && entry.chat.pick !== entry.myHero),
      recent: entries.slice(-5).reverse().map(entry => ({ key: entry.key, at: entry.at, myHero: entry.myHero, rank: entry.rank, result: entry.result, matchId: entry.matchId, chatPick: entry.chat?.pick || null })),
    };
  }

  return { load, record, forget, resolve, pending, summary, entries: () => entries.map(entry => ({ ...entry })) };
}

module.exports = { createDraftLog, MAX_ENTRIES };
