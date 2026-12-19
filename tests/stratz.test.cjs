'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createStratz, bracketFor, cleanToken, summarizeItems, summarizeStart, parseItemNames, quartiles, BRACKETS } = require('../electron/stratz.cjs');
const heroes = require('../data/heroes.json');

const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.signature-part_1';
const patch = { name: '7.42b', since: 1800000000 };
const items = Array.from({ length: 60 }, (_, i) => ({ id: 100 + i, shortName: `item_test_${i}`, displayName: `Test ${i}` }))
  .concat([{ id: 1, shortName: 'item_blink', displayName: 'Blink Dagger' }, { id: 2, shortName: 'item_magic_wand', displayName: 'Magic Wand' },
    { id: 3, shortName: 'item_recipe_magic_wand', displayName: 'Recipe' }, { id: 4, shortName: 'item_glimmer_cape', displayName: 'Glimmer Cape' }]);
const stats = heroes.flatMap(hero => [1, 2].map(n => ({ heroId: hero.id, position: `POSITION_${n}`, matchCount: 1000 * n, winCount: 520 * n })));

function server(answer) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, headers: options.headers, query: JSON.parse(options.body).query });
    const result = await answer(JSON.parse(options.body).query, calls.length);
    return result instanceof Response ? result : Response.json(result);
  };
  return { calls, fetchImpl };
}

test('ranks map to the four STRATZ brackets, two medals each', () => {
  assert.deepEqual([11, 25, 31, 45, 51, 64, 71, 80].map(bracketFor),
    ['HERALD_GUARDIAN', 'HERALD_GUARDIAN', 'CRUSADER_ARCHON', 'CRUSADER_ARCHON', 'LEGEND_ANCIENT', 'LEGEND_ANCIENT', 'DIVINE_IMMORTAL', 'DIVINE_IMMORTAL']);
  assert.deepEqual([null, undefined, 0, 5, 95, 'x'].map(bracketFor), [null, null, null, null, null, null]);
  assert.equal(BRACKETS.LEGEND_ANCIENT.label, 'Legend–Ancient');
});

test('a pasted token keeps its characters and drops only "Bearer " and spaces', () => {
  assert.equal(cleanToken(`  Bearer ${TOKEN}\n`), TOKEN);
  assert.equal(cleanToken(TOKEN), TOKEN);
  for (const bad of ['', 'short', `${TOKEN} extra`, `${TOKEN}<script>`, null]) assert.equal(cleanToken(bad), null);
});

test('positions for one bracket use the token, the STRATZ User-Agent and the bracket filter', async () => {
  const { calls, fetchImpl } = server(() => ({ data: { heroStats: { stats: [...stats,
    { heroId: 99999, position: 'POSITION_1', matchCount: 10, winCount: 5 },
    { heroId: 1, position: 'POSITION_9', matchCount: 10, winCount: 5 },
    { heroId: 1, position: 'POSITION_3', matchCount: 10, winCount: 11 }] } } }));
  const stratz = createStratz({ endpoint: 'http://stratz.test/graphql', fetchImpl, now: () => 5 });
  stratz.setToken(TOKEN);
  const feed = await stratz.positions('LEGEND_ANCIENT', heroes, patch);
  assert.equal(calls[0].url, 'http://stratz.test/graphql');
  assert.equal(calls[0].headers.Authorization, `Bearer ${TOKEN}`);
  assert.equal(calls[0].headers['User-Agent'], 'STRATZ_API');
  assert.match(calls[0].query, /stats\(bracketBasicIds: \[LEGEND_ANCIENT\], groupByPosition: true\)/);
  assert.equal(feed.bracket, 'LEGEND_ANCIENT');
  assert.equal(feed.patch, '7.42b');
  assert.equal(feed.at, 5);
  assert.equal(feed.count, heroes.length);
  assert.deepEqual(feed.rows[1], { 1: { games: 1000, rate: 52 }, 2: { games: 2000, rate: 52 } });
  await assert.rejects(stratz.positions('ANCIENT', heroes, patch), /Unknown rank bracket/);
});

test('STRATZ failures name what went wrong', async () => {
  const cases = [
    [new Response('{"message":"A bearer token is required"}', { status: 403 }), 'token'],
    [new Response('', { status: 401 }), 'token'],
    [new Response('', { status: 429 }), 'limit'],
    [new Response('', { status: 502 }), 'network'],
    [{ errors: [{ message: 'The current user is not authorized to access this resource.', extensions: { code: 'AUTH_NOT_AUTHENTICATED' } }] }, 'token'],
    [{ errors: [{ message: 'The argument `bracketBasicIds` does not exist.' }] }, 'api'],
    [{ data: { heroStats: { stats: stats.slice(0, 20) } } }, 'empty'],
    ['not json', 'network'],
  ];
  for (const [answer, kind] of cases) {
    const stratz = createStratz({ fetchImpl: server(() => typeof answer === 'string' ? new Response(answer) : answer).fetchImpl });
    stratz.setToken(TOKEN);
    await assert.rejects(stratz.positions('CRUSADER_ARCHON', heroes, patch), error => error.kind === kind, kind);
  }
  const offline = createStratz({ fetchImpl: async () => { throw new TypeError('fetch failed'); } });
  offline.setToken(TOKEN);
  await assert.rejects(offline.positions('CRUSADER_ARCHON', heroes, patch), { kind: 'network', message: 'STRATZ could not be reached.' });
  const api = createStratz({ fetchImpl: server(() => ({ errors: [{ message: 'The argument `bracketBasicIds` does not exist.' }] })).fetchImpl });
  api.setToken(TOKEN);
  await assert.rejects(api.positions('LEGEND_ANCIENT', heroes, patch), { message: 'STRATZ did not accept the request: The argument `bracketBasicIds` does not exist.' });
  const none = createStratz({ fetchImpl: async () => assert.fail('no request without a token') });
  await assert.rejects(none.positions('LEGEND_ANCIENT', heroes, patch), { kind: 'token' });
  none.setToken('bad token');
  assert.equal(none.connected(), false);
});

test('item purchases load names once, filter by position and stay cached', async () => {
  const purchases = [
    { itemId: 2, instance: 0, time: 3, matchCount: 600, winCount: 300 },
    { itemId: 2, instance: 0, time: 5, matchCount: 200, winCount: 100 },
    { itemId: 2, instance: 1, time: 30, matchCount: 900, winCount: 900 },
    { itemId: 1, instance: 0, time: 18, matchCount: 300, winCount: 150 },
    { itemId: 1, instance: 0, time: 20, matchCount: 500, winCount: 300 },
    { itemId: 1, instance: 0, time: 26, matchCount: 200, winCount: 150 },
    { itemId: 4, instance: 0, time: 28, matchCount: 40, winCount: 30 },
    { itemId: 3, instance: 0, time: 4, matchCount: 900, winCount: 450 },
    { itemId: 999, instance: 0, time: 4, matchCount: 900, winCount: 450 },
  ];
  const { calls, fetchImpl } = server(query => query.includes('constants')
    ? { data: { constants: { items } } } : { data: { heroStats: { itemFullPurchase: purchases } } });
  let clock = 1000;
  const stratz = createStratz({ fetchImpl, now: () => clock });
  stratz.setToken(TOKEN);
  const result = await stratz.items(27, '5', 'LEGEND_ANCIENT');
  assert.match(calls[0].query, /constants \{ items \{ id shortName displayName \} \}/);
  assert.match(calls[1].query, /itemFullPurchase\(heroId: 27, bracketBasicIds: \[LEGEND_ANCIENT\], positionIds: \[POSITION_5\], matchLimit: 0\)/);
  assert.match(calls[1].query, /itemStartingPurchase\(heroId: 27, bracketBasicIds: \[LEGEND_ANCIENT\], positionIds: \[POSITION_5\]\) \{ itemId instance matchCount winCount \}/);
  assert.equal(result.start, null);
  assert.equal(result.label, 'Legend–Ancient');
  // Glimmer Cape: 40 games is under 8% of the 1000 Blink games.
  assert.deepEqual(result.items, [
    { key: 'magic_wand', name: 'Magic Wand', games: 800, rate: 50, low: 180, median: 180, high: 180 },
    { key: 'blink', name: 'Blink Dagger', games: 1000, rate: 60, low: 1080, median: 1200, high: 1200 },
  ]);
  assert.equal(await stratz.items(27, '5', 'LEGEND_ANCIENT'), result);
  assert.equal(calls.length, 2);
  await stratz.items(27, 'any', 'LEGEND_ANCIENT');
  assert.doesNotMatch(calls[2].query, /positionIds|constants/);
  // Without a known patch nothing is saved, and an answer lives six hours.
  clock += 7 * 3600000;
  await stratz.items(27, '5', 'LEGEND_ANCIENT');
  assert.equal(calls.length, 4);
  // A new token asks again.
  stratz.setToken(TOKEN + 'x');
  await stratz.items(27, 'any', 'LEGEND_ANCIENT');
  assert.equal(calls.length, 5);
  await assert.rejects(stratz.items(27, '6', 'LEGEND_ANCIENT'), /Unknown position/);
});

test('the rank table keeps listed equipment, and requests that start together share one item list', async () => {
  const purchases = [
    { itemId: 1, instance: 0, time: 20, matchCount: 500, winCount: 300 },
    // Magic Wand is not on this list. It must not raise the 8% bar either.
    { itemId: 2, instance: 0, time: 3, matchCount: 5000, winCount: 2500 },
    { itemId: 4, instance: 0, time: 28, matchCount: 60, winCount: 30 },
  ];
  const answer = query => query.includes('constants') ? { data: { constants: { items } } } : { data: { heroStats: { itemFullPurchase: purchases } } };
  const { calls, fetchImpl } = server(answer);
  const stratz = createStratz({ fetchImpl, equipment: new Set(['blink', 'glimmer_cape']) });
  stratz.setToken(TOKEN);
  const results = await Promise.all([stratz.items(27, '5', 'LEGEND_ANCIENT'), stratz.items(74, '2', 'LEGEND_ANCIENT')]);
  assert.equal(calls.filter(call => call.query.includes('constants')).length, 1);
  for (const result of results) assert.deepEqual(result.items.map(item => item.key), ['blink', 'glimmer_cape']);
  // Without a list every item counts; a failed item list load is tried again.
  let failNames = true;
  const flaky = server(query => query.includes('constants') && failNames ? new Response('', { status: 502 }) : answer(query));
  const open = createStratz({ fetchImpl: flaky.fetchImpl });
  open.setToken(TOKEN);
  await assert.rejects(open.items(27, '5', 'LEGEND_ANCIENT'), { kind: 'network' });
  failNames = false;
  assert.deepEqual((await open.items(27, '5', 'LEGEND_ANCIENT')).items.map(item => item.key), ['magic_wand', 'blink']);
});

test('the starting purchase keeps copies at least half as common as the top first copy', () => {
  const names = parseItemNames(items.concat([{ id: 44, shortName: 'item_tango', displayName: 'Tango' }, { id: 16, shortName: 'item_branches', displayName: 'Iron Branch' },
    { id: 77, shortName: 'item_mantle', displayName: 'Mantle of Intelligence' }, { id: 46, shortName: 'item_ward_observer', displayName: 'Observer Ward' }]));
  // Invoker, position 2, Legend–Ancient, as STRATZ answered on 19 December 2026.
  const rows = [[16, 0, 3283], [77, 0, 3114], [44, 0, 2067], [77, 1, 1681], [16, 1, 1452], [46, 0, 1292], [16, 2, 452], [999, 0, 5000], [44, -1, 9000]]
    .map(([itemId, instance, matchCount]) => ({ itemId, instance, matchCount, winCount: Math.round(matchCount / 2) }));
  rows.push({ itemId: 77, instance: 1, matchCount: 20, winCount: 10, wasGiven: true });
  assert.deepEqual(summarizeStart(rows, names), { games: 3283, items: [
    { key: 'branches', count: 1, games: 3283, name: 'Iron Branch' },
    { key: 'mantle', count: 2, games: 3114, name: 'Mantle of Intelligence' },
    { key: 'tango', count: 1, games: 2067, name: 'Tango' }] });
  assert.equal(summarizeStart([{ itemId: 44, instance: 0, matchCount: 29, winCount: 9 }], names), null);
  assert.equal(summarizeStart(undefined, names), null);
});

test('answers for a patch are saved, outlive a restart and stand in when STRATZ fails', async () => {
  const saved = new Map();
  let clock = Date.UTC(2026, 11, 19), fail = null;
  const store = { get: key => saved.get(key) ?? null, set: (key, value, until) => saved.set(key, { key, at: clock, until, value }), clear: () => saved.clear() };
  const answer = query => query.includes('constants') ? { data: { constants: { items } } } : fail ? new Response('', { status: fail })
    : { data: { heroStats: { itemFullPurchase: [{ itemId: 1, instance: 0, time: 20, matchCount: 500, winCount: 300 }],
      itemStartingPurchase: [{ itemId: 2, instance: 0, matchCount: 400, winCount: 200 }] } } };
  const { calls, fetchImpl } = server(answer);
  const make = () => {
    const client = createStratz({ fetchImpl, now: () => clock, store });
    client.setToken(TOKEN);
    return client;
  };
  // A patch ten days old: a saved answer is fresh for five days.
  const current = { name: '7.42a', since: Math.floor(clock / 1000) - 10 * 86400 };
  const first = await make().items(74, '2', 'LEGEND_ANCIENT', current);
  assert.deepEqual(first.start.items.map(item => [item.key, item.count]), [['magic_wand', 1]]);
  assert.equal(calls.length, 2);
  clock += 4 * 86400000;
  assert.deepEqual(await make().items(74, '2', 'LEGEND_ANCIENT', current), first);
  assert.equal(calls.length, 2);
  // Past its date it is asked again; a request limit shows the saved answer, a rejected token does not.
  clock += 2 * 86400000;
  fail = 429;
  const old = await make().items(74, '2', 'LEGEND_ANCIENT', current);
  assert.deepEqual([old.stale, old.items[0].key], [true, 'blink']);
  fail = 401;
  await assert.rejects(make().items(74, '2', 'LEGEND_ANCIENT', current), { kind: 'token' });
  // Another patch or position has nothing saved yet; disconnecting forgets everything.
  fail = null;
  await make().items(74, '2', 'LEGEND_ANCIENT', { ...current, name: '7.42b' });
  assert.equal(saved.size, 2);
  make().setToken(null);
  assert.equal(saved.size, 0);
});

test('a failed item request is not cached', async () => {
  let fail = true;
  const { calls, fetchImpl } = server(query => query.includes('constants') ? { data: { constants: { items } } }
    : fail ? new Response('', { status: 429 }) : { data: { heroStats: { itemFullPurchase: [] } } });
  const stratz = createStratz({ fetchImpl });
  stratz.setToken(TOKEN);
  await assert.rejects(stratz.items(1, '1', 'HERALD_GUARDIAN'), { kind: 'limit' });
  fail = false;
  assert.deepEqual((await stratz.items(1, '1', 'HERALD_GUARDIAN')).items, []);
  assert.equal(calls.length, 3);
});

test('check proves the token with the item list', async () => {
  const { calls, fetchImpl } = server(() => ({ data: { constants: { items } } }));
  const stratz = createStratz({ fetchImpl });
  stratz.setToken(TOKEN);
  assert.equal(await stratz.check(), true);
  assert.equal(calls.length, 1);
  const short = createStratz({ fetchImpl: server(() => ({ data: { constants: { items: items.slice(0, 3) } } })).fetchImpl });
  short.setToken(TOKEN);
  await assert.rejects(short.check(), { kind: 'api' });
});

test('purchase quartiles weigh each minute by its games', () => {
  assert.deepEqual(quartiles([[20, 1], [10, 1], [30, 2]]), { low: 600, median: 1200, high: 1800 });
  assert.deepEqual(summarizeItems([], new Map()), []);
  assert.throws(() => summarizeItems(null, new Map()), { kind: 'api' });
});
