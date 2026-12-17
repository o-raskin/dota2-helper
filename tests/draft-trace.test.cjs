'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createDraftTrace } = require('../electron/draft-trace.cjs');

const SELECT = 'DOTA_GAMERULES_STATE_HERO_SELECTION';
function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'draft-trace-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const read = trace => fs.readFileSync(path.join(trace.dir, 'trace.jsonl'), 'utf8');
const lines = trace => read(trace).trim().split('\n').map(line => JSON.parse(line));

test('the draft trace stays off unless asked for', t => {
  const dir = tempDir(t);
  const trace = createDraftTrace({ dir });
  assert.equal(trace.enabled, false);
  trace.gsi({ map: { game_state: SELECT } });
  trace.board({ allies: [1] });
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('feed updates keep the draft and leave out who is playing', t => {
  const trace = createDraftTrace({ dir: tempDir(t), enabled: true, now: () => Date.parse('2026-12-11T12:00:00Z') });
  const payload = (seconds, extra = {}) => ({ auth: { token: 'secret-token' },
    map: { game_state: SELECT, matchid: '123', clock_time: seconds },
    player: { name: 'Someone', steamid: '76561190000000000', accountid: '987654', team_name: 'radiant', team_slot: 2 },
    hero: { id: 0 }, draft: { activeteam: 2, activeteam_time_remaining: 30 - seconds, team2: { pick0_id: 0 } }, ...extra });
  trace.gsi(payload(1));
  trace.gsi(payload(2)); // only the clock moved
  trace.gsi(payload(3, { hero: { id: 14, name: 'npc_dota_hero_pudge' } }));
  trace.gsi({ map: { game_state: 'DOTA_GAMERULES_STATE_PRE_GAME' } });
  trace.gsi({ map: { game_state: 'DOTA_GAMERULES_STATE_PRE_GAME', clock_time: -80 } }); // same phase outside the draft
  const entries = lines(trace);
  assert.deepEqual(entries.map(entry => [entry.phase, entry.heroId]), [[SELECT, 0], [SELECT, 14], ['DOTA_GAMERULES_STATE_PRE_GAME', null]]);
  assert.equal(entries[0].team, 'radiant');
  assert.equal(entries[0].teamSlot, 2);
  assert.deepEqual(entries[0].draft.team2, { pick0_id: 0 });
  assert.deepEqual(entries[0].sections, ['map', 'player', 'hero', 'draft']);
  assert.deepEqual(entries[0].playerFields, ['team_name', 'team_slot']);
  for (const secret of ['secret-token', 'Someone', '76561190000000000', '987654']) assert.ok(!read(trace).includes(secret), secret);
});

test('recognition changes are kept, with a frame every few seconds during the draft', t => {
  let clock = 0;
  const encoded = [];
  const trace = createDraftTrace({ dir: tempDir(t), enabled: true, now: () => clock, frameGapMs: 2000, maxFrames: 2,
    encodeFrame: dataUrl => { encoded.push(dataUrl); return Buffer.from('jpeg'); } });
  const frame = { width: 1728, height: 1080, data: Buffer.alloc(1728 * 108 * 4, 255), draftVisible: true,
    draftLayout: { detected: true, calibration: { slots: Array.from({ length: 10 }, (_, i) => ({ x: i / 10, width: .065, y: .005, height: .06 })) }, reason: 'Ten ordered player-colour bars locate the Dota draft strip.' }, lockedSlots: [] };
  const info = (status, score, heroId = null, gamePhase = SELECT) => ({ status, gamePhase, side: 'radiant', sessionId: 1, allies: [], enemies: [],
    slots: [{ index: 0, team: 'radiant', heroId, status: heroId ? 'candidate' : 'empty', score, margin: 0.1, stable: false, stableFrames: clock, confirmed: false }] });
  trace.vision({ ...info('scanning', 0.5), running: true }, frame); // a read in progress
  trace.vision(info('waiting', 0.5), frame);
  clock += 1000; trace.vision(info('waiting', 0.6), frame); // only the score moved
  clock += 1000; trace.vision(info('waiting', 0.7, 14), frame);
  clock += 500; trace.vision(info('tracking', 0.7, 14), frame); // too soon for another frame
  clock += 5000; trace.vision(info('waiting', 0.7, 15), frame); // frame limit reached
  assert.deepEqual(lines(trace).map(entry => entry.kind), ['vision', 'frame', 'vision', 'frame', 'vision', 'vision']);
  assert.equal(encoded.length, 2);
  assert.equal(encoded[0].height, 75);
  assert.equal(encoded[0].data[0], 255);
  assert.equal(encoded[0].data[4 * 150], 0);
  assert.equal(encoded[0].data.at(-1), 0);
  assert.equal(fs.readdirSync(trace.dir).filter(name => name.endsWith('.jpg')).length, 2);
  const first = lines(trace)[0];
  assert.equal(first.capture.detected, true);
  assert.deepEqual(first.slots[0], { i: 0, team: 'radiant', hero: null, status: 'empty', score: 0.5, margin: 0.1, stable: false,
    stableFrames: 0, confirmed: false, source: null, variant: null, reason: null });

  const later = createDraftTrace({ dir: tempDir(t), enabled: true, now: () => clock, frameGapMs: 0, encodeFrame: () => Buffer.from('jpeg') });
  later.vision(info('paused', 0, null, 'DOTA_GAMERULES_STATE_GAME_IN_PROGRESS'), frame);
  assert.deepEqual(lines(later).map(entry => entry.kind), ['vision'], 'no frames in the game itself');
  const menu = { status: 'paused', message: 'Waiting for the ten Dota draft player strips.', gamePhase: null, side: 'radiant', allies: [], enemies: [], slots: [] };
  const menuFrame = { ...frame, draftLayout: { detected: false } };
  later.vision({ ...menu, sessionId: 2 }, menuFrame);
  later.vision({ ...menu, sessionId: 3 }, menuFrame); // recognition starting over in the menu
  assert.deepEqual(lines(later).map(entry => entry.kind), ['vision', 'vision'], 'menus: one line and no frame');
  later.vision({ ...menu, status: 'waiting', sessionId: 4 }, frame); // no feed, but the draft strip is found
  assert.deepEqual(lines(later).map(entry => entry.kind), ['vision', 'vision', 'vision', 'frame']);
});

test('the board is logged on change and only the newest runs are kept', t => {
  const dir = tempDir(t);
  for (const name of ['20261201-100000', '20261202-100000', '20261203-100000', 'notes']) fs.mkdirSync(path.join(dir, name));
  const trace = createDraftTrace({ dir, enabled: true, keepRuns: 2, now: () => new Date(2026, 11, 11, 12, 0, 0).getTime() });
  assert.deepEqual(fs.readdirSync(dir).sort(), ['20261203-100000', '20261211-120000', 'notes']);
  trace.board({ allies: [1], enemies: [] });
  trace.board({ allies: [1], enemies: [] });
  trace.board({ allies: [1, 2], enemies: [] });
  assert.deepEqual(lines(trace).map(entry => entry.allies), [[1], [1, 2]]);
});

test('scan times are kept even for an unchanged lineup and no frame is saved without geometry', t => {
  const trace = createDraftTrace({ dir: tempDir(t), enabled:true, encodeFrame: () => Buffer.from('unexpected') });
  for (const n of [1,1,2]) trace.vision({ status:'tracking', gamePhase:SELECT, lastScannedAt:String(n),
    timings:{ totalMs: 11, reset: ['dire:2'] } }, { data:Buffer.alloc(8), draftLayout:{ detected:false } });
  assert.deepEqual(lines(trace).map(row => row.kind), ['scan', 'vision', 'scan']);
});
