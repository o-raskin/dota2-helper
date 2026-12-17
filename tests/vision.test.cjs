'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { prepareTemplates, validateCalibration, analyzeFrame, matchPortrait, scorePicture, createTracker } = require('../core/vision.cjs');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

function image(width, height, pixel) {
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const [r, g, b, a = 255] = pixel(x, y, width, height);
    const i = (y * width + x) * 4;
    data[i] = b; data[i + 1] = g; data[i + 2] = r; data[i + 3] = a;
  }
  return { width, height, data, pixelFormat: 'bgra' };
}
function portrait(heroId, width = 96, height = 54) {
  const colors = { 1: [210, 65, 25], 2: [25, 155, 205], 3: [130, 45, 190] };
  const color = colors[heroId] || [60, 200, 80];
  const result = image(width, height, (x, y) => {
    const nx = x / width, ny = y / height;
    const radius = Math.hypot((nx - (heroId === 1 ? 0.43 : 0.57)) * 1.3, (ny - 0.48));
    const light = clamp(1.2 - radius * 1.5 + Math.sin(nx * (heroId * 12 + 3)) * 0.16 + Math.cos(ny * (heroId * 8 + 4)) * 0.13, 0.12, 1);
    return color.map((value, channel) => clamp(value * light + ny * 28 + channel * nx * 30, 0, 255));
  });
  return { ...result, heroId };
}
function clamp(n, low, high) { return Math.max(low, Math.min(high, n)); }
function scaledCrop(source, width, height, aspect = width / height) {
  let cropWidth = source.width, cropHeight = cropWidth / aspect;
  if (cropHeight > source.height) { cropHeight = source.height; cropWidth = cropHeight * aspect; }
  const left = (source.width - cropWidth) / 2, top = (source.height - cropHeight) / 2;
  return image(width, height, (x, y) => {
    const sx = Math.min(source.width - 1, Math.floor(left + (x + 0.5) / width * cropWidth));
    const sy = Math.min(source.height - 1, Math.floor(top + (y + 0.5) / height * cropHeight));
    const i = (sy * source.width + sx) * 4;
    return [source.data[i + 2], source.data[i + 1], source.data[i], source.data[i + 3]];
  });
}
function blit(target, source, x, y) {
  for (let row = 0; row < source.height; row++) source.data.copy(target.data, ((row + y) * target.width + x) * 4, row * source.width * 4, (row + 1) * source.width * 4);
}
const templates = [portrait(1), portrait(2), portrait(3)];

test('recognizes exact portraits, BGRA channels, and resized landscape crops', () => {
  const prepared = prepareTemplates(templates);
  assert.equal(prepared.count, 3);
  assert.equal(prepareTemplates(prepared), prepared);
  for (const source of templates) {
    const exact = matchPortrait(source, prepared);
    assert.equal(exact.heroId, source.heroId);
    assert.equal(exact.status, 'candidate');
    assert.equal(exact.confirmed, false);
    assert.ok(exact.score > 0.99);
    assert.equal(matchPortrait(scaledCrop(source, 64, 36), prepared).heroId, source.heroId);
  }
});

test('square central crops and mild color noise remain recognizable', () => {
  const source = templates[1];
  const square = scaledCrop(source, 40, 40, 1);
  for (let i = 0; i < square.data.length; i++) if (i % 4 !== 3) square.data[i] = clamp(square.data[i] + Math.sin(i * 11.73) * 3, 0, 255);
  const match = matchPortrait(square, templates);
  assert.equal(match.heroId, 2);
  assert.ok(match.score >= 0.9);
  assert.ok(scorePicture(square, source) > scorePicture(square, templates[0]));
});

test('dark, blank, transparent, text-like and unrelated noisy regions never produce a hero', () => {
  const candidates = [
    image(64, 36, () => [0, 0, 0]),
    image(64, 36, () => [120, 120, 120]),
    image(64, 36, () => [140, 100, 20, 0]),
    image(64, 36, (x, y) => x > 5 && x < 55 && y % 9 < 2 ? [235, 235, 235] : [8, 8, 8]),
    image(64, 36, (x, y) => [((x * 73 + y * 117) % 256), ((x * 31 + y * 53) % 256), ((x * 91 + y * 13) % 256)]),
  ];
  for (const frame of candidates) {
    const match = matchPortrait(frame, templates);
    assert.equal(match.heroId, null);
    assert.notEqual(match.status, 'candidate');
    assert.equal(match.confirmed, false);
  }
});

test('absolute and runner-up thresholds reject ambiguous templates and missing comparisons', () => {
  const copied = { ...templates[0], heroId: 77 };
  const match = matchPortrait(templates[0], [templates[0], copied, templates[1]]);
  assert.equal(match.heroId, null);
  assert.match(match.reason, /ambiguous/);
  assert.equal(match.margin, 0);
  assert.equal(matchPortrait(templates[0], [templates[0]]).heroId, null);
  const unrecognized = portrait(4);
  assert.equal(matchPortrait(unrecognized, templates).heroId, null);
});

test('invalid buffers, duplicate templates and malformed geometry are handled without guessing', () => {
  assert.equal(matchPortrait({ width: 30, height: 30, data: Buffer.alloc(8) }, templates).heroId, null);
  const prepared = prepareTemplates([templates[0], templates[0], { heroId: 9, width: 2, height: 2, data: Buffer.alloc(16) }]);
  assert.equal(prepared.count, 1);
  assert.equal(prepared.errors.length, 2);
  assert.equal(matchPortrait(templates[0], templates, { box: { x: 0, y: 0, width: -1, height: 30 } }).heroId, null);
  assert.equal(validateCalibration(null).valid, false);
});

function calibration(confirmedOnly = false) {
  return { version: 1, aspectRatio: 4, slots: [
    { team: 'radiant', index: 0, x: 0, y: 0, width: 0.25, height: 1, confirmedOnly },
    { team: 'dire', index: 0, x: 0.75, y: 0, width: 0.25, height: 1, confirmedOnly },
  ] };
}
function draftFrame() {
  const frame = image(160, 40, () => [12, 15, 12]);
  blit(frame, scaledCrop(templates[0], 40, 40), 0, 0);
  blit(frame, scaledCrop(templates[1], 40, 40), 120, 0);
  return frame;
}

test('normalized geometry recognizes both teams and scales with the same aspect ratio', () => {
  const frame = draftFrame();
  const result = analyzeFrame(frame, templates, calibration());
  assert.equal(result.layout.valid, true);
  assert.deepEqual(result.slots.map(slot => [slot.team, slot.heroId]), [['radiant', 1], ['dire', 2]]);
  assert.ok(result.slots.every(slot => slot.confirmed === false));
  assert.equal(validateCalibration(calibration(), { width: 320, height: 80 }).valid, true);
});

test('aspect ratio changes, out-of-bounds regions and overlapping slots require recalibration', () => {
  const frame = draftFrame();
  const wrong = analyzeFrame(frame, templates, { ...calibration(), aspectRatio: 16 / 9 });
  assert.equal(wrong.layout.valid, false);
  assert.match(wrong.layout.reason, /aspect ratio changed/);
  assert.deepEqual(wrong.slots, []);
  assert.equal(validateCalibration({ ...calibration(), slots: [{ ...calibration().slots[0], x: 0.9 }] }, frame).valid, false);
  assert.equal(validateCalibration({ ...calibration(), slots: [calibration().slots[0], { ...calibration().slots[0], index: 1 }] }, frame).valid, false);
});

test('duplicate recognition in two slots is an observation conflict', () => {
  const frame = draftFrame();
  blit(frame, scaledCrop(templates[0], 40, 40), 120, 0);
  const result = analyzeFrame(frame, templates, calibration(true));
  assert.ok(result.slots.every(slot => slot.heroId === null && slot.status === 'unknown' && slot.confirmed === false));
  assert.match(result.slots[0].reason, /multiple slots/);
});

test('stable previews never become confirmed; fixed confirmed rows require consecutive evidence', () => {
  const tracker = createTracker({ stableFrames: 3 });
  const preview = analyzeFrame(draftFrame(), templates, calibration());
  tracker.update(preview); tracker.update(preview);
  const stablePreview = tracker.update(preview);
  assert.ok(stablePreview.slots.every(slot => slot.stable && !slot.confirmed));
  tracker.reset();
  const fixedRow = analyzeFrame(draftFrame(), templates, calibration(true));
  assert.ok(fixedRow.slots.every(slot => slot.confirmed && slot.confirmationSource === 'calibrated-confirmed-row'));
  assert.ok(tracker.update(fixedRow).slots.every(slot => !slot.confirmed));
  assert.ok(tracker.update(fixedRow).slots.every(slot => !slot.confirmed));
  assert.ok(tracker.update(fixedRow).slots.every(slot => slot.confirmed && slot.stableFrames === 3));
  tracker.update({ slots: [], layout: { valid: false, reason: 'Window changed' } });
  assert.ok(tracker.update(fixedRow).slots.every(slot => !slot.confirmed && slot.stableFrames === 1));
});

test('external lock evidence must identify the same hero in the same slot', () => {
  const frame = draftFrame();
  const result = analyzeFrame(frame, templates, calibration(), { lockEvidence: [
    { team: 'radiant', index: 0, heroId: 1, source: 'manual' },
    { team: 'dire', index: 0, heroId: 3, source: 'gsi' },
  ] });
  assert.equal(result.slots[0].confirmed, true);
  assert.equal(result.slots[0].confirmationSource, 'manual');
  assert.equal(result.slots[1].confirmed, false);
});

function actualFixture() {
  const data = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, 'vision-fixtures.json.gz'))));
  const decode = image => ({ ...image, data: Buffer.from(image.data, 'base64') });
  return { crops: data.crops.map(decode), negativeCrops: (data.negativeCrops || []).map(decode), templates: data.templates.map(decode) };
}

function resizedRgba(source, scale) {
  const width = Math.max(1, Math.round(source.width * scale)), height = Math.max(1, Math.round(source.height * scale));
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const sx = clamp((x + 0.5) / width * source.width - 0.5, 0, source.width - 1);
    const sy = clamp((y + 0.5) / height * source.height - 0.5, 0, source.height - 1);
    const left = Math.floor(sx), top = Math.floor(sy), fx = sx - left, fy = sy - top;
    for (let c = 0; c < 4; c++) {
      const value = (dx, dy) => source.data[(Math.min(source.height - 1, top + dy) * source.width + Math.min(source.width - 1, left + dx)) * 4 + c];
      data[(y * width + x) * 4 + c] = value(0,0)*(1-fx)*(1-fy) + value(1,0)*fx*(1-fy) + value(0,1)*(1-fx)*fy + value(1,1)*fx*fy;
    }
  }
  return { width, height, data, pixelFormat: 'rgba' };
}

test('actual All Pick portrait crops identify all ten heroes against the complete catalogue', () => {
  const fixture = actualFixture();
  const prepared = prepareTemplates(fixture.templates);
  assert.equal(prepared.count, 127);
  const results = fixture.crops.map(crop => matchPortrait(crop, prepared));
  assert.deepEqual(results.map(result => result.heroId), [5,8,26,47,42,37,6,49,30,35]);
  assert.ok(results.every(result => result.score >= 0.9 && result.margin >= 0.055 && !result.confirmed));
});

test('real angled portraits tolerate rescaling and never substitute a different hero at low resolution', () => {
  const fixture = actualFixture();
  const prepared = prepareTemplates(fixture.templates);
  for (const scale of [0.8, 1.5]) for (const crop of fixture.crops) {
    const result = matchPortrait(resizedRgba(crop, scale), prepared);
    assert.equal(result.heroId, crop.expected, `scale=${scale}, expected=${crop.expected}, score=${result.score}`);
  }
  for (const crop of fixture.crops) {
    const result = matchPortrait(resizedRgba(crop, 0.5), prepared);
    assert.ok(result.heroId === null || result.heroId === crop.expected, `small crop must be correct or unknown, got ${result.heroId}`);
  }
});

test('even a stable real portrait needs an independent lock cue', () => {
  const fixture = actualFixture(), prepared = prepareTemplates(fixture.templates);
  const match = matchPortrait(fixture.crops[0], prepared);
  assert.equal(match.heroId, 5);
  const tracker = createTracker();
  const analysis = { layout: { valid: true }, slots: [{ ...match, team: 'radiant', index: 0, confirmationSource: null }] };
  for (let i = 0; i < 5; i++) assert.equal(tracker.update(analysis).slots[0].confirmed, false);
});

test('real draft timer and interface headings are not hero portraits', () => {
  const fixture = actualFixture(), prepared = prepareTemplates(fixture.templates);
  assert.equal(fixture.negativeCrops.length, 2);
  for (const crop of fixture.negativeCrops) assert.equal(matchPortrait(crop, prepared).heroId, null);
});

test('a hero can have several portraits: its best one counts and the runner-up is always another hero', () => {
  const arcana = { ...portrait(4), heroId: 1, variant: 'alt1' };
  const prepared = prepareTemplates([...templates, arcana]);
  assert.equal(prepared.count, 4);
  assert.equal(prepared.heroCount, 3);
  const styled = matchPortrait(portrait(4), prepared);
  assert.equal(styled.heroId, 1);
  assert.equal(styled.variant, 'alt1');
  assert.equal(styled.status, 'candidate');
  assert.ok(styled.score > 0.99);
  const standard = matchPortrait(templates[0], prepared, { debug: true });
  assert.equal(standard.heroId, 1);
  assert.equal(standard.variant, undefined);
  assert.ok(standard.alternatives.slice(1).every(item => item.heroId !== 1), 'another portrait of the same hero is never the runner-up');
  const checked = prepareTemplates([arcana, arcana, { ...arcana, variant: 'Alt 1' }, templates[0]]);
  assert.equal(checked.count, 2);
  assert.equal(checked.errors.length, 2);
});

test('a clear lead over every other hero is a candidate below the strict similarity threshold', () => {
  const prepared = prepareTemplates(templates), observed = scaledCrop(templates[0], 64, 36);
  const lead = matchPortrait(observed, prepared, { minScore: 1 });
  assert.equal(lead.heroId, 1);
  assert.equal(lead.status, 'candidate');
  assert.equal(lead.confirmed, false);
  assert.match(lead.reason, /leads every other hero clearly/);
  assert.equal(matchPortrait(observed, prepared, { minScore: 1, clearMargin: 1 }).heroId, null);
});

test('a hero-level badge over the right of a dark portrait does not hide the hero', () => {
  // Dark artwork lit by a few red highlights, like Shadow Fiend's.
  const glow = (nx, ny, cx, cy, r) => Math.max(0, 1 - Math.hypot((nx - cx) * 1.6, ny - cy) / r);
  const dark = { ...image(96, 54, (x, y, w, h) => {
    const nx = x / w, ny = y / h;
    const light = glow(nx, ny, 0.4, 0.3, 0.09) + glow(nx, ny, 0.5, 0.3, 0.09) + glow(nx, ny, 0.47, 0.64, 0.22) * 0.8;
    const texture = 14 + 10 * Math.sin(nx * 23 + ny * 7) + 8 * Math.cos(ny * 19 - nx * 5);
    return [clamp(texture + 40 + light * 210, 0, 255), clamp(texture * 0.4 + light * 30, 0, 255), clamp(texture * 0.5 + light * 35, 0, 255)];
  }), heroId: 7 };
  // A bronze chevron with a light number, where Dota draws the player's hero level.
  const observed = image(96, 54, (x, y, w, h) => {
    const nx = x / w, ny = y / h, i = (y * w + x) * 4;
    if (nx > 0.66 && nx < 0.93 && ny > 0.47 && ny < 0.85 - Math.abs(nx - 0.795) * 1.2) {
      return Math.abs(nx - 0.795) < 0.025 && ny > 0.55 && ny < 0.75 ? [250, 240, 220] : [205, 135, 55];
    }
    return [dark.data[i + 2], dark.data[i + 1], dark.data[i]];
  });
  const match = matchPortrait(observed, prepareTemplates([...templates, dark]));
  assert.equal(match.heroId, 7);
  assert.ok(match.score >= 0.9, `score ${match.score}`);
});
