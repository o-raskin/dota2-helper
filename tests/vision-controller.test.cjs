'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createVisionController } = require('../electron/vision-controller.cjs');
const { createTracker } = require('../core/vision.cjs');

function calibration(lockMode = 'confirmed-slots', aspectRatio = 100 / 60) {
  return {
    version: 1, lockMode, layoutName: 'Test draft slots', aspectRatio,
    slots: [
      { team: 'radiant', index: 0, x: 0.1, y: 0.1, width: 0.2, height: 0.3, confirmedOnly: true },
      { team: 'dire', index: 0, x: 0.6, y: 0.1, width: 0.2, height: 0.3, confirmedOnly: true },
    ],
  };
}
function frame(overrides = {}) {
  return { width: 100, height: 60, data: Buffer.alloc(100 * 60 * 4, 127), pixelFormat: 'bgra', dataUrl: 'data:image/png;base64,test-preview', ...overrides };
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function fakeScheduler() {
  let counter = 0;
  const jobs = new Map();
  return {
    setTimeout(fn, delay) { const handle = { id: ++counter, unref() {} }; jobs.set(handle.id, { fn, delay, handle }); return handle; },
    clearTimeout(handle) { if (handle) jobs.delete(handle.id); },
    async run(delay) {
      const entry = [...jobs.values()].find(job => job.delay === delay);
      assert.ok(entry, `Expected a ${delay} ms timer`);
      jobs.delete(entry.handle.id);
      await entry.fn();
    },
    delays() { return [...jobs.values()].map(job => job.delay); },
  };
}

function setup(t, overrides = {}) {
  const env = {
    state: { side: 'radiant' }, currentFrame: frame(),
    drafts: [], statuses: [], saves: [], captures: 0, analyses: 0, loads: 0,
    candidates: [5, 11], scheduler: fakeScheduler(), clock: 1_800_000_000_000,
  };
  const engine = {
    prepareTemplates(raw) { return { count: raw.length, templates: raw }; },
    validateCalibration(value, size) {
      if (!value || !Array.isArray(value.slots) || !value.slots.length || !Number.isFinite(value.aspectRatio)) return { valid: false, reason: 'Invalid test calibration' };
      if (size && Math.abs(size.width / size.height / value.aspectRatio - 1) > 0.015) return { valid: false, reason: 'Aspect ratio changed' };
      if (value.slots.some(slot => !['radiant', 'dire'].includes(slot.team) || ![slot.x, slot.y, slot.width, slot.height].every(Number.isFinite)
        || slot.x < 0 || slot.y < 0 || slot.width <= 0 || slot.height <= 0 || slot.x + slot.width > 1 || slot.y + slot.height > 1)) return { valid: false, reason: 'Invalid portrait rectangle' };
      return { valid: true, calibration: value };
    },
    analyzeFrame(image, prepared, selected) {
      env.analyses++;
      return {
        layout: { valid: true }, frame: { width: image.width, height: image.height },
        slots: selected.slots.map((slot, index) => ({ ...slot, heroId: env.candidates[index] ?? null,
          score: 0.99, margin: 0.3, status: env.candidates[index] ? 'candidate' : 'unknown',
          confirmed: slot.confirmedOnly === true, confirmationSource: slot.confirmedOnly ? 'calibrated-confirmed-row' : null })),
      };
    },
    createTracker,
  };
  env.engine = engine;
  env.controller = createVisionController({
    heroes: [{ id: 5 }, { id: 11 }, { id: 26 }], templateDirectory: '/portraits',
    captureFrame: async () => { env.captures++; return env.currentFrame; },
    loadTemplate: async hero => { env.loads++; return { heroId: hero.id, ...frame({ width: 8, height: 8, data: Buffer.alloc(8 * 8 * 4) }) }; },
    readState: () => env.state,
    readSettings: () => ({ enabled: false, calibrations: [calibration()] }),
    saveSettings: next => env.saves.push(next),
    onDraft: draft => env.drafts.push(draft), onStatus: status => env.statuses.push(status),
    now: () => env.clock, scheduler: env.scheduler, engine,
    ...overrides,
  });
  t.after(() => env.controller.stop());
  return env;
}
async function scan(env, count = 1) { for (let i = 0; i < count; i++) await env.controller.scanOnce(); }

test('the fifth ranked label can recover after a partial lineup without guessing the missing role', async t => {
  const { detectDraftLayout } = require('../core/draft-layout.cjs');
  const { liveContext } = require('../electron/live-draft.cjs');
  const data = require('node:zlib').gunzipSync(require('node:fs').readFileSync(require.resolve('./ranked-draft-strip.gz')));
  const strip = { width: 1920, height: 1080, rows: 162, data, pixelFormat: 'bgra' };
  const layout = detectDraftLayout(strip);
  const obscured = Buffer.from(data);
  for (let y = 104; y < 125; y++) obscured.fill(0, (y * 1920 + 1227) * 4, (y * 1920 + 1337) * 4);
  const env = setup(t, { autoCalibration: () => layout.calibration, readSettings: () => ({ enabled: true }) });
  env.state = { side: 'dire', allies: [], role: 'any', matchType: 'bots' };
  env.currentFrame = { ...strip, draftLayout: layout, data: obscured };
  const read = async () => {
    env.clock += 350;
    const status = await env.controller.scanOnce();
    return liveContext(env.state, { mySlot: 1 }, status, {}, env.clock);
  };
  await read();
  const partial = await read();
  assert.equal(partial.matchType, 'ranked');
  assert.equal(partial.role, 'any');
  env.currentFrame.data = data;
  assert.equal((await read()).role, 'any');
  assert.equal((await read()).role, '3');
  env.currentFrame.data = obscured;
  assert.equal((await read()).role, '3');
});

test('publishes only stable confirmed portraits, maps teams, and reuses template preparation', async t => {
  const env = setup(t);
  await scan(env, 2);
  assert.deepEqual(env.drafts, []);
  await scan(env);
  assert.equal(env.drafts.length, 1);
  assert.deepEqual(env.drafts[0].allies, [5]);
  assert.deepEqual(env.drafts[0].enemies, [11]);
  assert.equal(env.drafts[0].source, 'vision');
  assert.ok(env.drafts[0].slots.every(slot => slot.confirmed && slot.stable));
  await scan(env, 2);
  assert.equal(env.drafts.length, 1, 'unchanged recognized picks should not republish');
  assert.equal(env.loads, 3);
  assert.equal(env.controller.getStatus().layoutProfile, 'Test draft slots');
  assert.deepEqual(env.controller.getStatus().frameSize, { width: 100, height: 60 });
});

test('a new hero list prepares fresh portraits so newly released heroes are recognized', async t => {
  const env = setup(t);
  await scan(env);
  assert.equal(env.loads, 3);
  assert.equal(env.controller.setHeroes([{ id: 5 }, { id: 11 }, { id: 26 }]), false, 'same heroes keep the prepared portraits');
  assert.equal(env.controller.setHeroes([{ id: 5 }, { id: 11 }, { id: 26 }, { id: 150 }]), true);
  env.candidates = [150, 11];
  await scan(env, 3);
  assert.equal(env.loads, 7);
  assert.deepEqual(env.drafts.at(-1).allies, [150]);
});

test('stable previews never become confirmed without lock cues', async t => {
  const env = setup(t, { readSettings: () => ({ calibrations: [calibration('preview')] }) });
  await scan(env, 5);
  assert.deepEqual(env.drafts, []);
  assert.ok(env.controller.getStatus().slots.every(slot => slot.stable && !slot.confirmed));
});

test('visual lock cues bind exact current-frame candidate slots without a second image pass', async t => {
  const env = setup(t, { readSettings: () => ({ calibrations: [calibration('visual-cues')] }) });
  env.currentFrame.lockedSlots = [{ team: 'radiant', index: 0 }];
  await scan(env, 3);
  assert.equal(env.analyses, 3);
  assert.equal(env.drafts.length, 1);
  assert.deepEqual(env.drafts[0].allies, [5]);
  assert.deepEqual(env.drafts[0].enemies, []);
  assert.equal(env.drafts[0].slots[0].confirmationSource, 'visual-lock-cue');
  assert.equal(env.drafts[0].slots[1].confirmed, false);
  env.candidates[0] = 26;
  await scan(env, 2);
  assert.equal(env.drafts.length, 1, 'the earlier hero stays while a different hero establishes fresh evidence');
  assert.equal(env.controller.getStatus().slots[0].heroId, 5);
  await scan(env);
  assert.equal(env.drafts.length, 2);
  assert.deepEqual(env.drafts.at(-1).allies, [26]);
});

test('root lock-evidence callback must match the candidate hero and physical slot', async t => {
  const env = setup(t, {
    readSettings: () => ({ calibrations: [calibration('visual-cues')] }),
    getLockEvidence: () => [
      { team: 'radiant', index: 0, heroId: 26, source: 'visual-lock-cue' },
      { team: 'dire', index: 0, heroId: 11, source: 'gsi' },
    ],
  });
  await scan(env, 3);
  assert.deepEqual(env.drafts[0].allies, []);
  assert.deepEqual(env.drafts[0].enemies, [11]);
});

test('temporary portrait and lock-cue loss preserve the draft; sustained loss retracts it', async t => {
  const env = setup(t, { readSettings: () => ({ calibrations: [calibration('visual-cues')] }) });
  env.currentFrame.lockedSlots = [{ team: 'radiant', index: 0 }, { team: 'dire', index: 0 }];
  await scan(env, 3);
  assert.equal(env.drafts.length, 1);
  const sessionId = env.drafts[0].sessionId;
  env.candidates[0] = null;
  await scan(env, 5);
  assert.deepEqual(env.controller.getStatus().allies, [5], 'the same lock stripe keeps the last confirmed pick');
  env.currentFrame.lockedSlots = [];
  await scan(env, 2);
  assert.equal(env.drafts.length, 1);
  await scan(env);
  assert.equal(env.drafts.length, 2);
  assert.deepEqual(env.drafts[1].allies, []);
  assert.deepEqual(env.drafts[1].enemies, []);
  assert.equal(env.drafts[1].sessionId, sessionId, 'same layout session is retracted without a reset');
  await scan(env, 2);
  assert.equal(env.drafts.length, 2, 'repeated empty evidence stays quiet');
});

test('unknown team side blocks draft publication until fresh side-specific evidence is collected', async t => {
  const env = setup(t);
  env.state.side = 'unknown';
  await scan(env, 3);
  assert.equal(env.controller.getStatus().status, 'side-required');
  assert.deepEqual(env.drafts, []);
  env.state.side = 'dire';
  await scan(env, 2);
  assert.deepEqual(env.drafts, []);
  await scan(env);
  assert.deepEqual(env.drafts[0].allies, [11]);
  assert.deepEqual(env.drafts[0].enemies, [5]);
});

test('pauses outside the draft, resets across match changes, and permits absent game feed', async t => {
  const env = setup(t);
  env.state.gsi = { gameState: 'DOTA_GAMERULES_STATE_GAME_IN_PROGRESS', matchId: 'old' };
  await scan(env);
  assert.equal(env.controller.getStatus().status, 'paused');
  assert.equal(env.captures, 0);
  env.state.gsi = { gameState: 'DOTA_GAMERULES_STATE_HERO_SELECTION', matchId: '0' };
  await scan(env, 3);
  assert.equal(env.drafts.length, 1);
  env.state.gsi = { gameState: 'DOTA_GAMERULES_STATE_STRATEGY_TIME', matchId: 'one' };
  await scan(env);
  assert.equal(env.drafts.length, 1, 'strategy time continues the same draft');
  assert.deepEqual(env.controller.getStatus().allies, [5]);
  await scan(env, 2);
  assert.equal(env.drafts.length, 1, 'the first real match ID does not reset or re-publish picks');
  env.currentFrame.draftVisible = false;
  await scan(env, 5);
  assert.deepEqual(env.controller.getStatus().allies, [5], 'the live game feed still identifies the same draft');
  delete env.currentFrame.draftVisible;
  env.state.gsi.matchId = 'two';
  await scan(env, 2);
  assert.equal(env.drafts.length, 1);
  await scan(env);
  assert.equal(env.drafts.length, 2);
  assert.ok(env.drafts[1].sessionId > env.drafts[0].sessionId);
  delete env.state.gsi;
  await scan(env, 3);
  assert.equal(env.drafts.length, 3);
});

test('window absence, draft-layout veto and calibration mismatch pause recognition safely', async t => {
  const env = setup(t);
  await scan(env, 2);
  env.currentFrame.draftVisible = false;
  await scan(env);
  assert.deepEqual(env.drafts, []);
  assert.deepEqual(env.controller.getStatus().slots, []);
  delete env.currentFrame.draftVisible;
  env.currentFrame = frame({ width: 120, height: 60, data: Buffer.alloc(120 * 60 * 4) });
  await scan(env);
  assert.equal(env.controller.getStatus().requiresCalibration, true);
  assert.equal(env.controller.getStatus().status, 'calibration-required');
  assert.deepEqual(env.drafts, []);
  env.currentFrame = frame();
  await scan(env, 3);
  assert.equal(env.drafts.length, 1);
});

test('auto-detected geometry works for a new aspect ratio and is never persisted automatically', async t => {
  const env = setup(t, {
    readSettings: () => ({ enabled: false, calibrations: [] }),
    autoCalibration: image => calibration('visual-cues', image.width / image.height),
  });
  env.currentFrame = frame({ width: 120, height: 60, data: Buffer.alloc(120 * 60 * 4), lockedSlots: [{ team: 'dire', index: 0 }] });
  await scan(env, 3);
  assert.equal(env.drafts.length, 1);
  assert.deepEqual(env.drafts[0].enemies, [11]);
  assert.equal(env.controller.getStatus().calibrated, true);
  assert.deepEqual(env.saves, []);
});

test('minor edge jitter preserves stability; a layout shift retains locked picks while new evidence builds', async t => {
  let shift = 0;
  const env = setup(t, {
    readSettings: () => ({ calibrations: [] }),
    autoCalibration: () => {
      const detected = calibration('visual-cues');
      detected.slots.forEach(slot => { slot.x += shift; });
      return detected;
    },
  });
  env.currentFrame.lockedSlots = [{ team: 'radiant', index: 0 }];
  await scan(env, 2);
  shift = 0.01; // One pixel at this test resolution.
  await scan(env);
  assert.equal(env.drafts.length, 1);
  shift = 0.08;
  env.candidates[0] = 26;
  await scan(env, 2);
  assert.equal(env.drafts.length, 1);
  assert.deepEqual(env.controller.getStatus().allies, [5]);
  await scan(env);
  assert.equal(env.drafts.length, 2);
  assert.deepEqual(env.drafts[1].allies, [26]);
});

test('capture failures report a pause and recover with new evidence', async t => {
  let fail = true;
  const env = setup(t, { captureFrame: () => { if (fail) throw new Error('Dota window missing'); return frame(); } });
  await scan(env);
  assert.equal(env.controller.getStatus().error, 'Dota window missing');
  assert.deepEqual(env.drafts, []);
  fail = false;
  await scan(env, 3);
  assert.equal(env.drafts.length, 1);
  assert.equal(env.controller.getStatus().error, null);
});

test('concurrent requests share capture and disabling cancels in-flight publication', async t => {
  const capture = deferred();
  let captures = 0;
  const env = setup(t, { captureFrame: () => { captures++; return capture.promise; } });
  const first = env.controller.scanOnce();
  const second = env.controller.scanOnce();
  await Promise.resolve(); await Promise.resolve();
  assert.equal(first, second);
  assert.equal(captures, 1);
  await env.controller.setEnabled(false);
  capture.resolve(frame());
  await first;
  assert.equal(env.controller.getStatus().status, 'disabled');
  assert.deepEqual(env.drafts, []);
  assert.equal(env.analyses, 0);
});

test('automatic polling runs at one second with no overlapping work and stop prevents rescheduling', async t => {
  const env = setup(t);
  await env.controller.setEnabled(true);
  assert.deepEqual(env.scheduler.delays(), [0]);
  await env.scheduler.run(0);
  assert.deepEqual(env.scheduler.delays(), [1000]);
  await env.scheduler.run(1000);
  await env.scheduler.run(1000);
  assert.equal(env.drafts.length, 1);
  assert.equal(env.captures, 3);
  env.controller.stop();
  assert.deepEqual(env.scheduler.delays(), []);
  await env.controller.scanOnce();
  assert.equal(env.captures, 3);
  assert.equal(env.saves.at(-1).enabled, true, 'shutdown should preserve the saved enabled preference');
});

test('capture timeout clears recognition and does not start overlapping native captures', async t => {
  const capture = deferred();
  let captures = 0;
  const env = setup(t, { captureFrame: () => { captures++; return capture.promise; } });
  const operation = env.controller.scanOnce();
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  await env.scheduler.run(10000);
  await operation;
  assert.match(env.controller.getStatus().error, /timed out/);
  const next = env.controller.scanOnce();
  await Promise.resolve(); await Promise.resolve();
  assert.equal(captures, 1);
  env.controller.stop();
  capture.resolve(frame());
  await next;
  assert.deepEqual(env.drafts, []);
});

test('getFrame exposes only a fresh UI preview and settings never contain image data', async t => {
  const env = setup(t);
  const preview = await env.controller.getFrame();
  assert.deepEqual(Object.keys(preview).sort(), ['dataUrl', 'height', 'width']);
  const input = { ...calibration('visual-cues'), screenshot: preview.dataUrl, data: Buffer.alloc(100), unrelated: 'secret' };
  await env.controller.saveCalibration(input);
  assert.equal(env.saves.length, 1);
  assert.deepEqual(Object.keys(env.saves[0]).sort(), ['calibrations', 'enabled']);
  const serialized = JSON.stringify(env.saves[0]);
  assert.ok(!serialized.includes('data:image'));
  assert.ok(!serialized.includes('secret'));
  assert.equal(env.saves[0].calibrations[0].lockMode, 'visual-cues');
  assert.ok(env.saves[0].calibrations[0].slots.every(slot => !slot.confirmedOnly));
  await env.controller.resetCalibration();
  assert.deepEqual(env.saves.at(-1).calibrations, []);
  assert.equal(env.controller.getStatus().requiresCalibration, true);
});

test('saving invalid geometry leaves existing calibration unchanged', async t => {
  const env = setup(t);
  const invalid = calibration(); invalid.slots[0].x = -0.2;
  await assert.rejects(env.controller.saveCalibration(invalid), /Invalid portrait rectangle/);
  assert.deepEqual(env.saves, []);
  await scan(env, 3);
  assert.equal(env.drafts.length, 1);
});

test('malformed candidate IDs and conflicting cross-team heroes are not published', async t => {
  const env = setup(t);
  env.candidates = [9999, 9999];
  await scan(env, 3);
  assert.deepEqual(env.drafts, []);
  env.candidates = [5, 5];
  await scan(env, 3);
  assert.deepEqual(env.drafts, []);
  assert.deepEqual(env.controller.getStatus().allies, []);
  assert.deepEqual(env.controller.getStatus().enemies, []);
});

test('arcana and persona portraits join the standard ones as extra templates of the same heroes', async t => {
  let raw = null;
  const picture = () => ({ width: 8, height: 8, data: Buffer.alloc(8 * 8 * 4), pixelFormat: 'bgra' });
  const env = setup(t, {
    loadVariants: async heroes => {
      assert.deepEqual(heroes.map(hero => hero.id), [5, 11, 26]);
      return [{ heroId: 11, variant: 'alt1', ...picture() }, { heroId: 99, variant: 'alt1', ...picture() }, { heroId: 5, ...picture() }, null];
    },
  });
  const prepare = env.engine.prepareTemplates;
  env.engine.prepareTemplates = templates => { raw = templates; return prepare(templates); };
  await scan(env, 3);
  assert.deepEqual(raw.map(item => [item.heroId, item.variant ?? null]), [[5, null], [11, null], [26, null], [11, 'alt1']]);
  assert.equal(env.controller.getStatus().templateCount, 4);
  assert.equal(env.drafts.length, 1);
});

test('without the Dota files the standard portraits still recognize the draft', async t => {
  const env = setup(t, { loadVariants: async () => { throw new Error('Dota 2 is not installed here.'); } });
  await scan(env, 3);
  assert.equal(env.controller.getStatus().templateCount, 3);
  assert.deepEqual(env.drafts[0].allies, [5]);
});

test('a strip that is briefly not found keeps the geometry found earlier in the draft', async t => {
  let found = true;
  const env = setup(t, {
    readSettings: () => ({ calibrations: [] }),
    autoCalibration: () => (found ? calibration('visual-cues') : null),
  });
  env.currentFrame.lockedSlots = [{ team: 'radiant', index: 0 }];
  await scan(env);
  found = false; // A badge covers part of a colour bar.
  await scan(env, 2);
  assert.equal(env.drafts.length, 1);
  assert.deepEqual(env.drafts[0].allies, [5]);
  assert.equal(env.controller.getStatus().calibrated, true);
  env.currentFrame = frame({ width: 160, height: 60, data: Buffer.alloc(160 * 60 * 4) });
  await scan(env);
  assert.equal(env.controller.getStatus().calibrated, false, 'geometry from another window shape is never reused');
});

test('with the kept geometry, an HDR draft is still read with HDR portraits', async t => {
  let found = true;
  const env = setup(t, {
    readSettings: () => ({ calibrations: [] }),
    autoCalibration: () => (found ? calibration('visual-cues') : null),
  });
  const bright = [], analyze = env.engine.analyzeFrame;
  env.engine.analyzeFrame = (...args) => { bright.push(args[3]?.brightCapture); return analyze(...args); };
  env.currentFrame.draftLayout = { detected: true, brightCapture: true };
  await scan(env);
  found = false; // This frame shows no strip, so it cannot tell HDR apart by itself.
  env.currentFrame.draftLayout = { detected: false };
  await scan(env);
  assert.deepEqual(bright, [true, true]);
});

test('movement of one rectangle only restarts confirmation of that slot', async t => {
  let shift = 0;
  const env = setup(t, { autoCalibration: () => {
    const detected = calibration('visual-cues');
    detected.slots[0].x += shift;
    return detected;
  } });
  env.currentFrame.lockedSlots = [{ team:'radiant', index:0 }, { team:'dire', index:0 }];
  await scan(env, 2);
  shift = .05;
  await scan(env);
  const status = env.controller.getStatus();
  assert.deepEqual(status.timings.reset, ['radiant:0']);
  assert.deepEqual(status.slots.map(s => s.stableFrames), [1,3]);
  assert.deepEqual(status.enemies, [11]);
  assert.deepEqual(status.allies, []);
});

test('partial geometry during an overlay does not retract a locked pick', async t => {
  const env = setup(t, { autoCalibration: () => calibration('visual-cues') });
  env.currentFrame.lockedSlots = [{ team:'radiant', index:0 }, { team:'dire', index:0 }];
  await scan(env, 3);
  env.currentFrame.draftLayout = { detected: false };
  env.currentFrame.lockedSlots = [];
  env.candidates = [];
  await scan(env, 6);
  assert.deepEqual(env.controller.getStatus().allies, [5]);
  assert.deepEqual(env.controller.getStatus().enemies, [11]);
  assert.equal(env.drafts.length, 1);
});

test('active scans include time to confirm the newest portrait and retry a missing window promptly', async t => {
  const env = setup(t, { activeIntervalMs: 210, autoCalibration: () => calibration('visual-cues') });
  env.state.gsi = { gameState: 'DOTA_GAMERULES_STATE_HERO_SELECTION' };
  env.currentFrame.draftVisible = false;
  await env.controller.setEnabled(true);
  await env.scheduler.run(0);
  assert.deepEqual(env.scheduler.delays(), [350]);
  env.currentFrame.draftVisible = true;
  env.currentFrame.lockedSlots = [{ team:'radiant', index:0 }];
  const first = env.clock;
  await env.scheduler.run(350);
  assert.equal(env.controller.getStatus().timings.settling, true);
  for (let i = 0; i < 2; i++) {
    env.clock += 210;
    await env.scheduler.run(210);
  }
  assert.equal(env.controller.getStatus().timings.settling, false);
  assert.equal(env.drafts[0].observedAt, first);
});
