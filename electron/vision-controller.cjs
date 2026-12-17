'use strict';

const path = require('node:path');
const { readClock, readRoles } = require('../core/draft-hud.cjs');
const { detectLockedSlots } = require('../core/draft-layout.cjs');

const MAX_CALIBRATIONS = 8;
const ASPECT_TOLERANCE = 0.015;
const DRAFT_PHASES = new Set(['DOTA_GAMERULES_STATE_HERO_SELECTION', 'DOTA_GAMERULES_STATE_STRATEGY_TIME']);
const FRAMES_TO_CLEAR = 3;
const slotKey = slot => `${slot.team}:${slot.index}`;

function copy(value) { return JSON.parse(JSON.stringify(value)); }
function dimension(value) { return Number.isInteger(value) && value > 0 && value <= 8192; }
function aspectMatches(left, right) {
  return Number.isFinite(left) && left > 0 && Math.abs(left - right) / left <= ASPECT_TOLERANCE;
}
function changedSlots(left, right, frame) {
  if (!left || left.lockMode !== right.lockMode || left.slots.length !== right.slots.length || !aspectMatches(left.aspectRatio, right.aspectRatio)) return null;
  return left.slots.filter((slot, index) => {
    const other = right.slots[index];
    return !(other && slot.team === other.team && slot.index === other.index && slot.confirmedOnly === other.confirmedOnly
      && Math.abs(slot.x - other.x) * frame.width <= 2 && Math.abs(slot.y - other.y) * frame.height <= 2
      && Math.abs(slot.width - other.width) * frame.width <= 2 && Math.abs(slot.height - other.height) * frame.height <= 2);
  }).map(slotKey);
}

// Whitelist persisted fields. In particular, screenshots/pixel buffers and
// unrelated app settings must never enter the controller's settings object.
function cleanCalibration(value) {
  if (!value || typeof value !== 'object' || !Array.isArray(value.slots) || value.slots.length > 10) return null;
  const confirmed = value.lockMode === 'confirmed-slots';
  return {
    version: 1,
    lockMode: confirmed ? 'confirmed-slots' : value.lockMode === 'visual-cues' ? 'visual-cues' : 'preview',
    layoutName: typeof value.layoutName === 'string' ? value.layoutName.trim().slice(0, 120) : 'Dota draft portraits',
    aspectRatio: Number(value.aspectRatio),
    slots: value.slots.map(slot => ({
      team: slot?.team, index: slot?.index,
      x: slot?.x, y: slot?.y, width: slot?.width, height: slot?.height,
      confirmedOnly: confirmed,
    })),
  };
}

/**
 * Coordinates capture, calibrated portrait recognition, and temporal evidence.
 * Electron image decoding stays in the host's captureFrame/loadTemplate hooks.
 * The only persisted values are enabled and calibrated portrait rectangles.
 */
function createVisionController(options = {}) {
  const {
    heroes = [], templateDirectory = '', captureFrame, loadTemplate, loadVariants,
    readState = () => ({}), onDraft = () => {}, onStatus = () => {},
    readSettings = () => ({}), saveSettings = () => {}, getLockEvidence, autoCalibration,
    intervalMs = 1000, timeoutMs = 10000, activeIntervalMs = null,
    now = () => Date.now(), scheduler = { setTimeout, clearTimeout },
  } = options;
  if (typeof captureFrame !== 'function' || typeof loadTemplate !== 'function') throw new TypeError('Vision requires captureFrame and loadTemplate callbacks.');
  const engine = options.engine || require('../core/vision.cjs');
  for (const name of ['prepareTemplates', 'validateCalibration', 'analyzeFrame', 'createTracker']) {
    if (typeof engine[name] !== 'function') throw new TypeError(`Vision engine is missing ${name}().`);
  }
  const tracker = engine.createTracker({ stableFrames: 3 });
  let knownHeroes = heroes.filter(hero => Number.isInteger(hero?.id) && hero.id > 0);
  let knownIds = new Set(knownHeroes.map(hero => hero.id));
  let templateGeneration = 0;
  const scanInterval = Number.isFinite(intervalMs) ? Math.max(100, intervalMs) : 1000;
  const operationTimeout = Number.isFinite(timeoutMs) ? Math.max(100, timeoutMs) : 10000;
  let saved;
  try { saved = readSettings(); } catch { saved = {}; }
  if (!saved || typeof saved !== 'object') saved = {};
  let calibrations = (Array.isArray(saved.calibrations) ? saved.calibrations : saved.calibration ? [saved.calibration] : [])
    .slice(-MAX_CALIBRATIONS).map(cleanCalibration).filter(calibration => calibration && Number.isFinite(calibration.aspectRatio) && calibration.aspectRatio > 0);
  let enabled = saved.enabled === true;
  let stopped = false, generation = 0, sessionId = 0, timer = null;
  let scanning = null, capturing = null, templatePromise = null, prepared = null, lastFrame = null, saveQueue = Promise.resolve();
  // The automatic strip geometry last found in this draft, and whether that
  // frame was clipped HDR video (read with brightened portraits).
  let lastAutomatic = null, lastAutomaticBright = false;
  let observedContext = null, activeCalibration = null, lastDraftKey = null;
  let unseenFrames = 0, settlingSince = null;
  const confirmedSlots = new Map();
  let firstLock = new Map();
  let hud = {}, rolesCandidate = null, rolesChecked = -Infinity, clockSample = null;
  function readHud(frame, calibration) {
    if (!frame.draftLayout?.detected && !frame.calibratedStrip?.detected) return;
    const at = frame.capturedAt || now();
    const seconds = readClock(frame);
    if (seconds !== null) {
      // A single noisy or stale digit must not suppress an automatic ask.
      const elapsed = clockSample ? (at - clockSample.at) / 1000 : Infinity;
      if (elapsed > 0 && elapsed < 4 && Math.abs(seconds + elapsed - clockSample.seconds) <= 1.25) {
        hud.clock = { seconds, at };
      } else if (hud.clock && !hud.clock.held && at - hud.clock.at < 2600) {
        // Keep the previous short round in force while checking a reset.
        // Do not briefly expose an unlimited budget between the two clocks.
        hud.clock = { seconds: Math.max(0, hud.clock.seconds - Math.floor((at - hud.clock.at) / 1000)), at, held: true };
      }
      clockSample = { seconds, at };
    }
    // Four labels establish ranked mode, but the missing label can be ours.
    // Retry only incomplete lineups and only promote a twice-confirmed reading.
    if ((!hud.lineup || Object.keys(hud.lineup.roles).length < 5) && at - rolesChecked >= 250) {
      rolesChecked = at;
      const lineup = readRoles(frame, calibration);
      if (lineup && JSON.stringify(lineup) === JSON.stringify(rolesCandidate) &&
          (!hud.lineup || (lineup.team === hud.lineup.team && Object.keys(lineup.roles).length === 5))) {
        hud.lineup = lineup;
      }
      rolesCandidate = lineup;
    }
  }
  let status = {
    enabled, running: false, status: enabled ? 'waiting' : 'disabled',
    message: enabled ? 'Waiting for a visible Dota draft.' : 'Automatic draft recognition is off.',
    error: null, calibrated: false, requiresCalibration: !calibrations.length,
    lastScannedAt: null, templateCount: 0, slots: [], allies: [], enemies: [],
    side: 'unknown', gamePhase: null, phaseKnown: false, frame: null, frameSize: null,
    calibration: null, layoutProfile: null, sessionId,
  };

  function getStatus() { return copy({ ...status, enabled, sessionId }); }
  function report(patch = {}) {
    status = { ...status, ...patch, enabled, sessionId };
    try { onStatus(getStatus()); } catch { /* A host UI failure must not break capture cleanup. */ }
    return getStatus();
  }
  function clearTimer() {
    if (timer !== null) scheduler.clearTimeout(timer);
    timer = null;
  }
  function resetEvidence() {
    tracker.reset();
    confirmedSlots.clear();
    firstLock.clear();
    hud = {}; rolesCandidate = null; rolesChecked = -Infinity; clockSample = null;
    status = { ...status, hud: {}, timings: null };
    unseenFrames = 0;
    settlingSince = null;
    sessionId++;
    activeCalibration = null;
    lastAutomatic = null;
    lastAutomaticBright = false;
    lastDraftKey = null;
    status = { ...status, slots: [], allies: [], enemies: [], lockedSlots: [], sessionId };
  }
  function pauseEvidence() {
    tracker.reset();
    firstLock.clear();
    rolesCandidate = null;
    clockSample = null;
    status = { ...status, timings: null };
    if (observedContext?.phase !== 'draft' && ++unseenFrames === FRAMES_TO_CLEAR) resetEvidence();
    else status = { ...status, slots: status.slots.filter(slot => slot.confirmed) };
  }
  function settings() { return { enabled, calibrations: copy(calibrations) }; }
  function persist(next) {
    const snapshot = copy(next);
    const operation = saveQueue.catch(() => {}).then(() => saveSettings(snapshot));
    saveQueue = operation;
    return operation;
  }
  function currentContext() {
    const raw = readState() || {};
    const state = raw.state || raw;
    const gsi = raw.integration?.gsi || raw.gsi || raw;
    const side = ['radiant', 'dire'].includes(state.side) ? state.side : 'unknown';
    const receivedAt = gsi.lastReceivedAt ? Date.parse(gsi.lastReceivedAt) : NaN;
    const stale = Number.isFinite(receivedAt) && now() - receivedAt > 30000;
    const gamePhase = !stale && typeof gsi.gameState === 'string' && gsi.gameState ? gsi.gameState : null;
    const rawMatch = gsi.matchId || state.matchId || null;
    const matchId = rawMatch && String(rawMatch) !== '0' ? String(rawMatch) : null;
    const phase = DRAFT_PHASES.has(gamePhase) ? 'draft' : gamePhase;
    return { side, phase, gamePhase, phaseKnown: Boolean(gamePhase), matchId };
  }
  function sameDraft(left, right) {
    return left && left.side === right.side && left.phase === right.phase
      && (!left.matchId || !right.matchId || left.matchId === right.matchId);
  }
  function observeContext(context) {
    const continues = sameDraft(observedContext, context);
    if (!continues) resetEvidence();
    observedContext = { ...context, matchId: context.matchId || (continues ? observedContext.matchId : null) };
    status = { ...status, side: context.side, gamePhase: context.gamePhase, phaseKnown: context.phaseKnown };
  }
  function deadline(promise, message) {
    let handle;
    const timeout = new Promise((_, reject) => {
      handle = scheduler.setTimeout(() => reject(new Error(message)), operationTimeout);
      handle?.unref?.();
    });
    return Promise.race([promise, timeout]).finally(() => scheduler.clearTimeout(handle));
  }
  async function takeFrame() {
    if (!capturing) {
      const pending = Promise.resolve().then(() => captureFrame());
      capturing = pending;
      pending.finally(() => { if (capturing === pending) capturing = null; }).catch(() => {});
    }
    const frame = await deadline(capturing, 'Dota capture timed out. Restore its window and try again.');
    if (!frame || !dimension(frame.width) || !dimension(frame.height) || frame.width * frame.height > 32 * 1024 * 1024) throw new Error('Dota returned an invalid capture size.');
    return frame;
  }
  function rememberFrame(frame) {
    lastFrame = frame;
    status = { ...status, frame: { width: frame.width, height: frame.height }, frameSize: { width: frame.width, height: frame.height } };
  }
  async function templates() {
    if (prepared) return prepared;
    if (!templatePromise) {
      const generationAtStart = templateGeneration;
      const heroesAtStart = knownHeroes;
      templatePromise = (async () => {
        const raw = [];
        for (const hero of heroesAtStart) {
          try {
            const template = await loadTemplate(hero, path.join(templateDirectory, `${hero.id}.png`));
            if (template) raw.push({ ...template, heroId: hero.id });
          } catch { /* One unavailable portrait does not disable all other heroes. */ }
        }
        // Arcana and persona portraits: more templates for the same heroes.
        if (typeof loadVariants === 'function') {
          try {
            const known = new Set(heroesAtStart.map(hero => hero.id));
            for (const item of (await loadVariants(heroesAtStart)) || []) if (known.has(item?.heroId) && item.variant) raw.push(item);
          } catch { /* The standard portraits still work without them. */ }
        }
        const result = await engine.prepareTemplates(raw);
        const count = Number(result?.count ?? result?.templates?.length ?? 0);
        if (!Number.isInteger(count) || count <= 0) throw new Error('No hero portrait templates could be loaded.');
        // A hero-list refresh during preparation makes this result stale.
        if (generationAtStart === templateGeneration) {
          prepared = result;
          status = { ...status, templateCount: count };
        }
        return result;
      })();
      templatePromise.catch(() => { templatePromise = null; });
    }
    return deadline(templatePromise, 'Hero portrait preparation timed out.');
  }
  // The geometry to read this frame with, and whether the frame is clipped HDR video.
  async function findCalibration(frame) {
    const aspectRatio = frame.width / frame.height;
    const brightCapture = frame.draftLayout?.brightCapture === true || frame.calibratedStrip?.brightCapture === true;
    // The host may recognize the standard Dota strip geometry directly in
    // every frame. This ephemeral calibration adapts when the HUD moves even
    // at the same aspect ratio; no screenshot or inferred geometry is saved.
    if (typeof autoCalibration === 'function') {
      const detected = cleanCalibration(await autoCalibration(frame));
      if (detected && aspectMatches(detected.aspectRatio, aspectRatio)) {
        const validation = await engine.validateCalibration(detected, frame);
        if (validation?.valid) {
          lastAutomatic = cleanCalibration({ ...detected, ...(validation.calibration || {}), lockMode: detected.lockMode });
          lastAutomaticBright = brightCapture;
          return { calibration: lastAutomatic, brightCapture };
        }
      }
      // The strip does not move during a draft, but a badge or a hover can hide part of one
      // colour bar for a while. Keep reading with the geometry found earlier in this draft,
      // and with that frame's HDR state: a frame without a strip cannot tell.
      if (lastAutomatic && aspectMatches(lastAutomatic.aspectRatio, aspectRatio)) {
        const validation = await engine.validateCalibration(lastAutomatic, frame);
        if (validation?.valid) return { calibration: cleanCalibration({ ...lastAutomatic, ...(validation.calibration || {}), lockMode: lastAutomatic.lockMode }), brightCapture: lastAutomaticBright };
      }
    }
    for (const calibration of [...calibrations].reverse()) {
      if (!aspectMatches(calibration.aspectRatio, aspectRatio)) continue;
      const validation = await engine.validateCalibration(calibration, frame);
      if (validation?.valid) return { calibration: cleanCalibration({ ...calibration, ...(validation.calibration || {}), lockMode: calibration.lockMode }), brightCapture };
    }
    return null;
  }
  function publicSlots(slots) {
    if (!Array.isArray(slots)) return [];
    return slots.slice(0, 10).map(slot => ({
      index: Number.isInteger(slot.index) ? slot.index : null,
      team: ['radiant', 'dire'].includes(slot.team) ? slot.team : null,
      heroId: Number.isInteger(slot.heroId) && knownIds.has(slot.heroId) ? slot.heroId : null,
      score: Number.isFinite(slot.score) ? Math.max(0, Math.min(1, slot.score)) : 0,
      margin: Number.isFinite(slot.margin) ? Math.max(0, Math.min(1, slot.margin)) : 0,
      status: ['candidate', 'unknown', 'empty', 'confirmed'].includes(slot.status) ? slot.status : 'unknown',
      reason: typeof slot.reason === 'string' ? slot.reason.slice(0, 240) : '',
      stable: slot.stable === true,
      stableFrames: Number.isInteger(slot.stableFrames) ? Math.max(0, slot.stableFrames) : 0,
      confirmed: slot.confirmed === true && slot.stable === true && Number.isInteger(slot.heroId) && knownIds.has(slot.heroId)
        && ['radiant', 'dire'].includes(slot.team) && Number.isInteger(slot.index) && slot.index >= 0 && slot.index <= 4
        && ['calibrated-confirmed-row', 'visual-lock-cue', 'gsi'].includes(slot.confirmationSource),
      confirmationSource: ['calibrated-confirmed-row', 'visual-lock-cue', 'gsi'].includes(slot.confirmationSource) ? slot.confirmationSource : null,
      variant: typeof slot.variant === 'string' && Number.isInteger(slot.heroId) ? slot.variant.slice(0, 40) : null,
    }));
  }
  function confirmedDraft(slots, side) {
    const radiant = new Set(), dire = new Set();
    for (const slot of slots) {
      if (!slot.confirmed || slot.heroId === null) continue;
      if (slot.team === 'radiant') radiant.add(slot.heroId);
      if (slot.team === 'dire') dire.add(slot.heroId);
    }
    // A hero cannot be a confirmed pick for both teams in All Pick. Preserve
    // uncertainty rather than silently assigning a contradictory match.
    for (const id of [...radiant]) if (dire.has(id)) { radiant.delete(id); dire.delete(id); }
    const allies = side === 'radiant' ? [...radiant] : [...dire];
    const enemies = side === 'radiant' ? [...dire] : [...radiant];
    return { allies, enemies };
  }
  // A locked pick can outlast a bad image read. Replace it only after a
  // different portrait locks stably, or clear it after sustained loss of its cue.
  function retainConfirmed(slots, cues, complete) {
    const observed = new Map(slots.filter(slot => slot.confirmed).map(slot => [slot.heroId, slotKey(slot)]));
    return slots.map(slot => {
      const key = slotKey(slot);
      const previous = confirmedSlots.get(key);
      if (slot.confirmed) {
        confirmedSlots.set(key, { slot, missingCue: 0 });
        return slot;
      }
      if (!previous) return slot;
      const movedTo = observed.get(previous.slot.heroId);
      previous.missingCue = cues.has(key) ? 0 : complete ? previous.missingCue + 1 : previous.missingCue;
      if ((movedTo && movedTo !== key) || previous.missingCue >= FRAMES_TO_CLEAR) {
        confirmedSlots.delete(key);
        return slot;
      }
      return { ...previous.slot, reason: 'Last confirmed pick, waiting for a fresh portrait read.' };
    });
  }
  async function performScan(requestGeneration) {
    const started = now();
    const context = currentContext();
    observeContext(context);
    if (context.phaseKnown && !DRAFT_PHASES.has(context.gamePhase)) {
      return report({ running: false, status: 'paused', message: 'Recognition pauses outside hero selection and strategy time.', error: null });
    }
    report({ running: true, status: 'scanning', message: 'Reading Dota draft portraits.', error: null });
    try {
      const frame = await takeFrame();
      const captured = now();
      if (stopped || generation !== requestGeneration) return getStatus();
      rememberFrame(frame);
      const newContext = currentContext();
      if (!sameDraft(observedContext, newContext)) {
        observeContext(newContext);
        return report({ running: false, status: 'waiting', message: 'Game context changed. Waiting for fresh draft evidence.' });
      }
      if (frame.draftVisible === false || frame.layoutVisible === false) {
        pauseEvidence();
        return report({ running: false, status: 'paused', message: frame.reason || 'Dota draft portraits are not visible.', error: null });
      }
      const found = await findCalibration(frame);
      if (stopped || generation !== requestGeneration) return getStatus();
      if (!found) {
        pauseEvidence();
        return report({ running: false, status: 'calibration-required', calibrated: false, requiresCalibration: true, calibration: null, layoutProfile: null,
          message: calibrations.length ? 'The Dota window layout changed. Calibrate this window size before recognition resumes.' : 'Calibrate Dota’s fixed portrait slots to enable recognition.', error: null });
      }
      const { calibration, brightCapture } = found;
      const moved = changedSlots(activeCalibration, calibration, frame);
      if (moved === null || moved.length) tracker.reset(moved);
      const complete = frame.draftLayout?.detected !== false || !!frame.calibratedStrip;
      const lockedSlots = complete ? (frame.lockedSlots || []) : detectLockedSlots(frame, calibration, brightCapture);
      // The feed can still report HERO_SELECTION while Steam obscures the strip.
      // A missing bar in that case is not evidence of an unlocked hero.
      if (!complete && !lockedSlots.length && !frame.lockedSlots?.length && !getLockEvidence && frame.width >= 320) {
        pauseEvidence();
        return report({ running: false, status: 'paused', message: 'Draft strip obscured. Keeping confirmed picks.', error: null });
      }
      readHud(frame, calibration);
      activeCalibration = calibration;
      status = { ...status, calibrated: true, requiresCalibration: false, calibration: copy(calibration), layoutProfile: calibration.layoutName };
      if (!frame.data || frame.data.length < frame.width * (frame.rows ?? frame.height) * 4) throw new Error('Dota capture did not provide readable portrait pixels.');
      const preparedTemplates = await templates();
      if (stopped || generation !== requestGeneration) return getStatus();
      const preparedAt = now();
      let analysis = await deadline(Promise.resolve(engine.analyzeFrame({ ...frame, pixelFormat: frame.pixelFormat || 'bgra' }, preparedTemplates, calibration,
        { lockEvidence: Array.isArray(frame.lockEvidence) ? frame.lockEvidence : [],
          brightCapture, lockedSlots, sessionId })), 'Dota portrait recognition timed out.');
      if (stopped || generation !== requestGeneration) return getStatus();
      const finalContext = currentContext();
      if (!sameDraft(observedContext, finalContext)) {
        observeContext(finalContext);
        return report({ running: false, status: 'waiting', message: 'Game context changed. Waiting for fresh draft evidence.' });
      }
      if (!analysis?.layout?.valid) {
        pauseEvidence();
        return report({ running: false, status: 'paused', message: analysis?.layout?.reason || 'The calibrated draft layout is not visible.', error: null });
      }
      // Capture-side visual cues describe which physical slots have a visible
      // locked-pick stripe. Bind them to this frame's exact portrait candidate;
      // neither temporal stability nor a cue on a different slot confirms it.
      let lockEvidence = [];
      if (typeof getLockEvidence === 'function') {
        const result = await getLockEvidence(frame, calibration, analysis);
        if (Array.isArray(result)) lockEvidence = result;
      }
      if (stopped || generation !== requestGeneration) return getStatus();
      analysis = { ...analysis, slots: (analysis.slots || []).map(slot => {
        if (slot.status !== 'candidate' || !knownIds.has(slot.heroId)) return slot;
        const cue = lockedSlots.some(item => item?.team === slot.team && item.index === slot.index);
        const exactEvidence = lockEvidence.find(item => item?.team === slot.team && item.index === slot.index && item.heroId === slot.heroId
          && ['visual-lock-cue', 'gsi'].includes(item.source));
        if (!cue && !exactEvidence) return slot;
        return { ...slot, confirmed: true, confirmationSource: exactEvidence?.source || 'visual-lock-cue',
          reason: slot.upper ? 'Confirmed above the rank ribbon.' : 'Portrait matches a slot with an explicit current-frame locked-pick cue.' };
      }) };
      const observedLocks = new Map();
      for (const slot of analysis.slots) {
        if (!slot.confirmed || !knownIds.has(slot.heroId)) continue;
        const key = slotKey(slot);
        const previous = moved && !moved.includes(key) && firstLock.get(key);
        observedLocks.set(key, previous?.heroId === slot.heroId ? previous :
          { heroId: slot.heroId, at: frame.capturedAt || captured });
      }
      firstLock = observedLocks;
      const tracked = await tracker.update(analysis);
      if (stopped || generation !== requestGeneration) return getStatus();
      const publicationContext = currentContext();
      if (!sameDraft(observedContext, publicationContext)) {
        observeContext(publicationContext);
        return report({ running: false, status: 'waiting', message: 'Game context changed. Waiting for fresh draft evidence.' });
      }
      unseenFrames = 0;
      const cues = new Set([...lockedSlots, ...lockEvidence, ...analysis.slots.filter(slot => slot.confirmed)].filter(Boolean).map(slotKey));
      const slots = retainConfirmed(publicSlots(tracked?.slots), cues, complete);
      // A new round can reveal several portraits before their third frame.
      // Hold an older queued request until these lock candidates settle.
      const pendingLock = slots.some(slot => !slot.stable && slot.status === 'candidate' &&
        lockedSlots.some(cue => cue.team === slot.team && cue.index === slot.index));
      settlingSince = pendingLock ? settlingSince ?? now() : null;
      const settling = pendingLock && now() - settlingSince < 1500;
      const timings = { settling, captureMs: captured - started, prepareMs: preparedAt - captured, matchMs: now() - preparedAt,
        totalMs: now() - started, compared: analysis.compared, reused: analysis.reused,
        reset: moved === null ? ['layout'] : moved, incomplete: !complete };
      status = { ...status, hud: copy(hud), timings };
      const draft = context.side === 'unknown' ? { allies: [], enemies: [] } : confirmedDraft(slots, context.side);
      const timestamp = new Date(now()).toISOString();
      const hasConfirmed = draft.allies.length + draft.enemies.length > 0;
      // Publish only a changed set of confirmed picks.
      if (context.side !== 'unknown' && (hasConfirmed || lastDraftKey !== null)) {
        const draftKey = JSON.stringify([sessionId, context.side, draft.allies, draft.enemies]);
        if (lastDraftKey !== draftKey) {
          const newLocks = tracked.slots.filter(s => s.confirmed && s.stableFrames === 3)
            .map(s => firstLock.get(slotKey(s))?.at).filter(Number.isFinite);
          const observedAt = newLocks.length ? Math.max(...newLocks) : frame.capturedAt || captured;
          await onDraft({ ...draft, observedAt, hud: copy(hud), slots: copy(slots), source: 'vision', side: context.side,
            frame: { width: frame.width, height: frame.height }, timestamp, sessionId, matchId: publicationContext.matchId || observedContext.matchId });
          if (stopped || generation !== requestGeneration) return getStatus();
          lastDraftKey = draftKey;
        }
      }
      const message = context.side === 'unknown' ? 'Choose your team side so recognized picks can be separated.'
        : hasConfirmed ? `Recognized ${draft.allies.length} allied and ${draft.enemies.length} enemy confirmed picks.`
          : calibration.lockMode === 'preview' ? 'Preview portraits are visible. Confirmed picks require calibrated fixed slots or visible lock cues.'
            : 'Waiting for clear, stable confirmed portraits. Uncertain slots stay unknown.';
      return report({ ...draft, slots, lockedSlots: lockedSlots.map(slotKey), running: false, status: context.side === 'unknown' ? 'side-required' : hasConfirmed ? 'tracking' : 'waiting',
        lastScannedAt: timestamp, message, error: null });
    } catch (error) {
      if (stopped || generation !== requestGeneration) return getStatus();
      lastFrame = null;
      pauseEvidence();
      return report({ running: false, status: 'paused', message: error?.message || 'Dota recognition paused.', error: error?.message || 'Dota recognition paused.' });
    }
  }
  function scanOnce() {
    if (stopped) return Promise.resolve(getStatus());
    if (scanning) return scanning;
    const requestedGeneration = generation;
    const operation = Promise.resolve().then(() => performScan(requestedGeneration)).catch(error => {
      if (stopped || generation !== requestedGeneration) return getStatus();
      pauseEvidence();
      return report({ running: false, status: 'paused', message: error?.message || 'Dota recognition paused.', error: error?.message || 'Dota recognition paused.' });
    });
    scanning = operation;
    operation.finally(() => { if (scanning === operation) scanning = null; }).catch(() => {});
    return operation;
  }
  function schedule(delay = scanInterval) {
    clearTimer();
    if (!enabled || stopped) return;
    timer = scheduler.setTimeout(async () => {
      timer = null;
      if (!enabled || stopped) return;
      const before = now();
      const result = await scanOnce();
      const active = result.calibrated && ['waiting', 'tracking', 'side-required'].includes(result.status);
      const retryDraft = activeIntervalMs && DRAFT_PHASES.has(result.gamePhase);
      const next = active && activeIntervalMs ? Math.max(10, activeIntervalMs - (now() - before))
        : retryDraft ? Math.min(scanInterval, 350) : scanInterval;
      if (enabled && !stopped) schedule(next);
    }, delay);
    timer?.unref?.();
  }
  async function setEnabled(value) {
    if (typeof value !== 'boolean') throw new TypeError('Vision enabled must be a boolean.');
    if (stopped) throw new Error('The vision controller has stopped.');
    generation++;
    clearTimer();
    enabled = value;
    resetEvidence();
    report({ running: false, status: value ? 'waiting' : 'disabled', error: null,
      message: value ? 'Waiting for a visible Dota draft.' : 'Automatic draft recognition is off.' });
    await persist(settings());
    if (enabled && !stopped) { warm(); schedule(0); }
    return getStatus();
  }
  async function getFrame() {
    if (stopped) throw new Error('The vision controller has stopped.');
    try {
      const frame = await takeFrame();
      if (stopped) throw new Error('The vision controller has stopped.');
      rememberFrame(frame);
      if (typeof frame.dataUrl !== 'string' || !frame.dataUrl.startsWith('data:image/')) throw new Error('Dota did not provide an image preview.');
      return { dataUrl: frame.dataUrl, width: frame.width, height: frame.height };
    } catch (error) {
      if (!stopped) { lastFrame = null; report({ status: 'paused', running: false, error: error.message, message: error.message }); }
      throw error;
    }
  }
  async function saveCalibration(value) {
    if (stopped) throw new Error('The vision controller has stopped.');
    const candidate = cleanCalibration(value);
    if (!candidate) throw new Error('Calibration must contain valid portrait rectangles.');
    if (!Number.isFinite(candidate.aspectRatio) && lastFrame) candidate.aspectRatio = lastFrame.width / lastFrame.height;
    if (!Number.isFinite(candidate.aspectRatio) || candidate.aspectRatio <= 0) throw new Error('Capture Dota before saving a calibration.');
    const validation = await engine.validateCalibration(candidate, lastFrame || undefined);
    if (!validation?.valid) throw new Error(validation?.reason || 'Invalid Dota portrait calibration.');
    const normalized = cleanCalibration({ ...candidate, ...(validation.calibration || {}), lockMode: candidate.lockMode });
    const next = [...calibrations.filter(old => !aspectMatches(old.aspectRatio, normalized.aspectRatio)), normalized].slice(-MAX_CALIBRATIONS);
    await persist({ enabled, calibrations: next });
    generation++;
    calibrations = next;
    resetEvidence();
    report({ calibrated: true, requiresCalibration: false, calibration: copy(normalized), layoutProfile: normalized.layoutName, running: false,
      status: enabled ? 'waiting' : 'disabled', message: 'Dota portrait calibration saved.', error: null });
    if (enabled) schedule(0);
    return getStatus();
  }
  async function resetCalibration() {
    if (stopped) throw new Error('The vision controller has stopped.');
    await persist({ enabled, calibrations: [] });
    generation++;
    calibrations = [];
    resetEvidence();
    report({ calibrated: false, requiresCalibration: true, calibration: null, layoutProfile: null, running: false,
      status: 'calibration-required', message: 'Calibrate Dota’s fixed portrait slots to enable recognition.', error: null });
    if (enabled) schedule(0);
    return getStatus();
  }
  function stop() {
    generation++;
    clearTimer();
    stopped = true;
    enabled = false;
    lastFrame = null;
    resetEvidence();
    return report({ running: false, status: 'stopped', message: 'Draft recognition stopped.' });
  }
  function resetDraft() {
    generation++;
    resetEvidence();
    if (enabled && !stopped) schedule(0);
  }

  /** Replace the hero list (for example after a new hero is released). */
  function setHeroes(next) {
    const filtered = (Array.isArray(next) ? next : []).filter(hero => Number.isInteger(hero?.id) && hero.id > 0);
    const ids = new Set(filtered.map(hero => hero.id));
    if (!filtered.length || (ids.size === knownIds.size && [...ids].every(id => knownIds.has(id)))) return false;
    knownHeroes = filtered;
    knownIds = ids;
    templateGeneration++;
    prepared = null;
    templatePromise = null;
    return true;
  }

  function warm() {
    if (engine.warm) templates().then(() => { if (!stopped && enabled) return engine.warm(); }).catch(() => {});
  }
  if (enabled) { warm(); schedule(0); }
  return { setEnabled, scanOnce, getFrame, saveCalibration, resetCalibration, resetDraft, stop, getStatus, setHeroes };
}

module.exports = { createVisionController };
