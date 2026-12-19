'use strict';

const fs = require('node:fs');
const path = require('node:path');

const LIMIT = 100;
const MODES = new Set(['ranked', 'unranked', 'turbo', 'bots']);
const STATUSES = new Set(['pending', 'answered', 'failed', 'cancelled', 'interrupted']);
const text = (value, limit) => typeof value === 'string' ? value.slice(0, limit) : '';
const hero = value => Number.isInteger(value) && value > 0 && value < 10000 ? value : null;
const heroes = (value, limit) => (Array.isArray(value) ? value : []).map(hero).filter(Boolean).slice(0, limit);
const timestamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
const milliseconds = value => Number.isFinite(value) && value >= 0 ? Math.round(value) : null;

function clean(value) {
  if (!value || !/^[a-f0-9-]{36}$/.test(value.id) || !timestamp(value.startedAt) || !MODES.has(value.mode)) return null;
  return {
    id: value.id, startedAt: timestamp(value.startedAt), finishedAt: timestamp(value.finishedAt), elapsedMs: milliseconds(value.elapsedMs),
    beforeAskMs: milliseconds(value.beforeAskMs), firstAnswerMs: milliseconds(value.firstAnswerMs),
    secondsLeft: Number.isInteger(value.secondsLeft) && value.secondsLeft >= 0 && value.secondsLeft <= 180 ? value.secondsLeft : null,
    draftKey: text(value.draftKey, 80), mode: value.mode, kind: ['plan', 'review'].includes(value.kind) ? value.kind : 'pick', auto: value.auto === true,
    role: /^[1-5]$/.test(value.role) ? String(value.role) : 'any', side: ['radiant', 'dire'].includes(value.side) ? value.side : 'unknown',
    patch: text(value.patch, 30), sample: text(value.sample, 120), model: text(value.model, 64), effort: text(value.effort, 20),
    // Entries from before Claude was added were all ChatGPT.
    provider: value.provider === 'claude' ? 'claude' : 'chatgpt',
    allies: heroes(value.allies, 5), enemies: heroes(value.enemies, 5), bans: heroes(value.bans, 40), myHero: hero(value.myHero),
    screenshot: ['requested', 'attached', 'unavailable'].includes(value.screenshot) ? value.screenshot : 'off',
    prompt: text(value.prompt, 250000), answer: text(value.answer, 20000), pick: hero(value.pick), backups: heroes(value.backups, 3),
    status: STATUSES.has(value.status) ? value.status : 'interrupted', detail: text(value.detail, 400),
  };
}

function createAdviceLog({ file, now = () => Date.now() }) {
  let entries = [], error = null;

  function persist() {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const temp = `${file}.tmp`;
      fs.writeFileSync(temp, JSON.stringify({ version: 1, entries }, null, 1), { mode: 0o600 });
      fs.renameSync(temp, file);
      error = null;
    } catch { error = 'Could not save the local advice history.'; }
  }

  function load() {
    try {
      if (fs.statSync(file).size > 64 * 1024 * 1024) throw new Error('History exceeds size limit');
      const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
      const rows = Array.isArray(stored.entries) ? stored.entries : [];
      entries = rows.slice(-LIMIT).map(clean).filter(Boolean);
      const unfinished = entries.filter(row => row.status === 'pending');
      if (unfinished.length) {
        for (const row of unfinished) Object.assign(row, { status: 'interrupted', detail: 'Draft Desk closed before the request finished.' });
        persist();
      }
    } catch (failure) {
      if (failure.code !== 'ENOENT') error = 'Could not read the local advice history.';
    }
  }

  function start(data) {
    const entry = clean({ ...data, startedAt: new Date(now()).toISOString(), status: 'pending' });
    if (!entry) return;
    entries = [...entries, entry].slice(-LIMIT);
    persist();
  }

  function update(id, patch) {
    const index = entries.findIndex(row => row.id === id && row.status === 'pending');
    if (index < 0) return;
    const entry = entries[index];
    const ended = patch.status && patch.status !== 'pending';
    const at = now();
    entries[index] = clean({ ...entry, ...patch, ...(ended ? {
      finishedAt: new Date(at).toISOString(), elapsedMs: Math.max(0, at - Date.parse(entry.startedAt)),
    } : {}) });
    persist();
  }

  return {
    load, start, update,
    summary: () => ({ total: entries.length, error }),
    list: () => entries.slice().reverse().map(({ prompt: _prompt, answer: _answer, ...row }) => row),
    get: id => entries.find(row => row.id === id) || null,
  };
}

module.exports = { createAdviceLog };
