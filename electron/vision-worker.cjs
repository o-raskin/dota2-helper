'use strict';
const { parentPort } = require('node:worker_threads');
const engine = require('../core/vision.cjs');
let prepared, brightPrepared, session, warming;
const previous = new Map();

function bright() {
  if (brightPrepared) return brightPrepared;
  const raw = prepared.templates.map(({ heroId, variant, frame }) => {
    const data = new Uint8Array(frame.data.length);
    for (let i = 0; i < data.length; i++) data[i] = i % 4 === 3 ? frame.data[i] : Math.min(255, Math.round(frame.data[i] * 1.85));
    return { ...frame, heroId, variant, data };
  });
  brightPrepared = engine.prepareTemplates(raw);
  return brightPrepared;
}

// Let actual frames interrupt precomputation. Refined crops are shared across
// aspect ratios and computed only for contenders, never for the entire pool.
function warm() {
  if (warming || !prepared) return;
  const sets = [prepared, bright()];
  const queue = [false, true].flatMap(upper =>
    sets.flatMap(set => set.templates.map(template => ({ template, upper }))));
  warming = queue;
  function step() {
    if (warming !== queue) return;
    for (let n = 0; n < 4 && queue.length; n++) {
      const { template, upper } = queue.shift();
      engine.warmTemplates({ templates: [template] }, 1.53, upper);
    }
    if (queue.length) setImmediate(step);
    else warming = null;
  }
  setImmediate(step);
}

// Reuse a portrait comparison only after looking at this new frame. The cache
// never contains confirmation evidence or tracker state. A periodic full read
// also covers subtle animation, swaps and cumulative changes in exposure.
function sample(frame, box) {
  const out = new Uint8Array(24 * 16 * 3);
  let p = 0;
  for (let y = 0; y < 16; y++) for (let x = 0; x < 24; x++) {
    const off = 4 * ((box.y + Math.floor((y + 0.5) * box.height / 16)) * frame.width +
      box.x + Math.floor((x + 0.5) * box.width / 24));
    for (let c = 0; c < 3; c++) out[p++] = frame.data[off + c];
  }
  return out;
}
function samePicture(a,b) {
  let delta = 0, changed = 0;
  for (let i = 0; i < a.length; i++) {
    const diff = Math.abs(a[i] - b[i]);
    delta += diff;
    if (diff > 22) changed++;
    if (delta > 2 * a.length || changed > 8) return false;
  }
  return true;
}
function analyze(frame, calibration, options) {
  const set = options.brightCapture ? bright() : prepared;
  if (session !== options.sessionId) { session = options.sessionId; previous.clear(); }
  const start = performance.now();
  let compared = 0, reused = 0;
  const matchSlot = (slot, box, locked, compare) => {
    const key = slot.team + slot.index;
    const signature = [frame.width, frame.height, frame.pixelFormat, box.x, box.y, box.width, box.height, locked, options.brightCapture].join('/');
    const pixels = sample(frame, box);
    const old = previous.get(key);
    if (session != null && old?.signature === signature && start - old.time < 2400 && samePicture(old.pixels, pixels)) {
      reused++;
      return old.match;
    }
    const match = compare();
    compared++;
    if (session != null) previous.set(key, { signature, time: performance.now(), pixels, match });
    return match;
  };
  const result = engine.analyzeFrame(frame, set, calibration, { ...options, matchSlot,
    ...(options.brightCapture ? { minScore: 0.87, minMargin: 0.11 } : {}) });
  return { ...result, compared, reused };
}
parentPort.on('message', ({ id, type, templates, frame, calibration, options }) => {
  try {
    let value;
    if (type === 'prepare') {
      prepared = engine.prepareTemplates(templates);
      brightPrepared = null;
      warming = null;
      previous.clear();
      value = { count: prepared.count };
    } else if (type === 'warm') {
      warm();
      value = true;
    } else value = analyze(frame, calibration, options || {});
    parentPort.postMessage({ id, value });
  } catch (error) { parentPort.postMessage({ id, error: error.message }); }
});
