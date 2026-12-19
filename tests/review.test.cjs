'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildPrompt } = require('../core/engine.cjs');
const { buildReview, reviewPrompt, codexLink, reviewFileName, captureDiagnostics } = require('../electron/review-export.cjs');
const { pairKey } = require('../core/opponents.cjs');
const heroes = require('../data/heroes.json');

const nameOf = id => heroes.find(hero => hero.id === id).localized_name;
const meta = { patch: '7.42a', matches: 10000,
  heroes: heroes.map(hero => ({ heroId: hero.id, games: 2000, wins: 1000 + (hero.id % 7) * 10 })),
  matchups: { [pairKey(7, 12)]: { games: 400, wins: 260 } }, synergy: { [pairKey(5, 7)]: { games: 400, wins: 240 } } };
const entry = { key: 'match:1', at: '2026-12-11T09:07:00.000Z', myHero: 7, patch: '7.42a', role: '3', side: 'radiant',
  allies: [5], enemies: [12, 8], banned: [2], rank: 2, candidates: 9, top: [[108, 3.1], [7, 2.4]], matchId: '8123456789', result: 'win',
  chat: { pick: 108, backups: [7] } };

test('the evidence the full prompt carries is available as data for the review file', () => {
  const state = { heroPool: [7, 29, 96], role: '3', side: 'radiant', allies: [5], enemies: [12], banned: [2],
    stats: { meta, history: { accountId: '123456789' } } };
  const before = buildPrompt(state, heroes, { asData: true });
  assert.ok(Array.isArray(before.candidateEvidence) && before.candidateEvidence.some(row => row.hero === 'Earthshaker'));
  const after = buildPrompt({ ...state, allies: [5, 7], myHero: 7 }, heroes, { asData: true });
  assert.equal(after.myHero.name, 'Earthshaker');
  assert.ok(after.myEvidence);
  assert.doesNotMatch(JSON.stringify([before, after]), /123456789/, 'no account ID');
  assert.equal(typeof buildPrompt(state, heroes), 'string');
});

test('the review file names the lineup, the suggestions and the result', () => {
  const review = buildReview({ entry, nameOf, before: { candidateEvidence: [] }, after: { myEvidence: {} }, version: '1.6.0',
    stats: { matches: 61234, patch: '7.42a' }, chat: { answer: 'Underlord holds the lane.\nPICK: Underlord | BACKUPS: Earthshaker' }, exportedAt: 'now' });
  assert.deepEqual(review.draft, { at: entry.at, patch: '7.42a', side: 'radiant', position: '3 · Offlane', myHero: 'Earthshaker',
    allies: ['Crystal Maiden'], enemies: ['Phantom Lancer', 'Juggernaut'], bans: ['Axe'], result: 'won',
    matchId: '8123456789', match: 'https://www.opendota.com/matches/8123456789' });
  assert.deepEqual(review.draftDesk.shortlistWhenYouPicked, [{ hero: 'Underlord', sum: 3.1 }, { hero: 'Earthshaker', sum: 2.4 }]);
  assert.match(review.draftDesk.note, /Earthshaker was #2 of 9/);
  assert.deepEqual(review.aiAssistant, { pick: 'Underlord', backups: ['Earthshaker'], youTookIt: false, answer: 'Underlord holds the lane.\nPICK: Underlord | BACKUPS: Earthshaker' });
  assert.match(review.evidenceNote, /61234 matches, patch 7\.42a/);
  assert.match(review.evidenceNote, /Archived opponent windows are retrospective/);
  assert.equal(review.screenRecognition, undefined);
  const plain = buildReview({ entry: { ...entry, chat: null, result: null, matchId: null, rank: null }, nameOf });
  assert.equal(plain.aiAssistant, null);
  assert.equal(plain.draft.result, 'not known yet');
  assert.equal(plain.draft.match, undefined);
  assert.match(plain.draftDesk.note, /not on the shortlist/);
});

test('screen recognition diagnostics name each slot and round the scores', () => {
  const capture = captureDiagnostics({ enabled: true, status: 'tracking', message: 'Recognized 2 allied picks.', calibrated: true,
    slots: [{ index: 0, team: 'radiant', heroId: 5, score: 0.91234, margin: 0.2345, status: 'confirmed', stable: true, reason: '' },
      { index: 5, team: 'dire', heroId: null, score: 0, margin: 0, status: 'empty', stable: false, reason: 'No portrait.' }] }, nameOf);
  assert.deepEqual(capture.slots, [
    { slot: 0, team: 'radiant', hero: 'Crystal Maiden', status: 'confirmed', score: 0.91, margin: 0.23, stable: true },
    { slot: 5, team: 'dire', hero: null, status: 'empty', score: 0, margin: 0, stable: false, reason: 'No portrait.' }]);
  assert.equal(captureDiagnostics(null, nameOf), null);
});

test('the Codex link opens a new chat in the reviews folder with the question typed in', () => {
  const file = reviewFileName({ ...entry, myHero: 53 }, nameOf);
  assert.match(file, /^draft-2026-12-11-\d{4}-nature-s-prophet\.json$/);
  const prompt = reviewPrompt(file);
  assert.ok(prompt.startsWith(`Review my Dota 2 draft in ${file}`));
  assert.match(prompt, /Only read the file; change nothing\./);
  const link = codexLink(prompt, 'C:\\Users\\me\\Documents\\Draft Desk\\reviews');
  const url = new URL(link);
  assert.equal(url.protocol, 'codex:');
  assert.equal(url.searchParams.get('prompt'), prompt);
  assert.equal(url.searchParams.get('path'), 'C:\\Users\\me\\Documents\\Draft Desk\\reviews');
  assert.ok(link.startsWith('codex://new?prompt='));
});
