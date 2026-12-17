'use strict';

/** Conservative, local portrait recognition. No screen capture or game access.
 * Frames and templates use nativeImage.toBitmap()'s packed BGRA bytes by default.
 * Scores describe image similarity, not hero confidence or match probabilities.
 * Stability is deliberately independent from a pick being locked in.
 */
const SAMPLE_WIDTH = 32;
const SAMPLE_HEIGHT = 24;
// An arcana or persona portrait scores lower against the standard portrait
// (Shadow Fiend's red one: 0.82) but still far ahead of every other hero (0.48);
// a correct standard match leads by 0.35 or more. clearScore and clearMargin
// accept such a clear lead below minScore.
const DEFAULTS = Object.freeze({ minScore: 0.9, minMargin: 0.055, clearScore: 0.75, clearMargin: 0.25, aspectTolerance: 0.04, minPixels: 8 });
const PREPARED = Symbol('preparedPortraits');

function finite(value) { return typeof value === 'number' && Number.isFinite(value); }
function clamp(value, low, high) { return Math.max(low, Math.min(high, value)); }
function round(value) { return Math.round(value * 10000) / 10000; }
function settings(options = {}) {
  if (!options || typeof options !== 'object') options = {};
  return {
    minScore: finite(options.minScore) ? clamp(options.minScore, 0.5, 1) : DEFAULTS.minScore,
    minMargin: finite(options.minMargin) ? clamp(options.minMargin, 0.01, 1) : DEFAULTS.minMargin,
    clearScore: finite(options.clearScore) ? clamp(options.clearScore, 0.5, 1) : DEFAULTS.clearScore,
    clearMargin: finite(options.clearMargin) ? clamp(options.clearMargin, 0.05, 1) : DEFAULTS.clearMargin,
    aspectTolerance: finite(options.aspectTolerance) ? clamp(options.aspectTolerance, 0.005, 0.15) : DEFAULTS.aspectTolerance,
    minPixels: finite(options.minPixels) ? clamp(options.minPixels, 4, 64) : DEFAULTS.minPixels,
    filterText: options.filterText !== false,
  };
}

function readFrame(frame) {
  if (!frame || !Number.isInteger(frame.width) || !Number.isInteger(frame.height)
    || frame.width < 1 || frame.height < 1 || frame.width * frame.height > 64_000_000) {
    throw new TypeError('Image requires positive integer width and height within the pixel limit.');
  }
  const pixelFormat = frame.pixelFormat || 'bgra';
  if (pixelFormat !== 'bgra' && pixelFormat !== 'rgba') throw new TypeError('Pixel format must be bgra or rgba.');
  // A scan contains just the top rows. Geometry remains relative to the full window.
  const rows = frame.rows ?? frame.height;
  if (!Number.isInteger(rows) || rows < 1 || rows > frame.height) throw new TypeError('Invalid capture rows.');
  const data = frame.data;
  if (!(data instanceof Uint8Array || data instanceof Uint8ClampedArray)
    || data.byteLength < frame.width * rows * 4) {
    throw new TypeError('Image data must contain four packed bytes per pixel.');
  }
  return { width: frame.width, height: frame.height, rows, data, pixelFormat };
}

function rectangle(frame, box) {
  if (!box) return { x: 0, y: 0, width: frame.width, height: frame.height };
  const x = clamp(box.x, 0, frame.width);
  const y = clamp(box.y, 0, frame.height);
  return { x, y, width: clamp(box.width, 0, frame.width - x), height: clamp(box.height, 0, frame.height - y) };
}

function normalizedBox(slot, frame) {
  const x = Math.floor(slot.x * frame.width);
  const y = Math.floor(slot.y * frame.height);
  return {
    x, y,
    width: Math.min(frame.width, Math.ceil((slot.x + slot.width) * frame.width)) - x,
    height: Math.min(frame.height, Math.ceil((slot.y + slot.height) * frame.height)) - y,
  };
}

function centeredCrop(box, aspect, zoom = 1, shiftX = 0) {
  let width = box.width;
  let height = width / aspect;
  if (height > box.height) { height = box.height; width = height * aspect; }
  width *= zoom; height *= zoom;
  return {
    x: box.x + (box.width - width) / 2 + shiftX * (box.width - width),
    y: box.y + (box.height - height) / 2,
    width, height,
  };
}

function normalizeVector(values) {
  let square = 0;
  for (const value of values) square += value * value;
  const divisor = Math.sqrt(square);
  if (divisor > 0.00001) for (let i = 0; i < values.length; i++) values[i] /= divisor;
}

function describe(frame, box, upper = false) {
  const size = SAMPLE_WIDTH * SAMPLE_HEIGHT;
  const luma = new Float32Array(size);
  const colors = new Float32Array(4 * 4 * 3);
  const populations = new Uint16Array(16);
  const redOffset = frame.pixelFormat === 'bgra' ? 2 : 0;
  const blueOffset = frame.pixelFormat === 'bgra' ? 0 : 2;
  let mean = 0, alpha = 0, dark = 0, bright = 0, colorful = 0;
  for (let y = 0; y < SAMPLE_HEIGHT; y++) for (let x = 0; x < SAMPLE_WIDTH; x++) {
    const sx = clamp(box.x + (x + 0.5) * box.width / SAMPLE_WIDTH - 0.5
      + ((y + 0.5) / SAMPLE_HEIGHT - 0.5) * box.height * (box.shearX || 0), 0, frame.width - 1);
    const sy = clamp(box.y + (y + 0.5) * box.height / SAMPLE_HEIGHT - 0.5, 0, frame.height - 1);
    const x0 = Math.floor(sx), y0 = Math.floor(sy);
    const x1 = Math.min(frame.width - 1, x0 + 1), y1 = Math.min((frame.rows ?? frame.height) - 1, y0 + 1);
    const fx = sx - x0, fy = sy - y0;
    const offsets = [(y0 * frame.width + x0) * 4, (y0 * frame.width + x1) * 4,
      (y1 * frame.width + x0) * 4, (y1 * frame.width + x1) * 4];
    const weights = [(1 - fx) * (1 - fy), fx * (1 - fy), (1 - fx) * fy, fx * fy];
    const channels = [redOffset, 1, blueOffset, 3];
    const values = [0, 0, 0, 0];
    for (let k = 0; k < 4; k++) for (let c = 0; c < 4; c++) values[c] += frame.data[offsets[k] + channels[c]] * weights[k];
    const i = y * SAMPLE_WIDTH + x;
    const brightness = values[0] * 0.2126 + values[1] * 0.7152 + values[2] * 0.0722;
    luma[i] = brightness; mean += brightness; alpha += values[3];
    if (brightness < 40) dark++;
    if (brightness > 175) bright++;
    if (Math.max(...values.slice(0, 3)) - Math.min(...values.slice(0, 3)) > 28) colorful++;
    const block = Math.floor(y / (SAMPLE_HEIGHT / 4)) * 4 + Math.floor(x / (SAMPLE_WIDTH / 4));
    populations[block]++;
    for (let c = 0; c < 3; c++) colors[block * 3 + c] += values[c];
  }
  mean /= size;
  // The source artwork is much larger than a live pick cell. A small Gaussian
  // filter suppresses resize/JPEG aliasing before correlating edges.
  const rawLuma = luma.slice();
  for (let y = 0; y < SAMPLE_HEIGHT; y++) for (let x = 0; x < SAMPLE_WIDTH; x++) {
    let sum = 0, divisor = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const weight = (dx === 0 ? 2 : 1) * (dy === 0 ? 2 : 1);
      sum += rawLuma[clamp(y + dy, 0, SAMPLE_HEIGHT - 1) * SAMPLE_WIDTH + clamp(x + dx, 0, SAMPLE_WIDTH - 1)] * weight;
      divisor += weight;
    }
    luma[y * SAMPLE_WIDTH + x] = sum / divisor;
  }
  let variance = 0, edgeEnergy = 0, strongEdges = 0, weightedMean = 0, weightSum = 0;
  // The player's hero-level badge (a chevron with a number) covers the right side
  // of the pick portrait from about 0.45 of its height down; on dark portraits such
  // as Shadow Fiend's it outweighs the hero. Apply the same mask to references and
  // observations, never fill in pixels.
  // The top three eighths are above the rank text and the level badge.
  const weight = (x, y) => (upper && y >= SAMPLE_HEIGHT * 3 / 8) || x >= SAMPLE_WIDTH * 0.62 && y >= SAMPLE_HEIGHT * 0.4 ? (upper ? 0.01 : 0.06) : 1;
  for (let y = 0; y < SAMPLE_HEIGHT; y++) for (let x = 0; x < SAMPLE_WIDTH; x++) {
    const w = weight(x, y); weightedMean += luma[y * SAMPLE_WIDTH + x] * w; weightSum += w;
  }
  weightedMean /= weightSum;
  const gradients = new Float32Array(size * 2);
  for (let y = 0; y < SAMPLE_HEIGHT; y++) for (let x = 0; x < SAMPLE_WIDTH; x++) {
    const i = y * SAMPLE_WIDTH + x;
    const gx = x ? luma[i] - luma[i - 1] : 0;
    const gy = y ? luma[i] - luma[i - SAMPLE_WIDTH] : 0;
    gradients[i * 2] = gx * weight(x, y); gradients[i * 2 + 1] = gy * weight(x, y);
    const edge = Math.abs(gx) + Math.abs(gy);
    edgeEnergy += edge;
    if (edge > 55) strongEdges++;
    variance += (luma[i] - mean) ** 2;
  }
  const deviation = Math.sqrt(variance / size);
  for (let y = 0; y < SAMPLE_HEIGHT; y++) for (let x = 0; x < SAMPLE_WIDTH; x++) {
    const i = y * SAMPLE_WIDTH + x; luma[i] = (luma[i] - weightedMean) * weight(x, y);
  }
  normalizeVector(luma); normalizeVector(gradients);
  for (let block = 0; block < 16; block++) for (let c = 0; c < 3; c++) colors[block * 3 + c] /= populations[block];
  return { upper, luma, gradients, colors, mean, deviation, edgeEnergy: edgeEnergy / size,
    alpha: alpha / size, dark: dark / size, bright: bright / size,
    colorful: colorful / size, strongEdges: strongEdges / size };
}

function contentStatus(descriptor, options) {
  if (descriptor.alpha < 100) return { status: 'empty', reason: 'Transparent or missing portrait.' };
  if (descriptor.mean < 14) return { status: 'empty', reason: 'Slot is too dark to identify safely.' };
  if (descriptor.deviation < 6 && descriptor.edgeEnergy < 7) return { status: 'empty', reason: 'Slot is blank or has too little detail.' };
  if (options.filterText && descriptor.colorful < 0.065 && descriptor.dark > 0.43
    && descriptor.bright > 0.015 && descriptor.bright < 0.38 && descriptor.strongEdges > 0.04) {
    return { status: 'unknown', reason: 'Text-like interface content is not a portrait.' };
  }
  return null;
}

function dot(a, b) { let sum = 0; for (let i = 0; i < a.length; i++) sum += a[i] * b[i]; return clamp(sum, 0, 1); }
function similarity(a, b, best = 0) {
  // Colour and edge terms are each bounded by 0.25. Once a crop cannot
  // improve the current hero's score, skip the remaining vector products.
  const luminance = dot(a.luma, b.luma) * 0.5;
  if (luminance + 0.5 <= best) return best;
  let colorError = 0, colorWeights = 0;
  for (let i = 0; i < a.colors.length; i++) {
    // Right-hand colour blocks from a quarter of the height down: where the hero-level badge sits.
    const block = Math.floor(i / 3), weight = (a.upper && block >= 8) || block % 4 === 3 && block >= 4 ? 0.06 : 1;
    colorError += (a.colors[i] - b.colors[i]) ** 2 * weight; colorWeights += weight;
  }
  const color = Math.exp(-colorError / colorWeights / (2 * 55 ** 2));
  if (luminance + 0.25 + color * 0.25 <= best) return best;
  return clamp(luminance + dot(a.gradients, b.gradients) * 0.25 + color * 0.25, 0, 1);
}

function prepareTemplates(rawTemplates) {
  if (rawTemplates?.[PREPARED]) return rawTemplates;
  if (!Array.isArray(rawTemplates)) throw new TypeError('Portrait templates must be an array.');
  const seen = new Set(), errors = [], templates = [];
  for (const raw of rawTemplates) {
    try {
      // A hero can have several portraits: the standard one plus arcana and persona styles.
      const variant = raw?.variant === undefined || raw.variant === null || raw.variant === '' ? null : raw.variant;
      if (variant !== null && !/^[a-z0-9_]{1,40}$/.test(String(variant))) throw new TypeError('Portrait variant names must be short and lowercase.');
      const key = `${raw?.heroId}:${variant ?? ''}`;
      if (!Number.isInteger(raw?.heroId) || raw.heroId <= 0 || seen.has(key)) throw new TypeError('Hero IDs must be positive and unique for each portrait.');
      const frame = readFrame(raw);
      if (frame.width < 8 || frame.height < 8) throw new TypeError('Portrait template is too small.');
      seen.add(key);
      templates.push({ heroId: raw.heroId, variant, frame, cache: new Map() });
    } catch (error) { errors.push({ heroId: raw?.heroId ?? null, reason: error.message }); }
  }
  const heroCount = new Set(templates.map(template => template.heroId)).size;
  return { [PREPARED]: true, _visionTemplates: true, templates, count: templates.length, heroCount, errors };
}

function templateDescriptors(template, aspect, refine = false, upper = false) {
  // Rounding a standard top-strip portrait to integer pixels changes its
  // width/height by a few hundredths. Reuse the same reference crops.
  const ratioKey = Math.abs(aspect - 1.53) <= 0.025 ? 1.53 : Math.round(aspect * 100) / 100;
  const key = (upper ? 'upper:' : 'full:') + (refine ? 'refine' : ratioKey);
  if (template.cache.has(key)) return template.cache.get(key);
  const full = rectangle(template.frame);
  const values = [];
  if (refine) {
    // Dota's top strip stretches, crops and shears the landscape asset. Search
    // source crop width/height independently, after a cheap all-hero shortlist.
    for (const width of [1, 0.92, 0.84]) for (const height of [1, 0.86, 0.72]) {
      for (const dx of width === 1 ? [0] : [-0.05, 0, 0.05]) for (const dy of height === 1 ? [0] : [-0.04, 0, 0.04]) {
        const cropWidth = full.width * width, cropHeight = full.height * height;
        values.push(describe(template.frame, {
          x: clamp((full.width - cropWidth) / 2 + dx * full.width, 0, full.width - cropWidth),
          y: clamp((full.height - cropHeight) / 2 + dy * full.height, 0, full.height - cropHeight),
          width: cropWidth, height: cropHeight,
        }, upper));
      }
    }
  } else {
    for (const ratio of [1, 0.96, 1.04]) for (const zoom of [1, 0.9]) {
      values.push(describe(template.frame, centeredCrop(full, ratioKey * ratio, zoom), upper));
    }
    // Slightly off-center crops help when Dota crops a landscape portrait to a square.
    for (const shift of [-0.15, 0.15]) values.push(describe(template.frame, centeredCrop(full, ratioKey, 1, shift), upper));
    values.push(describe(template.frame, full, upper));
  }
  // Bound caches when a window is repeatedly resized or re-calibrated.
  if (template.cache.size >= 8) template.cache.delete(template.cache.keys().next().value);
  template.cache.set(key, values);
  return values;
}

/** Match an entire cropped image, or options.box in source-pixel coordinates.
 * heroId is null unless BOTH absolute similarity and runner-up margin pass.
 */
function matchPortrait(rawFrame, rawTemplates, options = {}) {
  let frame, prepared;
  const config = settings(options);
  try { frame = readFrame(rawFrame); prepared = prepareTemplates(rawTemplates); }
  catch (error) { return { heroId: null, score: 0, margin: 0, status: 'unknown', reason: error.message, confirmed: false }; }
  const box = rectangle(frame, options.box);
  if (![box.x, box.y, box.width, box.height].every(finite) || box.width < config.minPixels || box.height < config.minPixels) {
    return { heroId: null, score: 0, margin: 0, status: 'unknown', reason: 'Portrait region is too small or invalid.', confirmed: false };
  }
  if (box.y + box.height > frame.rows) return { heroId: null, score: 0, margin: 0, status: 'unknown', reason: 'Portrait is outside the captured strip.', confirmed: false };
  const upper = options.upper === true;
  const descriptor = describe(frame, box, upper);
  const ignored = contentStatus(descriptor, config);
  if (ignored) return { heroId: null, score: 0, margin: 0, ...ignored, confirmed: false };
  if ((prepared.heroCount ?? prepared.count) < 2) return { heroId: null, score: 0, margin: 0, status: 'unknown', reason: 'At least two distinct hero templates are required to measure ambiguity.', confirmed: false };
  const queries = [descriptor];
  const shears = finite(options.shearX) ? [clamp(options.shearX, -0.4, 0.4)] : [-0.16, 0, 0.16];
  for (const shearX of shears) for (const zoom of [1, 0.92]) {
    if (shearX !== 0 || zoom !== 1) queries.push(describe(frame, { ...centeredCrop(box, box.width / box.height, zoom), shearX }, upper));
  }
  // Each hero scores as its best portrait, so the runner-up is always a different hero.
  const aspect = box.width / box.height, byHero = new Map();
  for (const template of prepared.templates) {
    let score = 0;
    const candidates = templateDescriptors(template, aspect, false, upper);
    for (const query of queries) for (const candidate of candidates) score = Math.max(score, similarity(query, candidate, score));
    const entry = byHero.get(template.heroId);
    if (!entry || score > entry.score) byHero.set(template.heroId, { heroId: template.heroId, score, variant: template.variant });
  }
  const ranked = [...byHero.values()].sort((a, b) => b.score - a.score || a.heroId - b.heroId);
  for (const candidate of ranked.slice(0, 6)) {
    for (const template of prepared.templates) {
      if (template.heroId !== candidate.heroId) continue;
      const refined = templateDescriptors(template, aspect, true, upper);
      for (const query of queries) for (const item of refined) {
        const score = similarity(query, item, candidate.score);
        if (score > candidate.score) { candidate.score = score; candidate.variant = template.variant; }
      }
    }
  }
  ranked.sort((a, b) => b.score - a.score || a.heroId - b.heroId);
  const debug = options.debug ? { alternatives: ranked.slice(0, 3).map(item => ({ heroId: item.heroId, score: round(item.score), variant: item.variant })) } : {};
  const best = ranked[0], margin = Math.max(0, best.score - ranked[1].score);
  const score = round(best.score);
  const clearLead = best.score >= config.clearScore && margin >= config.clearMargin;
  // A rank ribbon can cover the whole bottom half. Preserve normal matches,
  // and accept a second view only on a locked card with the same top hero.
  if (!upper && options.locked && best.score >= 0.65 && margin >= 0.05 &&
      ((!clearLead && best.score < config.minScore) || margin < config.minMargin)) {
    const retry = matchPortrait(frame, prepared, { ...options, upper: true });
    if (retry.heroId === best.heroId) return { ...retry, upper: true, reason: 'Both views agree above the rank ribbon.' };
  }
  if (best.score < config.minScore && !clearLead) return { heroId: null, score, margin: round(margin), status: 'unknown', reason: 'No portrait passed the minimum similarity threshold.', confirmed: false, ...debug };
  const variant = best.variant ? { variant: best.variant } : {};
  if (best.score < config.minScore) return { heroId: best.heroId, score, margin: round(margin), status: 'candidate', reason: 'Portrait leads every other hero clearly (a cosmetic portrait scores lower); a lock requires separate confirmation evidence.', confirmed: false, ...variant, ...debug };
  if (margin < config.minMargin) return { heroId: null, score, margin: round(margin), status: 'unknown', reason: 'Portrait is ambiguous: the runner-up is too similar.', confirmed: false, ...debug };
  return { heroId: best.heroId, score, margin: round(margin), status: 'candidate', reason: best.variant ? `Portrait matches the hero's ${best.variant} style; a lock requires separate confirmation evidence.` : 'Portrait matches; a lock requires separate confirmation evidence.', confirmed: false, ...variant, ...debug };
}

/** Numeric similarity between one portrait image and one reference template. */
function scorePicture(rawFrame, rawTemplate, options = {}) {
  try {
    const frame = readFrame(rawFrame), reference = readFrame(rawTemplate);
    const box = rectangle(frame, options.box);
    if (![box.x, box.y, box.width, box.height].every(finite) || box.width < 4 || box.height < 4) return 0;
    const query = describe(frame, box);
    const template = { frame: reference, cache: new Map() };
    return round(Math.max(...templateDescriptors(template, box.width / box.height).map(item => similarity(query, item))));
  } catch { return 0; }
}

function validateCalibration(calibration, frame, options = {}) {
  const config = settings(options);
  const fail = reason => ({ valid: false, reason });
  if (!calibration || calibration.version !== 1) return fail('Calibrate the portrait slots first (calibration version 1 required).');
  if (!finite(calibration.aspectRatio) || calibration.aspectRatio < 0.25 || calibration.aspectRatio > 6) return fail('Calibration requires a valid reference aspect ratio.');
  if (!Array.isArray(calibration.slots) || calibration.slots.length < 1 || calibration.slots.length > 10) return fail('Calibration requires between one and ten portrait slots.');
  if (frame) {
    if (!Number.isInteger(frame.width) || !Number.isInteger(frame.height) || frame.width < 1 || frame.height < 1) return fail('Frame dimensions are invalid.');
    if (Math.abs((frame.width / frame.height) / calibration.aspectRatio - 1) > config.aspectTolerance) {
      return fail('The Dota window aspect ratio changed; recalibrate before reading picks.');
    }
  }
  const keys = new Set(), slots = [];
  for (const slot of calibration.slots) {
    if (!slot || !['radiant', 'dire'].includes(slot.team) || !Number.isInteger(slot.index) || slot.index < 0 || slot.index > 4) return fail('Each slot needs a Radiant/Dire team and an index from 0 to 4.');
    if (keys.has(`${slot.team}:${slot.index}`)) return fail('Calibration has duplicate team/slot indices.');
    keys.add(`${slot.team}:${slot.index}`);
    if (![slot.x, slot.y, slot.width, slot.height].every(finite)
      || slot.x < 0 || slot.y < 0 || slot.width <= 0 || slot.height <= 0
      || slot.x + slot.width > 1.000001 || slot.y + slot.height > 1.000001) return fail('Slot rectangles must stay inside normalized image coordinates.');
    const clean = { team: slot.team, index: slot.index, x: slot.x, y: slot.y, width: slot.width, height: slot.height, confirmedOnly: slot.confirmedOnly === true };
    if (frame) {
      const pixels = normalizedBox(clean, frame);
      if (pixels.width < config.minPixels || pixels.height < config.minPixels) return fail('Portrait slots are too small at this window size; recalibrate or enlarge Dota.');
    }
    slots.push(clean);
  }
  for (let i = 0; i < slots.length; i++) for (let j = i + 1; j < slots.length; j++) {
    const a = slots[i], b = slots[j];
    const area = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x))
      * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
    if (area > Math.min(a.width * a.height, b.width * b.height) * 0.25) return fail('Portrait regions overlap substantially; calibrate separate slots.');
  }
  return { valid: true, reason: 'Slot geometry and window aspect ratio match the calibration; this does not identify the game phase.',
    calibration: { version: 1, aspectRatio: calibration.aspectRatio, slots } };
}

function analyzeFrame(rawFrame, rawTemplates, calibration, options = {}) {
  let frame;
  try { frame = readFrame(rawFrame); }
  catch (error) { return { slots: [], layout: { valid: false, reason: error.message }, frame: null }; }
  const validated = validateCalibration(calibration, frame, options);
  if (!validated.valid) return { slots: [], layout: { valid: false, reason: validated.reason }, frame: { width: frame.width, height: frame.height } };
  let prepared;
  try { prepared = prepareTemplates(rawTemplates); }
  catch (error) { return { slots: [], layout: { valid: false, reason: error.message }, frame: { width: frame.width, height: frame.height } }; }
  const evidence = Array.isArray(options.lockEvidence) ? options.lockEvidence : [];
  const slots = validated.calibration.slots.map(slot => {
    const pixels = normalizedBox(slot, frame);
    const locked = options.lockedSlots?.some(cue => cue.team === slot.team && cue.index === slot.index);
    const compare = () => matchPortrait(frame, prepared, { ...options, box: pixels, locked });
    const match = options.matchSlot ? options.matchSlot(slot, pixels, !!locked, compare) : compare();
    const explicit = evidence.find(item => item?.team === slot.team && item.index === slot.index && item.heroId === match.heroId
      && ['gsi', 'manual', 'visual-lock-cue'].includes(item.source));
    const source = match.status !== 'candidate' ? null : explicit?.source || (slot.confirmedOnly ? 'calibrated-confirmed-row' : null);
    return { index: slot.index, team: slot.team, ...match, confirmed: Boolean(source), confirmationSource: source,
      reason: source ? `Portrait matches with explicit ${source} confirmation; temporal stability still needs checking.` : match.reason };
  });
  // A duplicate hero in two independent slots is an observation conflict. Drop
  // both rather than resolving the conflict by score or scan order.
  const counts = new Map();
  for (const slot of slots) if (slot.heroId !== null) counts.set(slot.heroId, (counts.get(slot.heroId) || 0) + 1);
  for (const slot of slots) if (counts.get(slot.heroId) > 1) Object.assign(slot, {
    heroId: null, status: 'unknown', confirmed: false, confirmationSource: null,
    reason: 'The same hero matched multiple slots; wait for a clear frame or recalibrate.',
  });
  return { slots, layout: { valid: true, reason: validated.reason }, frame: { width: frame.width, height: frame.height },
    templateCount: prepared.count, thresholds: { minScore: settings(options).minScore, minMargin: settings(options).minMargin } };
}

/** Require consecutive image matches. A stable preview remains unconfirmed. */
function createTracker(options = {}) {
  const required = Number.isInteger(options.stableFrames) ? clamp(options.stableFrames, 2, 30) : 3;
  let history = new Map();
  return {
    update(analysis) {
      if (!analysis?.layout?.valid || !Array.isArray(analysis.slots)) {
        history = new Map();
        return { ...analysis, slots: [], stableFramesRequired: required };
      }
      const next = new Map();
      const slots = analysis.slots.map(slot => {
        const key = `${slot.team}:${slot.index}`;
        const previous = history.get(key);
        const count = slot.status === 'candidate' && Number.isInteger(slot.heroId)
          ? previous?.heroId === slot.heroId ? Math.min(1000, previous.count + 1) : 1 : 0;
        if (count) next.set(key, { heroId: slot.heroId, count });
        const stable = count >= required;
        return { ...slot, stable, stableFrames: count,
          confirmed: stable && slot.status === 'candidate' && slot.confirmed === true && Boolean(slot.confirmationSource),
        };
      });
      history = next;
      return { ...analysis, slots, stableFramesRequired: required };
    },
    reset(keys) {
      if (keys) for (const key of keys) history.delete(key);
      else history = new Map();
    },
  };
}

function warmTemplates(prepared, aspect, upper = false) {
  for (const template of prepared.templates) templateDescriptors(template, aspect, false, upper);
}
module.exports = { warmTemplates, prepareTemplates, validateCalibration, analyzeFrame, matchPortrait, scorePicture, createTracker };
