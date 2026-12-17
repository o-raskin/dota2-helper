'use strict';

// Keeps the hero list current without a new app build. The bundled catalogue
// is always the base; a startup refresh from OpenDota's public constants adds
// heroes released later, and their portraits are cached for screen recognition.
const fs = require('node:fs');
const path = require('node:path');
const { normalizeHeroes, mergeHeroes } = require('../core/hero-data.cjs');

const CONSTANTS_URL = 'https://api.opendota.com/api/constants/heroes';
const IMAGE_HOST = 'https://cdn.cloudflare.steamstatic.com';
const MAX_JSON_BYTES = 3_000_000;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const MAX_DOWNLOADS = 12;

function isPng(bytes) {
  return bytes.length > 8 && bytes[0] === 0x89 && bytes.subarray(1, 4).toString('latin1') === 'PNG';
}

function createHeroCatalog({ bundled, bundledPortraitDir, cacheDir, fetchImpl = globalThis.fetch, userAgent = 'DraftDesk' } = {}) {
  if (!Array.isArray(bundled) || !bundled.length) throw new TypeError('A bundled hero list is required.');
  const bundledIds = new Set(bundled.map(hero => hero.id));
  const portraitDir = path.join(cacheDir, 'portraits');
  const cacheFile = path.join(cacheDir, 'heroes.json');
  let heroes = bundled;
  let status = { source: 'bundled', count: bundled.length, added: [], checkedAt: null, error: null };

  function added(list) {
    return list.filter(hero => !bundledIds.has(hero.id)).map(hero => ({ id: hero.id, name: hero.localized_name }));
  }
  function bundledPortrait(id) { return path.join(bundledPortraitDir, `${id}.png`); }
  function cachedPortrait(id) { return path.join(portraitDir, `${id}.png`); }

  /** Synchronous startup load of the last successful refresh. */
  function load() {
    try {
      const saved = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
      const cached = normalizeHeroes(saved?.heroes, { minimum: 1 });
      heroes = mergeHeroes(bundled, cached);
      status = { source: 'cache', count: heroes.length, added: added(heroes), checkedAt: saved.fetchedAt || null, error: null };
    } catch { /* No cache yet, or an unreadable one: the bundled list stays. */ }
    return heroes;
  }

  /** Bundled portrait when present, otherwise the cached download. */
  function portraitPath(id) {
    const bundledFile = bundledPortrait(id);
    if (fs.existsSync(bundledFile)) return bundledFile;
    const cached = cachedPortrait(id);
    return fs.existsSync(cached) ? cached : bundledFile;
  }

  async function download(hero) {
    const response = await fetchImpl(`${IMAGE_HOST}${hero.img}`, { signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > MAX_IMAGE_BYTES || !isPng(bytes)) throw new Error('Invalid portrait image');
    fs.mkdirSync(portraitDir, { recursive: true });
    const temp = `${cachedPortrait(hero.id)}.tmp`;
    fs.writeFileSync(temp, bytes);
    fs.renameSync(temp, cachedPortrait(hero.id));
  }

  /** Fetch the public hero list; returns true when the set of heroes changed. */
  async function refresh() {
    const before = new Set(heroes.map(hero => hero.id));
    try {
      const response = await fetchImpl(CONSTANTS_URL, {
        signal: AbortSignal.timeout(15000), headers: { Accept: 'application/json', 'User-Agent': userAgent },
      });
      if (!response.ok) throw new Error(`OpenDota hero list returned HTTP ${response.status}.`);
      const text = await response.text();
      if (text.length > MAX_JSON_BYTES) throw new Error('OpenDota hero list was unexpectedly large.');
      const fetched = normalizeHeroes(JSON.parse(text));
      const missing = fetched.filter(hero => !fs.existsSync(bundledPortrait(hero.id)) && !fs.existsSync(cachedPortrait(hero.id)));
      const failed = [];
      for (const hero of missing.slice(0, MAX_DOWNLOADS)) {
        try { await download(hero); } catch (error) { failed.push(`${hero.localized_name}: ${error.message}`); }
      }
      fs.mkdirSync(cacheDir, { recursive: true });
      const fetchedAt = new Date().toISOString();
      fs.writeFileSync(`${cacheFile}.tmp`, JSON.stringify({ source: CONSTANTS_URL, fetchedAt, heroes: fetched }), 'utf8');
      fs.renameSync(`${cacheFile}.tmp`, cacheFile);
      heroes = mergeHeroes(bundled, fetched);
      status = { source: 'opendota', count: heroes.length, added: added(heroes), checkedAt: fetchedAt,
        error: failed.length ? `Portrait download failed for ${failed.join('; ')}` : null };
    } catch (error) {
      status = { ...status, error: error.message };
    }
    return heroes.length !== before.size || heroes.some(hero => !before.has(hero.id));
  }

  return { load, refresh, portraitPath, heroes: () => heroes, status: () => ({ ...status, added: [...status.added] }) };
}

module.exports = { createHeroCatalog, CONSTANTS_URL };
