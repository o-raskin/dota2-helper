'use strict';

// Validation for OpenDota's public hero constants. The same rules serve the
// developer refresh script and the app's startup refresh, so a remote response
// can only add plain hero metadata (no paths outside Steam's image folder,
// no oversized text that would end up in a ChatGPT prompt).
const HERO_NAME = /^npc_dota_hero_[a-z0-9_]{1,60}$/;
const DISPLAY_NAME = /^[\p{L}\p{N} '’.\-]{1,40}$/u;
const ROLE = /^[A-Za-z ]{1,20}$/;
const IMAGE = /^\/apps\/dota2\/images\/[A-Za-z0-9_/.-]+\.png\??$/;
const ATTRIBUTES = new Set(['agi', 'str', 'int', 'all']);
const ATTACKS = new Set(['Melee', 'Ranged']);

function normalizeHero(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const id = Number(raw.id);
  if (!Number.isInteger(id) || id <= 0 || id > 1000) return null;
  if (typeof raw.name !== 'string' || !HERO_NAME.test(raw.name)) return null;
  const displayName = typeof raw.localized_name === 'string' ? raw.localized_name.trim() : '';
  if (!DISPLAY_NAME.test(displayName)) return null;
  if (!Array.isArray(raw.roles) || raw.roles.length > 12 || !raw.roles.every(role => typeof role === 'string' && ROLE.test(role))) return null;
  if (!ATTRIBUTES.has(raw.primary_attr) || !ATTACKS.has(raw.attack_type)) return null;
  if (typeof raw.img !== 'string' || !IMAGE.test(raw.img) || raw.img.includes('..')) return null;
  const icon = typeof raw.icon === 'string' && IMAGE.test(raw.icon) && !raw.icon.includes('..') ? raw.icon : '';
  return {
    id, name: raw.name, localized_name: displayName,
    primary_attr: raw.primary_attr, attack_type: raw.attack_type,
    roles: [...raw.roles], img: raw.img, icon,
  };
}

/**
 * Normalize OpenDota's hero object (keyed by ID) or an array of heroes.
 * strict: reject the whole response when any entry is invalid (developer refresh).
 * Otherwise invalid entries are skipped (startup refresh keeps working if one
 * new hero has an unexpected field).
 */
function normalizeHeroes(raw, { strict = false, minimum = 120 } = {}) {
  const values = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? Object.values(raw) : null;
  if (!values) throw new Error('Expected an OpenDota hero object.');
  const seen = new Set();
  const heroes = [];
  for (const entry of values) {
    const hero = normalizeHero(entry);
    if (!hero || seen.has(hero.id)) {
      if (strict) throw new Error('Invalid or duplicate hero in OpenDota response');
      continue;
    }
    seen.add(hero.id);
    heroes.push(hero);
  }
  if (heroes.length < minimum) throw new Error(`Hero list appears incomplete (${heroes.length})`);
  return heroes.sort((a, b) => a.id - b.id);
}

/** Bundled heroes plus fetched ones; fetched fields win for the same ID. */
function mergeHeroes(bundled = [], fetched = []) {
  const byId = new Map(bundled.map(hero => [hero.id, hero]));
  for (const hero of fetched) byId.set(hero.id, { ...byId.get(hero.id), ...hero });
  return [...byId.values()].sort((a, b) => a.id - b.id);
}

module.exports = { normalizeHero, normalizeHeroes, mergeHeroes };
