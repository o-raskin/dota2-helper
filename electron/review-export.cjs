'use strict';

// "Review in Codex": one draft as a local JSON file, and a new Codex chat that asks about it.

const POSITIONS = { any: 'any position', 1: '1 · Carry', 2: '2 · Mid', 3: '3 · Offlane', 4: '4 · Soft support', 5: '5 · Hard support' };
const RESULTS = { win: 'won', loss: 'lost', unknown: 'not found on OpenDota' };

const round2 = value => Number.isFinite(value) ? Math.round(value * 100) / 100 : null;
function slug(text) {
  return String(text || '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'hero';
}

/** draft-2026-12-11-1207-tidehunter.json: sorts by date, local time. */
function reviewFileName(entry, nameOf) {
  const at = new Date(entry.at);
  const pad = value => String(value).padStart(2, '0');
  return `draft-${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}-${pad(at.getHours())}${pad(at.getMinutes())}-${slug(nameOf(entry.myHero))}.json`;
}

/** What screen recognition saw, slot by slot, for checking misreads. */
function captureDiagnostics(vision, nameOf) {
  if (!vision || typeof vision !== 'object') return null;
  return {
    enabled: vision.enabled === true, status: String(vision.status || 'unknown'), message: String(vision.message || '').slice(0, 240),
    calibrated: vision.calibrated === true, lastScannedAt: vision.lastScannedAt || null,
    slots: (Array.isArray(vision.slots) ? vision.slots : []).slice(0, 10).map(slot => ({
      slot: slot.index, team: slot.team, hero: slot.heroId ? nameOf(slot.heroId) : null, status: slot.status,
      score: round2(slot.score), margin: round2(slot.margin), stable: slot.stable === true, ...(slot.reason ? { reason: String(slot.reason).slice(0, 240) } : {}),
    })),
  };
}

/**
 * The review file: the lineup and result, what Draft Desk and the AI assistant
 * (ChatGPT or Claude) suggested, and the measured evidence before and after your pick.
 */
function buildReview({ entry, nameOf, before = null, after = null, chat = null, capture = null, version = '', stats = {}, current = false, exportedAt = new Date().toISOString() }) {
  const names = ids => (Array.isArray(ids) ? ids : []).map(nameOf);
  const me = nameOf(entry.myHero);
  const asked = entry.chat || chat;
  const sample = stats.matches ? ` (${stats.matches} matches${stats.patch ? `, patch ${stats.patch}` : ''})` : '';
  return {
    about: 'One Dota 2 draft exported by Draft Desk for review. The numbers are measured: win rates from public ranked matches on the patch, pulled toward the expected value when samples are small, by fixed rules. Nothing here is a model’s guess.',
    app: { name: 'Draft Desk', version },
    exportedAt,
    draft: {
      at: entry.at, patch: entry.patch || stats.patch || 'unknown', side: entry.side, position: POSITIONS[entry.role] || POSITIONS.any,
      myHero: me, allies: names(entry.allies.filter(id => id !== entry.myHero)), enemies: names(entry.enemies), bans: names(entry.banned),
      result: RESULTS[entry.result] || 'not known yet',
      ...(entry.matchId ? { matchId: entry.matchId, match: `https://www.opendota.com/matches/${entry.matchId}` } : {}),
    },
    draftDesk: {
      shortlistWhenYouPicked: (entry.top || []).map(([id, sum]) => ({ hero: nameOf(id), sum })),
      yourPickRank: entry.rank, candidates: entry.candidates,
      note: entry.rank ? `${me} was #${entry.rank} of ${entry.candidates} on the shortlist when you picked.` : `${me} was not on the shortlist (outside your pool or position, or picked before the shortlist had it).`,
    },
    aiAssistant: asked ? {
      ...(chat?.assistant ? { assistant: chat.assistant } : {}),
      pick: entry.chat ? nameOf(entry.chat.pick) : chat.pick || null,
      backups: entry.chat ? names(entry.chat.backups) : chat.backups || [],
      youTookIt: entry.chat ? entry.chat.pick === entry.myHero : null,
      ...(chat?.answer ? { answer: chat.answer } : {}),
      ...(chat?.planAnswer ? { gamePlanAnswer: chat.planAnswer } : {}),
    } : null,
    evidenceBeforeYourPick: before,
    evidenceAfterYourPick: after,
    evidenceNote: `Recomputed at export from the patch sample Draft Desk has now${sample}. Enemy picks include any made after yours.${current ? '' : ' Archived opponent windows are retrospective. Do not assume they were visible at pick time.'}`,
    ...(capture ? { screenRecognition: capture } : {}),
  };
}

/** The question that opens the Codex chat. It names the file; Codex reads it from the folder. */
function reviewPrompt(fileName) {
  return `Review my Dota 2 draft in ${fileName}, exported by Draft Desk. Only read the file; change nothing. `
    + 'Was my pick right for this lineup? Compare it with Draft Desk’s shortlist and the AI assistant’s pick using the measured numbers in the file, '
    + 'say what you would have picked and why, and give me one thing to do differently next draft. '
    + 'If the screen recognition section shows misread or missing heroes, say so. Keep it short.';
}

/** Codex’s desktop link: a new chat in that folder with the question typed in, not sent. */
function codexLink(prompt, dir) {
  return `codex://new?prompt=${encodeURIComponent(prompt)}&path=${encodeURIComponent(dir)}`;
}

module.exports = { buildReview, reviewPrompt, codexLink, reviewFileName, captureDiagnostics };
