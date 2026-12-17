'use strict';

// An opt-in local record of what the game feed and screen recognition saw
// during drafts, for finding out why a pick was missed. It is on only when
// Draft Desk starts with DRAFTDESK_TRACE=1. Files stay in
// userData/draft-trace and nothing is sent anywhere. The feed's player name,
// account and Steam IDs and its auth token are left out; the saved frames show
// only the ten visible portrait areas.

const fs = require('node:fs');
const path = require('node:path');

const DRAFT_PHASES = new Set(['DOTA_GAMERULES_STATE_HERO_SELECTION', 'DOTA_GAMERULES_STATE_STRATEGY_TIME']);
// Values that change every second whatever happens in the draft.
const TICKING = /clock|time_remaining|bonus_time|score|margin|stableFrames|^frames$/;
const round2 = value => Number.isFinite(value) ? Math.round(value * 100) / 100 : null;

function createDraftTrace({ dir, enabled = false, now = () => Date.now(), encodeFrame = null,
  keepRuns = 5, maxFrames = 80, frameGapMs = 2000, maxBytes = 8 * 1024 * 1024 } = {}) {
  const off = { enabled: false, dir: null, gsi() {}, vision() {}, board() {} };
  if (!enabled || !dir) return off;
  const pad = value => String(value).padStart(2, '0');
  const started = new Date(now());
  const name = `${started.getFullYear()}${pad(started.getMonth() + 1)}${pad(started.getDate())}-${pad(started.getHours())}${pad(started.getMinutes())}${pad(started.getSeconds())}`;
  const runDir = path.join(dir, name);
  try {
    fs.mkdirSync(runDir, { recursive: true });
    const runs = fs.readdirSync(dir, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && /^\d{8}-\d{6}$/.test(entry.name)).map(entry => entry.name).sort();
    for (const old of runs.slice(0, Math.max(0, runs.length - keepRuns))) fs.rmSync(path.join(dir, old), { recursive: true, force: true });
  } catch { return off; }
  const file = path.join(runDir, 'trace.jsonl');
  let bytes = 0, frames = 0, lastFrameAt = -Infinity, lastPhase;
  const last = {};

  function write(kind, data) {
    if (bytes >= maxBytes) return;
    const line = `${JSON.stringify({ t: new Date(now()).toISOString(), kind, ...data })}\n`;
    bytes += Buffer.byteLength(line);
    try { fs.appendFileSync(file, line); } catch {}
  }
  function changed(kind, value) {
    const key = JSON.stringify(value, (field, item) => TICKING.test(field) ? undefined : item);
    if (key === last[kind]) return false;
    last[kind] = key;
    return true;
  }

  function gsi(payload) {
    const map = payload?.map || {}, player = payload?.player || {}, hero = payload?.hero || {};
    const phase = typeof map.game_state === 'string' ? map.game_state : null;
    // Outside hero selection and strategy time only a change of phase is kept.
    if (!DRAFT_PHASES.has(phase) && phase === lastPhase) return;
    lastPhase = phase;
    const entry = {
      phase, matchId: map.matchid ?? null, clock: map.clock_time ?? null,
      team: player.team_name ?? null, teamSlot: player.team_slot ?? null, playerSlot: player.player_slot ?? null,
      heroId: hero.id ?? null, hero: typeof hero.name === 'string' ? hero.name : null,
      sections: Object.keys(payload || {}).filter(key => key !== 'auth'),
      playerFields: Object.keys(player).filter(key => !/^(name|steamid|accountid)$/i.test(key)),
      draft: payload?.draft ?? null,
    };
    if (changed('gsi', entry)) write('gsi', entry);
  }

  function vision(info, frame) {
    // Each read first reports "scanning"; the result follows.
    if (!info || info.running) return;
    const phase = info.gamePhase ?? null;
    const drafting = DRAFT_PHASES.has(phase);
    if ((drafting || frame?.draftLayout?.detected) && info.timings && info.lastScannedAt &&
        changed('scan', info.lastScannedAt)) write('scan', { ...info.timings, seconds: info.hud?.clock?.seconds ?? null, lineup: info.hud?.lineup ?? null });
    const entry = {
      status: info.status ?? null, message: info.message ?? null, error: info.error ?? null,
      side: info.side ?? null, phase, session: info.sessionId ?? null, layout: info.layoutProfile ?? null,
      allies: info.allies ?? [], enemies: info.enemies ?? [],
      slots: (Array.isArray(info.slots) ? info.slots : []).map(slot => ({
        i: slot.index, team: slot.team, hero: slot.heroId, status: slot.status, score: round2(slot.score), margin: round2(slot.margin),
        stable: slot.stable, stableFrames: slot.stableFrames, confirmed: slot.confirmed, source: slot.confirmationSource ?? null, variant: slot.variant ?? null, reason: slot.reason || null,
      })),
      capture: frame ? {
        width: frame.width, height: frame.height, draftVisible: frame.draftVisible ?? null,
        detected: frame.draftLayout?.detected ?? null, layoutReason: frame.draftLayout?.reason ?? null,
        brightCapture: frame.draftLayout?.brightCapture ?? null, lockedSlots: frame.lockedSlots ?? null,
      } : null,
    };
    // Outside a draft recognition starts over every few seconds: keep only a change of what it says.
    if (!changed('vision', drafting ? entry : { ...entry, session: null })) return;
    write('vision', entry);
    // A frame for each change, a couple of seconds apart, while the feed reports a draft
    // (or, without the feed, once the draft strip is found). None from menus or the game itself.
    const worthAFrame = drafting || (!phase && Boolean(entry.capture?.detected || entry.slots.length));
    if (!worthAFrame || !frame?.data || !encodeFrame || frames >= maxFrames || now() - lastFrameAt < frameGapMs) return;
    try {
      const strip = portraitStrip(frame);
      if (!strip) return;
      const image = encodeFrame(strip);
      if (!image?.length) return;
      const clock = new Date(now());
      const fileName = `frame-${String(frames + 1).padStart(3, '0')}-${pad(clock.getHours())}${pad(clock.getMinutes())}${pad(clock.getSeconds())}.jpg`;
      fs.writeFileSync(path.join(runDir, fileName), image);
      frames++;
      lastFrameAt = now();
      write('frame', { file: fileName });
    } catch {}
  }

  function board(view) {
    if (changed('board', view)) write('board', view);
  }

  return { enabled: true, dir: runDir, gsi, vision, board };
}

// Only use automatic geometry. Manual rectangles and full window screenshots
// can include player names or chat, even during hero selection.
function portraitStrip(frame) {
  const { width, height, data, draftLayout } = frame;
  const slots = draftLayout?.calibration?.slots;
  if (!draftLayout?.detected || slots?.length !== 10 || !data) return null;
  const rows = Math.floor(height * 0.07);
  if (!rows || data.length < width * rows * 4) return null;
  const pixels = Buffer.alloc(width * rows * 4);
  for (const slot of slots) {
    const x = Math.max(0, Math.ceil(slot.x * width));
    const end = Math.min(width, Math.floor((slot.x + slot.width) * width));
    const bottom = Math.min(rows, Math.floor((slot.y + slot.height) * height));
    if (x >= end || bottom < 1) return null;
    for (let y = 0; y < bottom; y++) {
      const start = (width * y + x) * 4;
      pixels.set(data.subarray(start, (width * y + end) * 4), start);
    }
  }
  if (frame.pixelFormat === 'rgba') {
    for (let i = 0; i < pixels.length; i += 4) {
      const r = pixels[i]; pixels[i] = pixels[i + 2]; pixels[i + 2] = r;
    }
  }
  return { width, height: rows, data: pixels };
}

module.exports = { createDraftTrace, portraitStrip };
