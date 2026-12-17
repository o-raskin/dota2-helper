'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createDraftProvenance } = require('../electron/draft-provenance.cjs');

function state(overrides = {}) { return { allies: [], enemies: [], banned: [], side: 'radiant', notes: 'Keep my notes', ...overrides }; }

test('an unchanged visual read survives partial replacement of a shared game-feed bucket', () => {
  const provenance = createDraftProvenance();
  const both = { allies: [40, 121], enemies: [12, 35] };
  for (const first of ['gsi', 'vision']) {
    let current = provenance.apply(state(), both, first);
    current = provenance.apply(current, both, first === 'vision' ? 'gsi' : 'vision');
    current = provenance.apply(current, { allies: [42], enemies: [12] }, 'gsi');
    assert.deepEqual(current.allies, [42, 40, 121]);
    assert.deepEqual(current.enemies, [12, 35]);
    current = provenance.manualUpdate(current, { ...current, enemies: [35] });
    current = provenance.clear(current, 'vision');
    assert.deepEqual(current.allies, [42]);
    assert.deepEqual(current.enemies, [], 'suppression survives clearing only one source');
    provenance.clear(current);
  }
});

test('vision conflicts cannot move or delete manual picks and bans', () => {
  const provenance = createDraftProvenance();
  const before = state({ allies: [1], enemies: [5], banned: [11] });
  const result = provenance.apply(before, { allies: [5, 11, 26], enemies: [1, 39], banned: [30] }, 'vision');
  assert.deepEqual(result.allies, [1, 26]);
  assert.deepEqual(result.enemies, [5, 39]);
  assert.deepEqual(result.banned, [11, 30]);
  assert.deepEqual(provenance.persisted(result), before);
  assert.deepEqual(provenance.clear(result, 'vision'), before);
  assert.deepEqual(before, state({ allies: [1], enemies: [5], banned: [11] }), 'input state is not mutated');
});

test('GSI partial bans preserve manual and earlier GSI picks', () => {
  const provenance = createDraftProvenance();
  let current = state({ allies: [5], enemies: [11] });
  current = provenance.apply(current, { allies: [26], enemies: [39] }, 'gsi');
  current = provenance.apply(current, { allies: [], enemies: [], banned: [93] }, 'gsi');
  assert.deepEqual(current.allies, [5, 26]);
  assert.deepEqual(current.enemies, [11, 39]);
  assert.deepEqual(current.banned, [93]);
  assert.deepEqual(provenance.persisted(current), state({ allies: [5], enemies: [11] }));
});

test('manual entries outrank GSI and GSI outranks conflicting vision across every bucket', () => {
  const provenance = createDraftProvenance();
  let current = state({ allies: [5], banned: [93] });
  current = provenance.apply(current, { allies: [26], enemies: [11], banned: [39] }, 'vision');
  current = provenance.apply(current, { allies: [11, 93], enemies: [26, 5], banned: [30] }, 'gsi');
  assert.deepEqual(current.allies, [5, 11]);
  assert.deepEqual(current.enemies, [26]);
  assert.deepEqual(current.banned, [93, 30, 39]);
  current = provenance.apply(current, { allies: [26, 30], enemies: [11, 93], banned: [5] }, 'vision');
  assert.deepEqual(current.allies, [5, 11]);
  assert.deepEqual(current.enemies, [26]);
  assert.deepEqual(current.banned, [93, 30]);
  assert.deepEqual(provenance.clear(current, 'vision'), current);
  assert.deepEqual(provenance.clear(current, 'gsi'), state({ allies: [5], banned: [93] }));
});

test('vision empty buckets retract its old observations without touching GSI or manual entries', () => {
  const provenance = createDraftProvenance();
  let current = state({ allies: [5] });
  current = provenance.apply(current, { enemies: [11] }, 'gsi');
  current = provenance.apply(current, { allies: [26], enemies: [39], banned: [93] }, 'vision');
  current = provenance.apply(current, { allies: [], enemies: [], banned: [] }, 'vision');
  assert.deepEqual(current, state({ allies: [5], enemies: [11] }));
  assert.deepEqual(provenance.persisted(current), state({ allies: [5] }));
});

test('manual removal suppresses the automatic hero across both feeds until its session clears', () => {
  const provenance = createDraftProvenance();
  let current = provenance.apply(state(), { allies: [5] }, 'vision');
  current = provenance.manualUpdate(current, { ...current, allies: [] });
  current = provenance.apply(current, { allies: [5] }, 'vision');
  current = provenance.apply(current, { enemies: [5] }, 'gsi');
  assert.deepEqual(current.allies, []);
  assert.deepEqual(current.enemies, []);
  current = provenance.clear(current, 'gsi');
  current = provenance.apply(current, { allies: [5] }, 'vision');
  assert.deepEqual(current.allies, [], 'clearing another source does not revoke the user correction');
  current = provenance.clear(current, 'vision');
  current = provenance.apply(current, { allies: [5] }, 'vision');
  assert.deepEqual(current.allies, [5]);
});

test('a manual bucket correction promotes a previously automatic hero to manual ownership', () => {
  const provenance = createDraftProvenance();
  let current = provenance.apply(state(), { enemies: [5] }, 'vision');
  current = provenance.manualUpdate(current, { ...current, allies: [5], enemies: [] });
  assert.deepEqual(provenance.persisted(current), current);
  current = provenance.apply(current, { enemies: [5, 11] }, 'gsi');
  assert.deepEqual(current.allies, [5]);
  assert.deepEqual(current.enemies, [11]);
  current = provenance.clear(current);
  assert.deepEqual(current, state({ allies: [5] }));
});

test('manual additions are saved while retained automatic entries remain transient', () => {
  const provenance = createDraftProvenance();
  let current = provenance.apply(state(), { allies: [5], enemies: [11] }, 'vision');
  current = provenance.manualUpdate(current, { ...current, allies: [5, 26], notes: 'New note' });
  assert.deepEqual(provenance.persisted(current), state({ allies: [26], notes: 'New note' }));
  assert.deepEqual(provenance.clear(current), state({ allies: [26], notes: 'New note' }));
});

test('GSI ownership promotion makes later vision clearing leave the authoritative pick intact', () => {
  const provenance = createDraftProvenance();
  let current = provenance.apply(state(), { allies: [5] }, 'vision');
  current = provenance.apply(current, { allies: [5] }, 'gsi');
  assert.deepEqual(provenance.clear(current, 'vision').allies, [5]);
  assert.deepEqual(provenance.persisted(current).allies, []);
  assert.deepEqual(provenance.clear(current, 'gsi').allies, []);
});

test('invalid and duplicate IDs are dropped and final ownership follows accepted capped state', () => {
  const provenance = createDraftProvenance();
  const manual = state({ allies: [1, 2, 3, 4] });
  let current = provenance.apply(manual, { allies: [5, 5, 6, 0, -1, '11', NaN, null], enemies: [5, 11, 11] }, 'vision');
  assert.deepEqual(current.allies, [1, 2, 3, 4, 5]);
  assert.deepEqual(current.enemies, [11]);
  assert.deepEqual(provenance.persisted(current), manual);
  current = provenance.manualUpdate(current, { ...current, allies: [1, 2, 3, 4], enemies: [11, 6] });
  assert.deepEqual(provenance.persisted(current), state({ allies: [1, 2, 3, 4], enemies: [6] }));
});

test('clearing a new game removes both automatic feeds and retains user draft context', () => {
  const provenance = createDraftProvenance();
  const manual = state({ allies: [5], banned: [93], side: 'dire', notes: 'My lane partner' });
  let current = provenance.apply(manual, { allies: [26], banned: [30] }, 'gsi');
  current = provenance.apply(current, { enemies: [11] }, 'vision');
  assert.deepEqual(provenance.persisted(current), manual);
  assert.deepEqual(provenance.clear(current), manual);
});

test('sources must be explicit and a suppression reset can allow a new observation', () => {
  const provenance = createDraftProvenance();
  assert.throws(() => provenance.apply(state(), {}, 'other'), /source/);
  assert.throws(() => provenance.clear(state(), 'other'), /source/);
  let current = provenance.apply(state(), { enemies: [11] }, 'gsi');
  current = provenance.manualUpdate(current, { ...current, enemies: [] });
  provenance.resetSuppression();
  current = provenance.apply(current, { enemies: [11] }, 'gsi');
  assert.deepEqual(current.enemies, [11]);
});
