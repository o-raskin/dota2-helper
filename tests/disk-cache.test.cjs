'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createDiskCache, cacheLife, WEEK } = require('../electron/disk-cache.cjs');

const HOUR = 3600000;
const folder = () => fs.mkdtempSync(path.join(os.tmpdir(), 'draft-desk-cache-'));

test('saved answers last half the patch age, from six hours to a week', () => {
  const now = Date.UTC(2026, 11, 19);
  const since = days => Math.floor((now - days * 24 * HOUR) / 1000);
  assert.equal(cacheLife(since(0.1), now), 6 * HOUR);
  assert.equal(cacheLife(since(2), now), 24 * HOUR);
  assert.equal(cacheLife(since(30), now), WEEK);
  assert.equal(cacheLife(NaN, now), 6 * HOUR);
});

test('an answer survives a new cache on the same folder, past its date too', () => {
  const dir = path.join(folder(), 'stratz');
  let now = 1000;
  const cache = createDiskCache({ dir, now: () => now });
  assert.equal(cache.get('a'), null);
  cache.set('a', { rows: [1, 2] }, 5000);
  now = 9000;
  assert.deepEqual(createDiskCache({ dir }).get('a'), { key: 'a', at: 1000, until: 5000, value: { rows: [1, 2] } });
  assert.equal(fs.readdirSync(dir).filter(name => name.endsWith('.tmp')).length, 0);
  // A damaged file is dropped instead of breaking the request.
  const [file] = fs.readdirSync(dir);
  fs.writeFileSync(path.join(dir, file), '{"key":');
  assert.equal(cache.get('a'), null);
  assert.equal(fs.readdirSync(dir).length, 0);
  fs.rmSync(path.dirname(dir), { recursive: true, force: true });
});

test('the cache keeps the newest answers, drops old ones and forgets everything on clear', () => {
  const dir = folder();
  let now = 0;
  const cache = createDiskCache({ dir, maxEntries: 3, keepStale: 10 * HOUR, now: () => now });
  for (const key of ['a', 'b', 'c', 'd']) {
    cache.set(key, key, now + HOUR);
    fs.utimesSync(path.join(dir, fs.readdirSync(dir).find(name => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')).key === key)),
      new Date(now), new Date(now));
    now += HOUR;
  }
  assert.equal(fs.readdirSync(dir).length, 3);
  assert.equal(cache.get('a'), null);
  assert.equal(cache.get('d').value, 'd');
  fs.writeFileSync(path.join(dir, 'left.json.1.tmp'), '');
  now = 12 * HOUR;
  cache.prune();
  assert.deepEqual(['b', 'c', 'd'].map(key => cache.get(key)?.value ?? null), [null, 'c', 'd']);
  assert.equal(fs.readdirSync(dir).some(name => name.endsWith('.tmp')), false);
  cache.clear();
  assert.equal(fs.existsSync(dir), false);
  assert.equal(cache.get('c'), null);
  // Without a folder nothing is kept.
  const none = createDiskCache();
  none.set('x', 1, 2);
  assert.equal(none.get('x'), null);
});
