#!/usr/bin/env node
'use strict';

// Only public OpenDota static data is downloaded. No Steam session or game files.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const SOURCE = 'https://raw.githubusercontent.com/odota/dotaconstants/master/build/heroes.json';
const LICENSE = 'https://raw.githubusercontent.com/odota/dotaconstants/master/LICENSE';

async function fetchText(url) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(30000),
    headers: { 'User-Agent': 'DotaDraftDesk/1.0 (public hero metadata refresh)' },
  });
  if (!response.ok) throw new Error(`OpenDota returned HTTP ${response.status}`);
  const text = await response.text();
  if (text.length > 3_000_000) throw new Error('Unexpectedly large hero metadata response');
  return text;
}

const { normalizeHeroes: normalizeHeroList } = require('../core/hero-data.cjs');

// The developer refresh rejects the whole response if any hero is invalid.
function normalizeHeroes(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Expected OpenDota hero object');
  return normalizeHeroList(raw, { strict: true });
}

async function refresh() {
  const rawText = await fetchText(SOURCE);
  const heroes = normalizeHeroes(JSON.parse(rawText));
  const license = await fetchText(LICENSE);
  if (!license.includes('MIT License') || !license.includes('OpenDota')) throw new Error('Unexpected dataset license');
  const directory = path.join(__dirname, '..', 'data');
  await fs.mkdir(directory, { recursive: true });
  const metadata = {
    schemaVersion: 1,
    name: 'OpenDota dotaconstants hero metadata',
    source: SOURCE,
    repository: 'https://github.com/odota/dotaconstants',
    license: 'MIT',
    licenseFile: 'OPENDOTA-LICENSE.txt',
    retrievedAt: new Date().toISOString(),
    sha256: crypto.createHash('sha256').update(rawText).digest('hex'),
    heroCount: heroes.length,
    patch: null,
    patchNote: 'Retrieval time is not a patch guarantee. Enter the current game patch in the app.',
    imageBaseUrl: 'https://cdn.cloudflare.steamstatic.com',
    imageNote: 'Relative image paths are supplied by OpenDota and resolve against the Steam CDN.',
    heuristics: {
      source: 'Measured counts in core/engine.cjs',
      version: 2,
      note: 'Win rates with sample sizes from public ranked matches, pulled toward expected values by fixed rules. Handwritten position lists only flag off-position heroes; broad hero traits only add notes. Nothing is trained or tuned.',
    },
  };
  // Validate the whole response before replacing the bundled offline data.
  await fs.writeFile(path.join(directory, 'heroes.json.tmp'), `${JSON.stringify(heroes, null, 2)}\n`);
  await fs.rename(path.join(directory, 'heroes.json.tmp'), path.join(directory, 'heroes.json'));
  await fs.writeFile(path.join(directory, 'sources.json'), `${JSON.stringify(metadata, null, 2)}\n`);
  await fs.writeFile(path.join(directory, 'OPENDOTA-LICENSE.txt'), license);
  console.log(`Saved ${heroes.length} heroes. Retrieved ${metadata.retrievedAt}.`);
}

if (require.main === module) refresh().catch(error => {
  console.error(`Could not refresh heroes: ${error.message}`);
  process.exitCode = 1;
});

module.exports = { refresh, normalizeHeroes };
