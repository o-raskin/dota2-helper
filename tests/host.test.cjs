'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { cleanState, stateFromLayout } = require('../electron/state.cjs');
const { parseGsiDraft, parseGsiPlayer, startGsiServer } = require('../electron/gsi.cjs');

const HEROES = [1, 2, 5, 11, 14, 26, 30, 39, 48, 93].map(id => ({ id }));
const KNOWN_IDS = new Set(HEROES.map(hero => hero.id));
const TOKEN = 'host_test_abcdefghijklmnop0123456789';
const LAYOUT = {
  id: 'test-pool', name: 'My pool',
  heroIds: [48, 11, 39, 2, 14, 26, 5, 30, 93],
  groups: [
    { name: 'SAFE LINE', heroIds: [48] },
    { name: 'MID LINE', heroIds: [11, 39] },
    { name: 'HARD LINE', heroIds: [2, 14] },
    { name: 'SUPPORT', heroIds: [26] },
    { name: 'HARD SUPPORT', heroIds: [5, 30] },
    { name: 'ARCANA', heroIds: [14, 5] },
    { name: 'BANS', heroIds: [93] },
  ],
};

test('cleanState deduplicates known IDs and keeps draft buckets mutually exclusive', () => {
  const state = cleanState({
    heroPool: [1, 1, 5, '11', null, 9999, -1, NaN, 1.1, {}, [2]],
    allies: [1, 1, 5], enemies: [1, 11, 11, 39], banned: [5, 11, 93, 93],
    comfort: { 1: 3, 5: '2', 11: 3, 9999: 3 },
    rolePools: { 1: [1, 1, '5', 9999, null], 2: 'invalid', 5: [5, 30] },
  }, HEROES);
  assert.deepEqual(state.heroPool, [1, 5]);
  assert.deepEqual(state.allies, [1, 5]);
  assert.deepEqual(state.enemies, [11, 39]);
  assert.deepEqual(state.banned, [93]);
  assert.deepEqual(state.comfort, { 1: 3, 5: 2 });
  assert.deepEqual(state.rolePools, { 1: [1], 5: [5, 30] });
});

test('cleanState bounds fields and defaults unsupported preferences', () => {
  const state = cleanState({ role: 'admin', patch: 'x'.repeat(60), rank: 'y'.repeat(80), notes: 'z'.repeat(5000), includeScreenshot: 'true', matchType: 'arena', autoAsk: 'no', codexModel: 'bad model; rm', codexEffort: 'max', layoutId: 5 }, HEROES);
  assert.equal(state.role, 'any');
  assert.equal(state.patch.length, 40);
  assert.equal(state.rank.length, 60);
  assert.equal(state.notes.length, 4000);
  assert.equal(state.includeScreenshot, false);
  assert.equal(state.matchType, 'ranked');
  assert.equal(state.autoAsk, true);
  assert.equal(state.codexModel, '');
  assert.equal(state.codexEffort, 'medium');
  assert.equal(state.chatMode, undefined);
  assert.equal(state.layoutId, null);
});

test('cleanState tolerates null and malformed collections from stored JSON', () => {
  assert.deepEqual(cleanState(null, HEROES).heroPool, []);
  const state = cleanState({ heroPool: {}, allies: null, enemies: '11', banned: true }, HEROES);
  assert.deepEqual(state.heroPool, []);
  assert.deepEqual(state.allies, []);
  assert.deepEqual(state.enemies, []);
  assert.deepEqual(state.banned, []);
});

test('stateFromLayout excludes BANS by default and imports familiar role groups', () => {
  const state = stateFromLayout({ notes: 'keep this', enemies: [1] }, LAYOUT);
  assert.deepEqual(state.heroPool, [48, 11, 39, 2, 14, 26, 5, 30]);
  assert.deepEqual(state.rolePools, { 1: [48], 2: [11, 39], 3: [2, 14], 4: [26], 5: [5, 30] });
  assert.equal(state.layoutId, 'test-pool');
  assert.equal(state.notes, 'keep this');
  assert.deepEqual(state.enemies, [1]);
});

test('stateFromLayout respects explicit selected groups and an empty selection', () => {
  const selected = stateFromLayout({}, LAYOUT, ['MID LINE', 'HARD SUPPORT']);
  assert.deepEqual(selected.heroPool, [11, 39, 5, 30]);
  assert.deepEqual(selected.rolePools, { 2: [11, 39], 5: [5, 30] });
  const empty = stateFromLayout({}, LAYOUT, []);
  assert.deepEqual(empty.heroPool, []);
  assert.deepEqual(empty.rolePools, {});
});

test('layout import passes through ID validation after combining overlapping groups', () => {
  const layout = { id: 'imported', groups: [{ name: 'SUPPORT', heroIds: [5, 5, 26, '30', 9999, null] }] };
  const state = cleanState(stateFromLayout({}, layout), HEROES);
  assert.deepEqual(state.heroPool, [5, 26]);
  assert.deepEqual(state.rolePools, { 4: [5, 26] });
  const exported = cleanState(stateFromLayout({}, { id: 'flat', heroIds: [1, 1, 2] }), HEROES);
  assert.deepEqual(exported.heroPool, [1, 2]);
});

// This field shape matches the Dota GSI adapters in antonpup/Dota2GSI and
// noumanshoaib/dota-gsi. These tests do not claim all game modes expose a draft.
function draftPayload(team = 'radiant') {
  return {
    player: { team_name: team },
    draft: {
      activeteam: 2, pick: true,
      team2: { home_team: true, pick0_id: 5, pick0_class: 'crystal_maiden', pick1_id: 26, ban0_id: 93 },
      team3: { home_team: false, pick0_id: 11, pick1_id: 39, ban0_id: 48 },
    },
  };
}

test('parseGsiDraft maps Radiant and Dire perspective and combines bans', () => {
  assert.deepEqual(parseGsiDraft(draftPayload(), KNOWN_IDS), { allies: [5, 26], enemies: [11, 39], banned: [93, 48] });
  assert.deepEqual(parseGsiDraft(draftPayload('dire'), KNOWN_IDS), { allies: [11, 39], enemies: [5, 26], banned: [93, 48] });
  const numeric = draftPayload(); numeric.player = { team: 3 };
  assert.deepEqual(parseGsiDraft(numeric, KNOWN_IDS).allies, [11, 39]);
});

test('parseGsiDraft filters unknown IDs, deduplicates, and ignores unrelated fields', () => {
  const payload = draftPayload();
  payload.draft.team2.pick2_id = 5;
  payload.draft.team2.pick3_id = 9999;
  payload.draft.team2.pick4_id = -1;
  payload.draft.team2.pick5 = 14;
  payload.draft.team2.heroid = 14;
  payload.draft.team2.ban1_id = 93;
  payload.draft.team4 = { pick0_id: 14 };
  assert.deepEqual(parseGsiDraft(payload, KNOWN_IDS), { allies: [5, 26], enemies: [11, 39], banned: [93, 48] });
});

test('parseGsiDraft leaves manual picks intact when payload has no usable draft or perspective', () => {
  for (const payload of [null, {}, { draft: {} }, { player: { team_name: 'radiant' }, draft: {} }, { player: { team_name: 'spectator' }, draft: draftPayload().draft }]) {
    assert.equal(parseGsiDraft(payload, KNOWN_IDS), null);
  }
});

function post(port, body, headers = {}, route = '/gsi', method = 'POST') {
  return new Promise((resolve, reject) => {
    const request = http.request({ hostname: '127.0.0.1', port, path: route, method, agent: false, headers: { 'Content-Type': 'application/json', ...headers } }, response => {
      let text = '';
      response.on('data', data => { text += data; });
      response.on('end', () => resolve({ status: response.statusCode, text }));
      response.on('error', reject);
    });
    request.setTimeout(2500, () => request.destroy(new Error('Test request timed out.')));
    request.on('error', reject);
    request.end(body);
  });
}

async function withServer(callback) {
  const payloads = [], errors = [];
  const server = startGsiServer({ port: 0, token: TOKEN, onPayload: payload => payloads.push(payload), onError: error => errors.push(error) });
  try {
    await once(server, 'listening');
    await callback({ server, port: server.address().port, payloads, errors });
  } finally {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
  }
}

test('GSI HTTP listener binds only to localhost and accepts an authenticated payload', async () => {
  await withServer(async ({ server, port, payloads, errors }) => {
    assert.equal(server.address().address, '127.0.0.1');
    const payload = { ...draftPayload(), auth: { token: TOKEN } };
    const response = await post(port, JSON.stringify(payload));
    assert.equal(response.status, 200);
    assert.deepEqual(payloads, [payload]);
    assert.deepEqual(errors, []);
  });
});

test('GSI HTTP listener rejects missing/wrong auth, browser origins, bad JSON and routes', async () => {
  await withServer(async ({ port, payloads }) => {
    assert.equal((await post(port, '{}')).status, 403);
    assert.equal((await post(port, JSON.stringify({ auth: { token: TOKEN + 'wrong' } }))).status, 403);
    assert.equal((await post(port, JSON.stringify({ auth: { token: TOKEN } }), { Origin: 'https://example.com' })).status, 403);
    assert.equal((await post(port, '{')).status, 400);
    assert.equal((await post(port, '{}', {}, '/')).status, 404);
    assert.equal((await post(port, '{}', {}, '/gsi', 'GET')).status, 404);
    assert.deepEqual(payloads, []);
  });
});

test('GSI HTTP listener bounds body size and remains usable after an oversized request', async () => {
  await withServer(async ({ port, payloads }) => {
    const oversized = JSON.stringify({ auth: { token: TOKEN }, padding: 'x'.repeat(256 * 1024) });
    try { assert.equal((await post(port, oversized)).status, 413); }
    catch (error) { if (!['ECONNRESET', 'EPIPE'].includes(error.code)) throw error; }
    assert.deepEqual(payloads, []);
    assert.equal((await post(port, JSON.stringify({ auth: { token: TOKEN } }))).status, 200);
    assert.equal(payloads.length, 1);
  });
});

test('the game feed names your own hero and team slot when it has them', () => {
  const known = new Set([5, 26, 29]);
  assert.deepEqual(parseGsiPlayer({ hero: { id: 29 }, player: { team_name: 'dire', team_slot: 2 } }, known), { heroId: 29, slot: 2 });
  assert.deepEqual(parseGsiPlayer({ hero: { id: -1 }, player: { team_name: 'radiant' } }, known), { heroId: null, slot: null });
  assert.deepEqual(parseGsiPlayer({ hero: { id: 0 }, player: { team_name: 'dire', player_slot: 131 } }, known), { heroId: null, slot: 3 });
  assert.deepEqual(parseGsiPlayer({ player: { team_name: 'radiant', player_slot: 7 } }, known), { heroId: null, slot: null });
  assert.deepEqual(parseGsiPlayer({ player: { team_name: 'dire', player_slot: 7 } }, known), { heroId: null, slot: 2 });
  assert.deepEqual(parseGsiPlayer({ hero: { id: 999 } }, known), { heroId: null, slot: null });
});

test('cleanState keeps the match type, auto-ask and Codex settings you chose', () => {
  const state = cleanState({ matchType: 'bots', autoAsk: false, codexModel: 'gpt-5.5', codexEffort: 'low' }, HEROES);
  assert.equal(state.matchType, 'bots');
  assert.equal(state.autoAsk, false);
  assert.equal(state.codexModel, 'gpt-5.5');
  assert.equal(state.codexEffort, 'low');
  for (const type of ['ranked', 'unranked', 'turbo', 'bots']) assert.equal(cleanState({ matchType: type }, HEROES).matchType, type);
});

test('cleanState keeps the assistant and the Claude settings you chose, and defaults the rest', () => {
  const fresh = cleanState({}, HEROES);
  assert.deepEqual([fresh.aiProvider, fresh.claudeModel, fresh.claudeEffort, fresh.claudePlanEffort, fresh.claudeReviewEffort], ['chatgpt', '', 'medium', 'medium', 'high']);
  const chosen = cleanState({ aiProvider: 'claude', claudeModel: 'sonnet[1m]', claudeEffort: 'xhigh', claudePlanEffort: 'max', claudeReviewEffort: 'low' }, HEROES);
  assert.deepEqual([chosen.aiProvider, chosen.claudeModel, chosen.claudeEffort, chosen.claudePlanEffort, chosen.claudeReviewEffort], ['claude', 'sonnet[1m]', 'xhigh', 'max', 'low']);
  const odd = cleanState({ aiProvider: 'gemini', claudeModel: 'opus; rm -rf', claudeEffort: 'ultra', claudePlanEffort: 3, claudeReviewEffort: null }, HEROES);
  assert.deepEqual([odd.aiProvider, odd.claudeModel, odd.claudeEffort, odd.claudePlanEffort, odd.claudeReviewEffort], ['chatgpt', '', 'medium', 'medium', 'high']);
  assert.equal(cleanState({ codexEffort: 'xhigh' }, HEROES).codexEffort, 'medium', 'ChatGPT keeps its own three levels');
});
