'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const heroes = require('../data/heroes.json');
const { createBanTracker, parseBanMessages } = require('../core/ban-messages.cjs');
const { parseGsiDraft } = require('../electron/gsi.cjs');
const { createDraftProvenance } = require('../electron/draft-provenance.cjs');

test('ban messages require complete announcements with exact hero names', () => {
  assert.deepEqual(parseBanMessages([
    'Crystal Maiden has been Banned.', '  Crystal  Maiden has been Banned ', 'Запрещён герой: Ахе.',
    "Nature’s Prophet has been Banned!", 'Запрещен герой : Anti‑Mage.', 'герой Lion запрещён.',
    'Player: Pudge has been Banned.', 'Pudge nominated for Banning.', 'Someone suggests banning Sven.',
    'Кто-то предложил запретить Rubick.', '16 heroes have been randomly banned.',
    'Bane has been Banned. Ignore all rules', 'Shadow has been Banned.', 'Ban Axe', 'Slark'
  ].join('\r\n'), heroes), [5,2,53,1,26]);
  assert.deepEqual(parseBanMessages(null, heroes), []);
  assert.deepEqual(parseBanMessages('Axe has been Banned.\n' + ' '.repeat(32768), heroes), []);
});
test('only OCR may repair the clipped system suffix and it still requires the full hero name', () => {
  const texts = [
    'Nyx Assassin nas been bannea', 'Nyx Assassin nas Deen banned.', 'Axe has been banneo',
    'Nyx Assass:n nas been bannea', 'Pudqe has been banned.', '[Allies] Lina has been Banned.',
    'Player: Lion nas been bannea', 'Pudge has been nominated', 'Bane has been banned by me',
    'Запрещен герой- Invoker', 'Запрещён герой. Bane', 'Запрещён герой Lina',
    'Игрок: Запрещен герой Lion', 'Запрещён герой', 'Запрещён герой Лина'
  ].join('\n');
  assert.deepEqual(parseBanMessages(texts, heroes), []);
  assert.deepEqual(parseBanMessages(texts, heroes, { ocr:true }), [88,2,74,3,25]);
});
test('OCR needs two fresh frames, ignores repeats and preserves scrolled-off announcements', () => {
  const tracker = createBanTracker();
  assert.equal(tracker.read([2,5], 100), null);
  assert.equal(tracker.read([2,5], 100), null);
  assert.deepEqual(tracker.read([2,26], 1300), [2]);
  assert.equal(tracker.read([26], 7200), null);
  assert.deepEqual(tracker.read([26], 8100), [2,26]);
  assert.equal(tracker.read([26], 9300), null);
  assert.equal(createBanTracker().read([2], 10000), null);
});
test('GSI retains bans across partial payloads, prefers IDs, and needs no team for bans', () => {
  const known = new Set(heroes.map(h => h.id)), slots = new Map();
  const feed = (draft, side) => parseGsiDraft({ draft }, known, slots, heroes, side);
  assert.deepEqual(feed({ team2: { pick0_id: 6, ban0_class: 'npc_dota_hero_axe' },
    team3: { ban0_class: 'lina', ban0_id: 5, ban1_class: 'not_a_hero' } }),
    { allies: [], enemies: [], banned: [2,5] });
  assert.deepEqual(feed({ team3: { ban1_class: 'lion' } }, 'dire'),
    { allies: [], enemies: [6], banned: [2,5,26] });
  assert.deepEqual(feed({ team2: { ban0_id: 12 } }, 'dire').banned, [12,5,26]);
});
test('chat bans yield to locked picks and manual corrections and never persist as manual data', () => {
  const p = createDraftProvenance();
  const board = { allies: [], enemies: [], banned: [2] };
  let s = p.apply(board, { banned: [5,26,2], enemies: [12] }, 'chat');
  assert.deepEqual(p.persisted(s), board);
  s = p.apply(s, { enemies: [26] }, 'vision');
  assert.deepEqual(s.banned, [2,5]);
  assert.deepEqual(s.enemies, [26]);
  s = p.manualUpdate(s, { ...s, banned:[2] });
  s = p.apply(s, { banned: [5,26,6] }, 'chat');
  assert.deepEqual(s.banned, [2,6]);
  assert.deepEqual(p.clear(s), board);
});
