const DEFAULT_STATE = Object.freeze({ heroPool: [], allies: [], enemies: [], banned: [], role: 'any', side: 'unknown', patch: '', rank: '', notes: '', comfort: {}, rolePools: {}, layoutId: null, includeScreenshot: false, matchType: 'ranked', autoAsk: true, aiProvider: 'chatgpt', codexModel: '', codexEffort: 'medium', codexPlanEffort: 'medium', codexReviewEffort: 'high', claudeModel: '', claudeEffort: 'medium', claudePlanEffort: 'medium', claudeReviewEffort: 'high', briefStyle: 'short', miniWindow: false, autoMini: true, miniPosition: null, categoryRoles: {}, heroRoles: {}, dismissedInsights: [], banList: [], myHero: null });

const effort = (input, field) => ['low', 'medium', 'high'].includes(input[field]) ? input[field] : DEFAULT_STATE[field];
// Claude has two more reasoning levels above high.
const claudeEffort = (input, field) => ['low', 'medium', 'high', 'xhigh', 'max'].includes(input[field]) ? input[field] : DEFAULT_STATE[field];

const POSITIONS = ['1', '2', '3', '4', '5'];
// A category maps to one position, to the pool without a position, to your ban
// list (heroes you like to ban), or is ignored (a cosmetics collection such as ARCANA).
const CATEGORY_ROLES = new Set(['pool', 'bans', 'ignore', ...POSITIONS]);
const ROLE_NAMES = { '1': /^(safe\s*(lane|line)|carry|pos(ition)?\s*1)$/i, '2': /^(mid(\s*(lane|line))?|pos(ition)?\s*2)$/i, '3': /^(hard\s*(lane|line)|off\s*(lane|line)|pos(ition)?\s*3)$/i, '4': /^(support|soft\s*support|pos(ition)?\s*4)$/i, '5': /^(hard\s*support|pos(ition)?\s*5)$/i };
const BAN_GROUP = /\bban(s|ned)?\b/i;

function detectedRole(name) {
  for (const [role, regex] of Object.entries(ROLE_NAMES)) if (regex.test(String(name).trim())) return role;
  return null;
}
function defaultCategoryRole(name) {
  if (BAN_GROUP.test(name)) return 'bans';
  return detectedRole(name) || 'pool';
}

function cleanState(input = {}, heroes = []) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) input = {};
  const valid = new Set(heroes.map(h => h.id));
  const ids = (values, max = 200) => [...new Set((Array.isArray(values) ? values : []).filter(v => Number.isInteger(v) && valid.has(v)))].slice(0, max);
  const allies = ids(input.allies, 5);
  const enemies = ids(input.enemies, 5).filter(id => !allies.includes(id));
  const banned = ids(input.banned).filter(id => !allies.includes(id) && !enemies.includes(id));
  const heroPool = ids(input.heroPool);
  const comfort = {};
  for (const id of heroPool) if ([1, 2, 3].includes(Number(input.comfort?.[id]))) comfort[id] = Number(input.comfort[id]);
  const rolePools = {};
  for (const role of POSITIONS) if (Array.isArray(input.rolePools?.[role])) rolePools[role] = ids(input.rolePools[role]);
  const categoryRoles = {};
  const rawCategories = input.categoryRoles && typeof input.categoryRoles === 'object' && !Array.isArray(input.categoryRoles) ? input.categoryRoles : {};
  for (const [name, role] of Object.entries(rawCategories).slice(0, 128)) {
    if (name.length <= 200 && CATEGORY_ROLES.has(role)) categoryRoles[name] = role;
  }
  // Explicit positions only exist for pool heroes: removing a hero from the pool forgets them.
  const heroRoles = {};
  const rawHeroRoles = input.heroRoles && typeof input.heroRoles === 'object' && !Array.isArray(input.heroRoles) ? input.heroRoles : {};
  for (const [id, positions] of Object.entries(rawHeroRoles).slice(0, 200)) {
    if (heroPool.includes(Number(id)) && Array.isArray(positions)) heroRoles[Number(id)] = [...new Set(positions.map(String).filter(p => POSITIONS.includes(p)))].sort();
  }
  // Heroes you like to ban. They feed the ban helper and never join your pool.
  const banList = ids(input.banList, 40);
  const dismissedInsights = [...new Set((Array.isArray(input.dismissedInsights) ? input.dismissedInsights : [])
    .filter(key => typeof key === 'string' && /^[a-z-]{1,20}:\d{1,4}$/.test(key)))].slice(-100);
  return {
    heroPool, allies, enemies, banned, comfort, rolePools,
    role: ['any', '1', '2', '3', '4', '5'].includes(String(input.role)) ? String(input.role) : 'any',
    side: ['radiant', 'dire'].includes(input.side) ? input.side : 'unknown',
    patch: String(input.patch ?? '').slice(0, 40), rank: String(input.rank ?? '').slice(0, 60), notes: String(input.notes ?? '').slice(0, 4000),
    layoutId: typeof input.layoutId === 'string' ? input.layoutId.slice(0, 1000) : null,
    includeScreenshot: input.includeScreenshot === true,
    // Chosen by you each game: ranked, unranked, turbo, or a match against bots.
    matchType: ['ranked', 'unranked', 'turbo', 'bots'].includes(input.matchType) ? input.matchType : 'ranked',
    // Ask the assistant again after every ally or enemy pick (in the background).
    autoAsk: input.autoAsk !== false,
    // Who answers asks and match reviews: ChatGPT (Codex CLI) or Claude (Claude Code).
    aiProvider: input.aiProvider === 'claude' ? 'claude' : 'chatgpt',
    autoProfiles: input.autoProfiles !== false,
    readBanChat: input.readBanChat !== false,
    uiLocale: input.uiLocale === 'ru' ? 'ru' : 'en',
    // Optional Codex model name; empty uses the Codex default. Reasoning effort for each ask.
    codexModel: /^[\w.:-]{1,64}$/.test(String(input.codexModel ?? '')) ? String(input.codexModel) : '',
    // Preserve the existing pick preference when upgrading a single-effort profile.
    codexEffort: effort(input, 'codexEffort'),
    codexPlanEffort: effort(input, 'codexPlanEffort'),
    codexReviewEffort: effort(input, 'codexReviewEffort'),
    // Optional Claude model or alias (opus, sonnet[1m]); empty uses Claude Code's default.
    claudeModel: /^[\w.:[\]-]{1,64}$/.test(String(input.claudeModel ?? '')) ? String(input.claudeModel) : '',
    claudeEffort: claudeEffort(input, 'claudeEffort'),
    claudePlanEffort: claudeEffort(input, 'claudePlanEffort'),
    claudeReviewEffort: claudeEffort(input, 'claudeReviewEffort'),
    // The assistant gets the short brief unless you choose the full evidence.
    briefStyle: input.briefStyle === 'full' ? 'full' : 'short',
    // The always-on-top mini window: whether you want it during drafts, and where you left it.
    miniWindow: input.miniWindow === true,
    autoMini: input.autoMini !== false,
    timingOverlay: input.timingOverlay === true,
    timingSide: input.timingSide === 'left' ? 'left' : 'right',
    miniPosition: [input.miniPosition?.x, input.miniPosition?.y].every(value => Number.isInteger(value) && Math.abs(value) <= 100000)
      ? { x: input.miniPosition.x, y: input.miniPosition.y } : null,
    categoryRoles, heroRoles, dismissedInsights, banList,
    // Your own hero in this draft; it must be one of your team's picks.
    myHero: allies.includes(input.myHero) ? input.myHero : null,
  };
}

/**
 * Explicit per-hero positions chosen in the app. Each listed hero joins the
 * pool and belongs to exactly the given positions (an empty list keeps it in
 * the pool without a position). They are remembered so a re-import keeps them.
 */
function applyHeroRoles(state, overrides = {}) {
  const heroPool = [...(state.heroPool || [])];
  const rolePools = Object.fromEntries(Object.entries(state.rolePools || {}).map(([role, list]) => [role, [...list]]));
  const heroRoles = { ...(state.heroRoles || {}) };
  for (const [rawId, rawPositions] of Object.entries(overrides)) {
    const id = Number(rawId);
    if (!Number.isInteger(id) || !Array.isArray(rawPositions)) continue;
    const positions = [...new Set(rawPositions.map(String).filter(p => POSITIONS.includes(p)))].sort();
    if (!heroPool.includes(id)) heroPool.push(id);
    for (const role of Object.keys(rolePools)) rolePools[role] = rolePools[role].filter(item => item !== id);
    for (const role of positions) rolePools[role] = [...(rolePools[role] || []), id];
    heroRoles[id] = positions;
  }
  return { ...state, heroPool, rolePools, heroRoles };
}

/**
 * Build the pool from a Dota hero layout.
 * selection: an array of group names (older import dialog: chosen groups,
 * positions detected from names) or { categoryRoles } mapping each category.
 * Without a selection, saved category roles or name-based defaults apply.
 */
function stateFromLayout(state, layout, selection) {
  const groups = layout.groups || [];
  let roleOf;
  let categoryRoles = state.categoryRoles || {};
  if (Array.isArray(selection)) {
    roleOf = group => selection.includes(group.name) ? detectedRole(group.name) || 'pool' : 'ignore';
  } else {
    const saved = selection?.categoryRoles || state.categoryRoles || {};
    categoryRoles = { ...(state.categoryRoles || {}) };
    for (const group of groups) categoryRoles[group.name] = CATEGORY_ROLES.has(saved[group.name]) ? saved[group.name] : defaultCategoryRole(group.name);
    roleOf = group => categoryRoles[group.name];
  }
  const included = groups.filter(group => !['ignore', 'bans'].includes(roleOf(group)));
  const banList = groups.length ? [...new Set(groups.filter(group => roleOf(group) === 'bans').flatMap(g => g.heroIds))] : state.banList || [];
  const heroPool = [...new Set(groups.length ? included.flatMap(g => g.heroIds) : layout.heroIds || [])];
  const rolePools = {};
  for (const role of POSITIONS) {
    const matches = groups.filter(group => roleOf(group) === role);
    if (matches.length) rolePools[role] = [...new Set(matches.flatMap(g => g.heroIds))];
  }
  const next = { ...state, heroPool, rolePools, layoutId: layout.id, categoryRoles, banList };
  return Object.keys(state.heroRoles || {}).length ? applyHeroRoles({ ...next, heroRoles: {} }, state.heroRoles) : next;
}

/**
 * Settings from version 2 and earlier stored BANS categories as Ignore, before
 * the ban list existed. Turn those into ban lists and read the heroes from the layout.
 */
function migrateBanList(state, layout) {
  const categoryRoles = { ...(state.categoryRoles || {}) };
  for (const group of layout?.groups || []) {
    if (BAN_GROUP.test(group.name) && (categoryRoles[group.name] || 'ignore') === 'ignore') categoryRoles[group.name] = 'bans';
  }
  const banList = [...new Set((layout?.groups || []).filter(group => categoryRoles[group.name] === 'bans').flatMap(group => group.heroIds))];
  return { ...state, categoryRoles, banList: banList.length ? banList : state.banList || [] };
}

module.exports = { DEFAULT_STATE, migrateBanList, cleanState, stateFromLayout, applyHeroRoles, defaultCategoryRole, CATEGORY_ROLES: [...CATEGORY_ROLES] };
