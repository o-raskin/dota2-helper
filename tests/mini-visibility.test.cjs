'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createMiniVisibility } = require('../electron/mini-visibility.cjs');
const { cleanState } = require('../electron/state.cjs');

test('the mini opens for hero selection, respects a dismissal through strategy time, and returns next draft', () => {
  const mini = createMiniVisibility();
  const feed = (phase, visible = false) => mini.update({ feedPhase: 'DOTA_GAMERULES_STATE_' + phase, enabled: true, visible, screenDraft: true });
  assert.equal(feed('HERO_SELECTION'), 'show');
  assert.equal(feed('HERO_SELECTION', true), null);
  mini.dismiss();
  assert.equal(feed('STRATEGY_TIME'), null);
  assert.equal(feed('TEAM_SHOWCASE'), null);
  assert.equal(feed('GAME_IN_PROGRESS'), null);
  assert.equal(feed('HERO_SELECTION'), 'show');
  assert.equal(feed('STRATEGY_TIME', true), null);
  assert.equal(feed('TEAM_SHOWCASE', true), 'hide');
  assert.equal(feed('GAME_IN_PROGRESS', true), 'hide');
  assert.equal(feed('GAME_IN_PROGRESS', true), null, 'the user can still manually reopen the window');
});

test('screen-only draft detection waits for stable evidence and tolerates a temporary occlusion', () => {
  const mini = createMiniVisibility();
  const scan = (now, screenDraft, visible) => mini.update({ now, screenDraft, visible, enabled: true });
  assert.equal(scan(0, true, false), null);
  assert.equal(scan(100, false, false), null);
  assert.equal(scan(250, true, false), null);
  assert.equal(scan(460, true, false), 'show');
  assert.equal(scan(7000, false, true), null);
  assert.equal(scan(7010, true, true), null);
  assert.equal(scan(10000, false, true), null);
  assert.equal(scan(17010, false, true), 'hide');
  assert.equal(scan(18300, true, false), null);
  assert.equal(scan(18510, true, false), 'show');
  assert.equal(mini.update({ now: 18511, screenEnabled: false, visible: true }), 'hide');
});

test('old profiles opt into automatic draft display, and explicit opt-out persists', () => {
  assert.equal(cleanState({ miniWindow: false }).autoMini, true);
  assert.equal(cleanState({ autoMini: false }).autoMini, false);
  const mini = createMiniVisibility();
  const draft = { feedPhase: 'DOTA_GAMERULES_STATE_HERO_SELECTION', visible: false };
  assert.equal(mini.update({ ...draft, enabled: false }), null);
  assert.equal(mini.update({ ...draft, enabled: true }), 'show');
});
