'use strict';

const AUTO_DELAY_MS = 350;
const CLICK_RESERVE_MS = 2000;

// A missing frame is not a new round. Retain the last reliable deadline until
// a newer clock is confirmed or the host creates another draft session.
function observeClock(session, vision, gsi, now = Date.now()) {
  const sample = gsi.clock && now - gsi.clock.at < 2000 ? gsi.clock : vision.enabled && vision.hud?.clock;
  if (sample && sample.at <= now && (!session.pickClock || sample.at >= session.pickClock.at)) {
    session.pickClock = sample;
  }
}

function liveContext(state, session, vision, gsi, now = Date.now()) {
  const active = !gsi.gameState || now - Date.parse(gsi.lastReceivedAt) > 30000 ||
    ['DOTA_GAMERULES_STATE_HERO_SELECTION', 'DOTA_GAMERULES_STATE_STRATEGY_TIME'].includes(gsi.gameState);
  const hud = active && vision.enabled ? vision.hud : null;
  const lineup = hud?.lineup?.team === state.side ? hud.lineup : null;
  const detectedRole = lineup?.roles[session.mySlot] || null;
  const detectedMode = lineup ? 'ranked' : null;
  const role = (!session.roleOverride && detectedRole) || state.role;
  const matchType = (!session.modeOverride && detectedMode) || state.matchType;
  const allyRoles = {};
  if (lineup && matchType === 'ranked') {
    for (const slot of vision.slots || []) {
      const pos = lineup.roles[slot.index];
      if (slot.team === state.side && slot.confirmed && state.allies.includes(slot.heroId) &&
          slot.index !== session.mySlot && pos && pos !== role) allyRoles[slot.heroId] = pos;
    }
  }
  const clock = active && (session.pickClock || (gsi.clock && now - gsi.clock.at < 2000 ? gsi.clock : hud?.clock));
  const age = now - clock?.at;
  const seconds = age >= 0 && age < 2600 ? Math.max(0, clock.seconds - Math.floor(age / 1000)) : null;
  // The display only shows fresh readings. The estimate can shorten a budget
  // during an overlay, but cannot extend it.
  const budgetSeconds = age >= 0 ? Math.max(0, Math.floor(clock.seconds - age / 1000)) : null;
  return { role, matchType, allyRoles, detectedRole, detectedMode, seconds, budgetSeconds,
    autoRole: !!detectedRole && !session.roleOverride, autoMode: !!detectedMode && !session.modeOverride };
}

function pickBudget(seconds, expectedMs) {
  if (expectedMs === null) return { tooLate: false, timeoutMs: undefined };
  const remaining = seconds * 1000 - CLICK_RESERVE_MS;
  return { tooLate: seconds !== null && remaining <= expectedMs,
    timeoutMs: seconds === null ? 22000 : Math.min(25000, Math.max(1000, remaining)) };
}

function estimateMs(entries, model, effort, provider = 'chatgpt') {
  const times = entries.filter(row => row.kind === 'pick' && (row.provider || 'chatgpt') === provider && row.model === model && row.effort === effort &&
    row.status === 'answered' && row.elapsedMs > 0).slice(0, 8).map(row => row.elapsedMs).sort((a,b) => a - b);
  if (!times.length) return 8500;
  const mid = Math.floor(times.length / 2);
  const median = times.length % 2 ? times[mid] : (times[mid - 1] + times[mid]) / 2;
  return Math.min(20000, Math.max(2500, Math.round(median)));
}

// One running request plus one replaceable pending snapshot. Keep a pending
// signature while sign-in is being checked, or while this round is too short.
function createAdviceQueue({ dispatch, now = Date.now, schedule = setTimeout, clear = clearTimeout }) {
  let seen = null, pending = null, timer = null, stoppedLineup = null;
  function stopTimer() { if (timer !== null) clear(timer); timer = null; }
  function cancel(signature = seen, stopUntilChange = null) {
    stopTimer();
    pending = null;
    seen = signature;
    stoppedLineup = stopUntilChange;
  }
  function update({ signature, lineup = signature, enabled, ready, busy, tooLate, current, retry = false }) {
    if (stoppedLineup === lineup) return cancel(signature, lineup);
    stoppedLineup = null;
    if (!enabled || seen === null) return cancel(signature);
    if (seen !== signature || retry) {
      cancel(signature);
      if (!current) pending = { signature, at: now() + AUTO_DELAY_MS };
    }
    if (!pending) return;
    if (!ready || busy || tooLate) return stopTimer();
    if (timer !== null) return;
    timer = schedule(() => {
      timer = null;
      if (pending?.signature !== signature) return;
      dispatch(signature);
    }, Math.max(0, pending.at - now()));
    timer?.unref?.();
  }
  return { update, cancel, waiting: () => !!pending };
}

module.exports = { liveContext, observeClock, estimateMs, pickBudget, createAdviceQueue, AUTO_DELAY_MS, CLICK_RESERVE_MS };
