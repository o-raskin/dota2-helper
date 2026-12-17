'use strict';
/**
 * Reads ChatGPT's answer back: the fixed last line `PICK: X | BACKUPS: Y, Z`
 * (or `PLAN: ...` after you have picked), with hero names matched to IDs.
 * The reply is untrusted text; nothing here acts on it.
 */

// Common short names. Internal names (furion, wisp, zuus...) are matched separately.
const SHORT_NAMES = {
  am: 'Anti-Mage', aa: 'Ancient Apparition', bb: 'Bristleback', bh: 'Bounty Hunter', cm: 'Crystal Maiden', ck: 'Chaos Knight',
  dk: 'Dragon Knight', ds: 'Dark Seer', lc: 'Legion Commander', ld: 'Lone Druid', np: 'Nature\'s Prophet', od: 'Outworld Devourer',
  pa: 'Phantom Assassin', pl: 'Phantom Lancer', qop: 'Queen of Pain', sf: 'Shadow Fiend', sk: 'Sand King', ss: 'Shadow Shaman',
  ta: 'Templar Assassin', tb: 'Terrorblade', wd: 'Witch Doctor', wk: 'Wraith King', wr: 'Windranger', ww: 'Winter Wyvern',
  void: 'Faceless Void', kotl: 'Keeper of the Light', potm: 'Mirana', veno: 'Venomancer', jugg: 'Juggernaut', spec: 'Spectre',
};
const normalize = text => String(text ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');

/** A function from a written hero name to its ID, or null. */
function heroResolver(heroes) {
  const byKey = new Map();
  const add = (key, id) => { const k = normalize(key); if (k && !byKey.has(k)) byKey.set(k, id); };
  for (const hero of heroes) add(hero.localized_name, hero.id);
  for (const hero of heroes) add(String(hero.name || '').replace(/^npc_dota_hero_/, ''), hero.id);
  for (const [short, full] of Object.entries(SHORT_NAMES)) {
    const id = byKey.get(normalize(full));
    if (id) add(short, id);
  }
  return raw => {
    const cleaned = String(raw ?? '').replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').replace(/^\s*\d+[.)]\s*/, '').trim();
    return byKey.get(normalize(cleaned)) ?? null;
  };
}

const lineOf = text => String(text ?? '').split(/\r?\n/).map(line => line.replace(/[*_`>#]/g, '').replace(/\s+/g, ' ').trim()).filter(Boolean);

/** { pick: {name, heroId, none}, backups: [{name, heroId}], plan } from a reply. */
function parseReply(text, heroes) {
  const resolve = heroResolver(heroes);
  const lines = lineOf(text).slice(-60);
  const entry = raw => {
    const name = String(raw).trim().replace(/[.;:!]+$/, '').slice(0, 60);
    return { name, heroId: resolve(name), ...(/^(none|no hero|nothing)$/i.test(name) ? { none: true } : {}) };
  };
  let pick = null, backups = [], plan = null;
  for (let i = lines.length - 1; i >= 0; i--) {
    const found = /^PICK\s*[:：]\s*(.+?)\s*(?:[|│]\s*BACKUPS?\s*[:：]\s*(.*))?$/i.exec(lines[i]);
    if (!found) continue;
    pick = entry(found[1]);
    backups = String(found[2] || '').split(/[,/;]/).map(part => part.trim()).filter(Boolean).slice(0, 3).map(entry);
    break;
  }
  for (let i = lines.length - 1; i >= 0; i--) {
    const found = /^PLAN\s*[:：]\s*(.+)$/i.exec(lines[i]);
    if (found) { plan = found[1].slice(0, 220); break; }
  }
  return { pick, backups, plan };
}

/**
 * Problems with the named heroes: not recognised, not one you could pick when
 * you asked, or picked/banned since. Returns [{ name, heroId, problem }].
 */
function reviewReply(parsed, { allowed = [], taken = [] } = {}) {
  const may = new Set(allowed), gone = new Set(taken);
  const rows = parsed?.pick ? [parsed.pick, ...(parsed.backups || [])] : [];
  return rows.filter(row => !row.none).flatMap(row => {
    if (!row.heroId) return [{ name: row.name, heroId: null, problem: 'unknown' }];
    if (gone.has(row.heroId)) return [{ name: row.name, heroId: row.heroId, problem: 'taken' }];
    if (!may.has(row.heroId)) return [{ name: row.name, heroId: row.heroId, problem: 'not-allowed' }];
    return [];
  });
}

// Both windows share this order. The measured list used by the brief and
// by the draft log stays unchanged, even when a pick comes from below #5.
function shortlist(ranked, chat) {
  const local = ranked.slice(0, 5);
  if (chat?.kind !== 'pick' || chat.stale) return local;
  const { pick, backups = [] } = chat.reply || {};
  const available = new Map(ranked.map(row => [row.heroId, row]));
  if (!available.has(pick?.heroId)) return local;
  const result = [];
  for (const { heroId } of [pick, ...backups]) {
    const candidate = available.get(heroId);
    if (!candidate) continue;
    result.push({ ...candidate, advice: result.length ? 'backup' : 'pick' });
    available.delete(heroId);
    if (result.length === 3) break;
  }
  return [...result, ...available.values()].slice(0, 5);
}

function hasRankingEvidence(rows, bots) {
  return rows.some(({ evidence: e }) => e.hero || e.personal || (!bots &&
    (e.vs.length || e.with.length || e.hovered.length || e.likely.length || e.comfort.source === 'manual')));
}

module.exports = { SHORT_NAMES, heroResolver, parseReply, reviewReply, shortlist, hasRankingEvidence };
