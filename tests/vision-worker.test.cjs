'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { createWorkerVisionEngine } = require('../electron/vision-worker-host.cjs');
const { detectDraftLayout } = require('../core/draft-layout.cjs');

const { readClock, readRoles } = require('../core/draft-hud.cjs');
const { detectLockedSlots, detectCalibratedDraft } = require('../core/draft-layout.cjs');

function rankedStrip() {
  return { width: 1920, height: 1080, rows: 162, pixelFormat: 'bgra',
    data: zlib.gunzipSync(fs.readFileSync(path.join(__dirname, 'ranked-draft-strip.gz'))) };
}
test('ranked HDR strip with names removed retains bars, clock, and positions', () => {
  const frame = rankedStrip();
  const layout = detectDraftLayout(frame);
  assert.equal(layout.brightCapture, true);
  assert.equal(layout.lockedSlots.length, 10);
  assert.equal(detectLockedSlots(frame, layout.calibration, true).length, 10);
  assert.equal(detectCalibratedDraft(frame, layout.calibration).lockedSlots.length, 10);
  assert.deepEqual(readRoles(frame, layout.calibration), { team: 'dire', roles: { 0:'2', 1:'3', 2:'5', 3:'1', 4:'4' } });
  assert.equal(readClock(frame), 15);
  for (const height of [720,900]) {
    const width = height * 16 / 9, rows = Math.ceil(height * .15);
    const data = Buffer.alloc(rows * width * 4);
    for (let y = 0; y < rows; y++) for (let x = 0; x < width; x++) {
      const src = Math.floor((y+.5)*1080/height) * 1920 + Math.floor((x+.5)*1920/width);
      data.writeUInt32LE(frame.data.readUInt32LE(4 * src), 4 * (y * width + x));
    }
    const resized = { width, height, rows, data, pixelFormat: 'bgra' };
    const result = detectDraftLayout(resized);
    assert.equal(readClock(resized), 15);
    assert.equal(readRoles(resized, result.calibration)?.roles[1], '3');
  }
  frame.data.fill(0);
  assert.equal(readClock(frame), null);
  assert.equal(readRoles(frame, layout.calibration), null);
});

test('rank ribbons, changed pixels and fresh confirmation checks on a repeated strip', { timeout: 20000 }, async t => {
  const frame = rankedStrip(), layout = detectDraftLayout(frame);
  const engine = createWorkerVisionEngine();
  t.after(() => engine.close());
  const bex = { heroId: 150, width: 256, height: 144, pixelFormat: 'bgra',
    data: zlib.gunzipSync(fs.readFileSync(path.join(__dirname, 'bex-portrait.gz'))) };
  const prep = await engine.prepareTemplates([...fixture().templates, bex]);
  const read = (lockedSlots = layout.lockedSlots) => engine.analyzeFrame(frame, prep, layout.calibration,
    { brightCapture: true, lockedSlots, sessionId: 1 });
  const initial = await read();
  assert.deepEqual(initial.slots.map(row => row.heroId), [22,150,46,18,55,40,42,121,12,131]);
  assert.ok(initial.slots.some(row => row.upper));
  assert.ok(initial.slots.every(row => !row.confirmed));
  const second = await read();
  assert.ok(second.reused > 0);
  assert.deepEqual(second.slots, initial.slots);
  const preview = await read([]);
  assert.ok(preview.slots.every(row => !row.upper && !row.confirmed));
  for (let y = 4; y < 71; y++) frame.data.fill(0, (y * frame.width + 1230) * 4, (y * frame.width + 1335) * 4);
  const changed = await read([]);
  assert.equal(changed.slots[6].heroId, null);
  assert.ok(changed.compared > 0 && changed.reused > 0);
});

let cachedFixture;
function fixture() {
  if (cachedFixture) return cachedFixture;
  const raw = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, 'vision-fixtures.json.gz'))));
  const decode = image => ({ ...image, data: Buffer.from(image.data, 'base64') });
  cachedFixture = { templates: raw.templates.map(decode), crops: raw.crops.map(decode) };
  return cachedFixture;
}

function compose(crops) {
  const width = 1280, height = 720;
  const frame = { width, height, pixelFormat: 'rgba', data: Buffer.alloc(width * height * 4) };
  for (let i = 3; i < frame.data.length; i += 4) frame.data[i] = 255;
  const slots = crops.map((crop, index) => {
    const x = 70 + index * 112, y = 12;
    for (let row = 0; row < crop.height; row++) crop.data.copy(frame.data,
      ((row + y) * width + x) * 4, row * crop.width * 4, (row + 1) * crop.width * 4);
    return { team: index < 5 ? 'radiant' : 'dire', index: index % 5,
      x: x / width, y: y / height, width: crop.width / width, height: crop.height / height, confirmedOnly: false };
  });
  return { frame, calibration: { version: 1, aspectRatio: width / height, slots } };
}

test('native video strip identifies locked portraits despite clipped player colours', { timeout: 15000 }, async () => {
  // Retain only the top 73 pixels of the native captures, above player names.
  const samples = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, 'native-draft-strips.json.gz'))));
  const engine = createWorkerVisionEngine();
  try {
    const prepared = await engine.prepareTemplates(fixture().templates);
    for (const sample of samples) {
      const data = Buffer.alloc(sample.width * sample.height * 4);
      Buffer.from(sample.data, 'base64').copy(data);
      const frame = { width: sample.width, height: sample.height, pixelFormat: 'rgba', data };
      const layout = detectDraftLayout(frame);
      assert.equal(layout.brightCapture, true);
      assert.equal(layout.lockedSlots.length, sample.expected.length);
      const analysis = await engine.analyzeFrame(frame, prepared, layout.calibration, { brightCapture: true, lockedSlots: layout.lockedSlots });
      assert.deepEqual(analysis.slots.filter(slot => slot.heroId).map(slot => slot.heroId), sample.expected);
    }
  } finally { await engine.close(); }
});

test('Windows HDR capture: the strip and its portraits are read although the player colours shift', { timeout: 30000 }, async () => {
  // Top 73 rows of three 1920x1080 frames recorded with HDR on, from two drafts. The colour bars
  // there sit 40-60 away from the older clipped values, and the two Radiant cyans almost match.
  // heroes: null = empty slot, -1 = not checked (a persona portrait the test templates lack).
  const samples = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, 'hdr-draft-strips.json.gz'))));
  const engine = createWorkerVisionEngine();
  try {
    const prepared = await engine.prepareTemplates(fixture().templates);
    for (const sample of samples) {
      const data = Buffer.alloc(sample.width * sample.height * 4);
      Buffer.from(sample.data, 'base64').copy(data);
      const frame = { width: sample.width, height: sample.height, pixelFormat: 'rgba', data };
      const layout = detectDraftLayout(frame);
      assert.ok(layout.detected, layout.reason);
      assert.equal(layout.brightCapture, true);
      assert.deepEqual(layout.lockedSlots.map(slot => (slot.team === 'dire' ? 5 : 0) + slot.index), sample.locked);
      const analysis = await engine.analyzeFrame(frame, prepared, layout.calibration, { brightCapture: true, lockedSlots: layout.lockedSlots });
      analysis.slots.forEach((slot, i) => { if (sample.heroes[i] !== -1) assert.equal(slot.heroId, sample.heroes[i], `slot ${i}`); });
    }
  } finally { await engine.close(); }
});

test('actual worker prepares all templates and recognizes the real ten-portrait fixture', { timeout: 15000 }, async () => {
  const engine = createWorkerVisionEngine();
  try {
    const data = fixture();
    const prepared = await engine.prepareTemplates(data.templates);
    assert.equal(prepared.count, 127);
    const { frame, calibration } = compose(data.crops);
    const analysis = await engine.analyzeFrame(frame, prepared, calibration);
    assert.equal(analysis.layout.valid, true);
    assert.equal(analysis.templateCount, 127);
    assert.deepEqual(analysis.slots.map(slot => slot.heroId), data.crops.map(crop => crop.expected));
    assert.ok(analysis.slots.every(slot => slot.status === 'candidate' && !slot.confirmed));

    const lockEvidence = analysis.slots.map(slot => ({ team: slot.team, index: slot.index, heroId: slot.heroId, source: 'visual-lock-cue' }));
    const confirmed = await engine.analyzeFrame(frame, prepared, calibration, { lockEvidence });
    assert.ok(confirmed.slots.every(slot => slot.confirmed && slot.confirmationSource === 'visual-lock-cue'));
    const tracker = engine.createTracker({ stableFrames: 3 });
    assert.ok(tracker.update(confirmed).slots.every(slot => !slot.confirmed));
    assert.ok(tracker.update(confirmed).slots.every(slot => !slot.confirmed));
    assert.ok(tracker.update(confirmed).slots.every(slot => slot.confirmed));
  } finally { await engine.close(); }
});

test('worker replies correlate concurrent frames and recover after a rejected preparation', { timeout: 15000 }, async () => {
  const engine = createWorkerVisionEngine();
  try {
    await assert.rejects(engine.prepareTemplates(null), /templates must be an array/i);
    const data = fixture();
    const prepared = await engine.prepareTemplates(data.templates);
    const first = compose([data.crops[0]]), second = compose([data.crops[1]]);
    const [one, two] = await Promise.all([
      engine.analyzeFrame(first.frame, prepared, first.calibration),
      engine.analyzeFrame(second.frame, prepared, second.calibration),
    ]);
    assert.equal(one.slots[0].heroId, 5);
    assert.equal(two.slots[0].heroId, 8);
    const wrongAspect = await engine.analyzeFrame(first.frame, prepared, { ...first.calibration, aspectRatio: 4 / 3 });
    assert.equal(wrongAspect.layout.valid, false);
    assert.deepEqual(wrongAspect.slots, []);
  } finally { await engine.close(); }
});

test('closing the worker rejects in-flight and future work instead of leaving requests pending', { timeout: 10000 }, async () => {
  const engine = createWorkerVisionEngine();
  const waiting = assert.rejects(engine.prepareTemplates(fixture().templates), /Recognition stopped/);
  await engine.close();
  await waiting;
  await assert.rejects(engine.prepareTemplates(fixture().templates), /worker is closed/);
  const { frame, calibration } = compose([fixture().crops[0]]);
  await assert.rejects(engine.analyzeFrame(frame, { count: 127 }, calibration), /worker is closed/);
});
