'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

// Answers from STRATZ and OpenDota, kept on disk so a restart does not ask again.
// One JSON file per answer: { key, at, until, value }. The cache is optional:
// a file that cannot be read or written only means one more request.
const HOUR = 3600_000;
const WEEK = 7 * 24 * HOUR;

/**
 * How long an answer for a patch stays fresh: half the patch's age, from 6 hours
 * up to a week. Early in a patch the samples still grow quickly; later a week-old
 * table is as good as a new one.
 */
function cacheLife(since, at = Date.now()) {
  const age = at - since * 1000;
  return Math.min(WEEK, Math.max(6 * HOUR, Number.isFinite(age) ? age / 2 : 0));
}

function createDiskCache({ dir, maxEntries = 300, keepStale = 4 * WEEK, now = Date.now } = {}) {
  const file = key => path.join(dir, crypto.createHash('sha256').update(key).digest('hex').slice(0, 32) + '.json');
  const remove = name => { try { fs.unlinkSync(name); } catch {} };
  function entries() {
    let names = [];
    try { names = fs.readdirSync(dir).filter(name => name.endsWith('.json')); } catch { return []; }
    return names.map(name => {
      const full = path.join(dir, name);
      try { return { full, at: fs.statSync(full).mtimeMs }; } catch { return null; }
    }).filter(Boolean);
  }
  return {
    /**
     * The saved answer and its dates, also past `until`: an old answer still beats an
     * error. Null when nothing readable is saved for this key.
     */
    get(key) {
      if (!dir) return null;
      const name = file(key);
      try {
        const entry = JSON.parse(fs.readFileSync(name, 'utf8'));
        if (entry?.key === key && Number.isFinite(entry.at) && Number.isFinite(entry.until) && entry.value !== undefined) return entry;
      } catch (error) {
        if (error.code === 'ENOENT') return null;
      }
      remove(name);
      return null;
    },
    /** Keep an answer until the given time. */
    set(key, value, until) {
      if (!dir) return;
      const name = file(key), temp = `${name}.${process.pid}.tmp`;
      try {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(temp, JSON.stringify({ key, at: now(), until, value }), 'utf8');
        fs.renameSync(temp, name);
      } catch {
        remove(temp);
        return;
      }
      const all = entries();
      if (all.length > maxEntries) for (const old of all.sort((a, b) => a.at - b.at).slice(0, all.length - maxEntries)) remove(old.full);
    },
    /** Drop answers saved more than `keepStale` ago, and unfinished writes. */
    prune() {
      if (!dir) return;
      try {
        for (const name of fs.readdirSync(dir)) if (name.endsWith('.tmp')) remove(path.join(dir, name));
      } catch { return; }
      for (const entry of entries()) if (now() - entry.at > keepStale) remove(entry.full);
    },
    /** Forget every saved answer. */
    clear() {
      if (dir) try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    },
  };
}

module.exports = { createDiskCache, cacheLife, WEEK };
