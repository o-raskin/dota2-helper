'use strict';

// A live game feed takes priority. With screen capture alone, a brief overlay
// or a single lost frame must not reopen a window dismissed during this pick.
function createMiniVisibility() {
  let drafting = false, dismissed = false, lastSeen = null, firstSeen = null, inGame = false;
  function update({ feedPhase, screenDraft, screenEnabled = true, enabled, visible, now = Date.now() }) {
    const previous = drafting;
    const wasInGame = inGame;
    inGame = ['DOTA_GAMERULES_STATE_PRE_GAME', 'DOTA_GAMERULES_STATE_GAME_IN_PROGRESS'].includes(feedPhase);
    if (feedPhase) {
      drafting = ['DOTA_GAMERULES_STATE_HERO_SELECTION', 'DOTA_GAMERULES_STATE_STRATEGY_TIME'].includes(feedPhase);
      firstSeen = null;
      lastSeen = drafting ? now : null;
    } else if (screenDraft) {
      if (firstSeen === null) firstSeen = now;
      if (now - firstSeen >= 150) drafting = true;
      lastSeen = now;
    } else {
      firstSeen = null;
      if (!screenEnabled || lastSeen === null || now - lastSeen >= 10000) drafting = false;
    }
    if (!drafting) dismissed = false;
    if (drafting && enabled && !visible && !dismissed) return 'show';
    if (visible && !drafting && (previous || (inGame && !wasInGame))) return 'hide';
    return null;
  }
  return { update, dismiss() { dismissed = drafting; } };
}

module.exports = { createMiniVisibility };
