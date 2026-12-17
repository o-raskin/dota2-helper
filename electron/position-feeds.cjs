'use strict';

// Treat both responses as untrusted text. Never evaluate a script or load a
// remote page in the renderer. Keep only numeric counts and measured rates.
const POSITIONS = 'https://raw.githubusercontent.com/brizzinck/skalse-dota2-picker/main/stratz.js';
const HIGH = 'https://dotatrack.com/heroes';
const MAX_AGE = 48 * 3600_000;

async function read(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(12000), headers: { 'User-Agent': 'DraftDesk/1.12' } });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const parts = [];
  let bytes = 0;
  for await (const chunk of res.body) {
    if ((bytes += chunk.length) > 4000000) throw new Error('Oversized data');
    parts.push(chunk);
  }
  return Buffer.concat(parts).toString('utf8');
}
const valid = (games, rate) => Number.isSafeInteger(games) && games > 0 && games < 100000000 &&
  Number.isFinite(rate) && rate >= 0 && rate <= 100;
function parsePositions(text, heroes, patch, now = Date.now()) {
  const body = text.trim().replace(/^window\.DBCP_STRATZ\s*=\s*/, '').replace(/;$/, '');
  const data = JSON.parse(body);
  const published = Date.parse(data.updatedAt);
  if (data.source !== 'stratz' || data.version !== 1 || data.periodLabel !== 'Patch ' + patch.name ||
      !Number.isFinite(published) || published < now - MAX_AGE || published > now + 3600000)
    throw new Error('Waiting for current STRATZ data');
  const known = new Set(heroes.map(h => h.id));
  const rows = {};
  for (const [key, positions] of Object.entries(data.pos || {})) {
    const id = data.heroes?.[key]?.id;
    if (!known.has(id)) continue;
    for (const [role, sample] of Object.entries(positions || {})) {
      if (!/^[1-5]$/.test(role) || !Array.isArray(sample) || !valid(sample[0],sample[1])) continue;
      (rows[id] ||= {})[role] = { games: sample[0], rate: sample[1] };
    }
  }
  if (Object.keys(rows).length < 90) throw new Error('Incomplete STRATZ data');
  return { rows, at: published, patch: patch.name, count: Object.keys(rows).length };
}

function parseHigh(text, heroes, patch, now = Date.now()) {
  const days = Number(/windowDays:([\d.]+)/.exec(text)?.[1]);
  if (!text.includes('strength:{population:"immortal"') || !(days > 0 && days <= 120))
    throw new Error('Unknown DotaTrack bracket');
  const norm = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
  const names = new Map(heroes.map(h => [norm(h.localized_name),h.id]));
  const rows = {};
  for (const [,name,block] of text.matchAll(/\{slug:"[^"]+",name:"([^"]+)",attr:[^}]{0,150}\},at:\{((?:"[1-5]":\{[^{}]{1,90}\},?){0,5})\}\}/g)) {
    const id = names.get(norm(name));
    if (!id) continue;
    for (const [,role,wr,n] of block.matchAll(/"([1-5])":\{wr:([\d.]+),n:(\d+),/g)) {
      if (valid(+n,+wr)) (rows[id] ||= {})[role] = { games: +n, rate: +wr };
    }
  }
  if (Object.keys(rows).length < 50) throw new Error('Incomplete DotaTrack grid');
  return { rows, at: now, days, patch: patch.name, count: Object.keys(rows).length };
}
async function fetchFeeds(heroes, patch, previous = {}) {
  const feeds = {};
  await Promise.all([['position', POSITIONS, parsePositions], ['high', HIGH, parseHigh]].map(async ([key,url,parse]) => {
    try { feeds[key] = parse(await read(url), heroes, patch); }
    catch {
      const old = previous?.[key];
      feeds[key] = { ...(isUsable(old, patch) ? old : {}), failed: true };
    }
  }));
  return feeds;
}
function isUsable(feed, patch) {
  return !!(feed?.rows && patch && feed.patch === patch.name && Math.abs(Date.now() - feed.at) <= MAX_AGE);
}
module.exports = { fetchFeeds, parsePositions, parseHigh, isUsable };
