const { app, BrowserWindow, ipcMain, clipboard, nativeImage, nativeTheme, globalShortcut, dialog, shell, screen, safeStorage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { fileURLToPath } = require('node:url');
const bundledHeroes = require('../data/heroes.json');
const sources = require('../data/sources.json');
const { recommend, recommendMeta, recommendBans, lanePlan, draftThreats, buildPrompt, buildBrief, normalizeDraft, autoComfort } = require('../core/engine.cjs');
const { buildReview, reviewPrompt, codexLink, reviewFileName, captureDiagnostics } = require('./review-export.cjs');
const { SHORT_NAMES, parseReply, reviewReply, shortlist, hasRankingEvidence } = require('../core/reply.cjs');
const { accountIdFromProfile, opponentEvidence } = require('../core/opponents.cjs');
const { createOpponentArchive, feedRoster, publicRoster } = require('./opponent-collector.cjs');
const { fetchLiveMatches } = require('./draft-stats.cjs');
const { poolInsights } = require('../core/insights.cjs');
const { rankLabel, rankBand } = require('../core/match-table.cjs');
const { DEFAULT_STATE, cleanState, stateFromLayout, applyHeroRoles, defaultCategoryRole, migrateBanList, CATEGORY_ROLES } = require('./state.cjs');
const { createHeroCatalog } = require('./hero-catalog.cjs');
const { createMatchStore } = require('./match-store.cjs');
const { fetchFeeds, isUsable } = require('./position-feeds.cjs');
const { createStratz, bracketFor, cleanToken, BRACKETS } = require('./stratz.cjs');
const { createDiskCache } = require('./disk-cache.cjs');
const { createDraftTrace } = require('./draft-trace.cjs');
const { readPortraitVariants, createItemIcons } = require('./dota-portraits.cjs');
const { createTimingReports, createTimingFeed, shoppingPlan } = require('./timings.cjs');
const { shopForPatch } = require('./shop.cjs');
const { createTimingWindow } = require('./timing-window.cjs');
const { discoverHeroLayouts, parseHeroLayout, getGsiConfigStatus, installGsiConfig, gsiLaunchOptionSet } = require('./dota-integration.cjs');
const { startGsiServer, parseGsiDraft, parseGsiPlayer } = require('./gsi.cjs');
const { createCodexCli, findCodex, AUTH_URL } = require('./codex-cli.cjs');
const { createClaudeCli, findClaude, AUTH_URL: CLAUDE_AUTH_URL, AUTH_ORIGIN: CLAUDE_AUTH_ORIGIN } = require('./claude-cli.cjs');
const { createVisionController } = require('./vision-controller.cjs');
const { detectDraftLayout, detectCalibratedDraft } = require('../core/draft-layout.cjs');
const { createWorkerVisionEngine } = require('./vision-worker-host.cjs');
const { createDraftProvenance } = require('./draft-provenance.cjs');
const { createBanTracker, parseBanMessages } = require('../core/ban-messages.cjs');
const { createBanReader } = require('./ban-ocr.cjs');
const { createDotaCapture } = require('./dota-capture.cjs');
const { fetchHistory, fetchMatchDetails, fetchOpponentHistory, fetchVsRecords, fetchPatch, fetchPlayer, fetchHeroTotals, topUpStore, buildMeta } = require('./draft-stats.cjs');
const { completedMatches, reviewBrief } = require('./match-review.cjs');
const { createDraftLog } = require('./draft-log.cjs');
const { liveContext, observeClock, estimateMs, createAdviceQueue, pickBudget } = require('./live-draft.cjs');
const { createAdviceLog } = require('./advice-log.cjs');
const { createMiniVisibility } = require('./mini-visibility.cjs');

app.setName('Draft Desk');
app.setPath('userData', path.join(app.getPath('appData'), 'Draft Desk'));
const testMode = process.argv.includes('--smoke-test');
const backgroundTest = testMode && process.env.DRAFTDESK_SMOKE_BACKGROUND === '1';
const smokeProfile = process.argv.find(arg => arg.startsWith('--profile-dir='));
if (testMode && smokeProfile) app.setPath('userData', smokeProfile.slice('--profile-dir='.length));
let mainWindow, state, configPath, token, gsiServer, codex, claude, vision, visionEngine, dotaCapture;
let visionSettings = { enabled: false, calibrations: [] };
let visionSession = null;
const provenance = createDraftProvenance();
const banReader = createBanReader();
let latestVisionFrame = null, capturePending = null, latestDraftVisible = false;
// Off unless Draft Desk starts with DRAFTDESK_TRACE=1 (see draft-trace.cjs).
let trace = createDraftTrace();
// The settings file as last written, and when the game feed last refreshed the windows.
let savedJson = null, gsiPublishedAt = 0;
const GSI_REFRESH_MS = 5000;
let layouts = [], importedLayouts = [], stats = { source: 'OpenDota', sourceUrl: 'https://api.opendota.com/api/heroStats', fetchedAt: null, heroStats: [] };
let metaRefresh, historyRefresh, metaTimer, metaRetry, logTimer, draftLog, adviceLog;
let timingTimer, timingPatch, timingHidden = false, timingIcons, timingWindow;
const itemIcon = key => (timingIcons ||= createItemIcons(integration.installation, nativeImage))(key);
// A missing or unreadable icon from the local Dota files leaves a placeholder.
const safeIcon = key => (async () => itemIcon(key))().catch(() => null);
// League timings and STRATZ tables are saved between runs: up to a week, less early in a patch.
const savedData = name => createDiskCache({ dir: path.join(app.getPath('userData'), 'data-cache', name) });
const timingStore = savedData('timings'), stratzStore = savedData('stratz');
const timingReports = createTimingReports({ getShop: shopForPatch, icon: itemIcon, store: timingStore });
// STRATZ reads the player's rank bracket with their own API token. The token is kept
// encrypted by Windows for this user (safeStorage); the window never receives it.
let stratz, stratzEndpoint, stratzRefresh = null, stratzSaved = { token: null, bracket: 'auto' };
const stratzStatus = { checking: false, error: null, kind: null };
const RANK_REFRESH_MS = 2.5 * 60 * 60 * 1000;
const timingFeed = createTimingFeed({
  reports: timingReports, onStatus: publish, rankStart: (heroId, role) => rankStart(heroId, role),
  render: card => (timingWindow ||= createTimingWindow({ backgroundTest, mark: markEnemyItem })).render(card)
});
// The hero list can grow at runtime when OpenDota lists a hero released after this build.
let heroes = bundledHeroes, catalog, matchStore, meta = null;
// First launch on a patch fetches two batches. Later launches rotate the sample.
const FIRST_FILL = 30000, META_REFRESH_MS = 3 * 60 * 60 * 1000, META_RETRY_MS = 10 * 60 * 1000;
let foeRoster = [], opponentArchive;
// One draft: its log key and your team slot (from the game feed or marked by you). Never saved.
const newDraftSession = () => ({ key: `draft:${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`,
  mySlot: null, loggedHero: null, loggedAt: 0, signature: '', chatPick: null, gsiSlots: new Map(),
  banTracker: createBanTracker(), chatBans: [], banRead: null });
let draftSession = newDraftSession();
// Keep the pending request separate from the last answer for each draft stage.
let chatAsk = null;
let matchReview = null;
let chatAnswers = {};
let estimateCache = null;
const adviceQueue = createAdviceQueue({ dispatch: signature => {
  if (signature !== autoSignature() || !canAutoAsk() || asking() || live().tooLate) return;
  askAI({ auto: true }).catch(error => { integration.ai = { status: 'error', message: error.message }; publish(); });
} });
// The assistant that answers asks and reviews: ChatGPT (through the Codex CLI) or Claude (through Claude Code).
const AI_NAMES = { chatgpt: 'ChatGPT', claude: 'Claude' };
const aiProvider = () => state?.aiProvider === 'claude' ? 'claude' : 'chatgpt';
const aiName = (provider = aiProvider()) => AI_NAMES[provider];
const aiClient = (provider = aiProvider()) => provider === 'claude' ? claude : codex;
const aiModel = (provider = aiProvider()) => provider === 'claude' ? state.claudeModel : state.codexModel;
/** The reasoning level chosen for this kind of ask: pick, plan or review. */
function aiEffort(kind, provider = aiProvider()) {
  const prefix = provider === 'claude' ? 'claude' : 'codex';
  return state[`${prefix}${{ plan: 'PlanEffort', review: 'ReviewEffort' }[kind] || 'Effort'}`];
}
function aiProviderOf(value) {
  if (value !== 'chatgpt' && value !== 'claude') throw new Error('Unknown assistant.');
  return value;
}
// Each plan's usage limit: { until, known }. Asks on each pick pause until it resets.
const aiLimits = { chatgpt: null, claude: null };
const LIMIT_PAUSE_MS = 30 * 60 * 1000;
const limitActive = (provider = aiProvider()) => Boolean(aiLimits[provider] && Date.now() < aiLimits[provider].until);
function limitMessage(provider = aiProvider()) {
  const limit = aiLimits[provider];
  const reset = new Date(limit.until);
  const sameDay = reset.toDateString() === new Date().toDateString();
  const time = limit.known ? reset.toLocaleString([], sameDay ? { hour: '2-digit', minute: '2-digit' } : { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : null;
  return `${aiName(provider)} usage limit reached for this account${time ? `; it resets at ${time}` : ''}. Asks on each pick are paused ${time ? 'until then' : 'for 30 minutes'}; the shortlist below is Draft Desk’s own numbers.`;
}
const MATCH_MODES = { ranked: 'Ranked All Pick', unranked: 'Unranked All Pick', turbo: 'Turbo', bots: 'Bot match (my team against bots)' };
const DRAFT_STATES = ['DOTA_GAMERULES_STATE_HERO_SELECTION', 'DOTA_GAMERULES_STATE_STRATEGY_TIME'];
const GAME_STATES = ['TEAM_SHOWCASE', 'WAIT_FOR_MAP_TO_LOAD', 'PRE_GAME', 'GAME_IN_PROGRESS'].map(name => 'DOTA_GAMERULES_STATE_' + name);
// Your record per hero against each enemy hero, per account: { status, at, data }.
const vsRecords = new Map();
const VS_TTL_MS = 6 * 60 * 60 * 1000, VS_RETRY_MS = 10 * 60 * 1000, LOG_CHECK_MS = 20 * 60 * 1000;
const opponentRequests = new Map();
const statsStatus = { loadingMeta: false, loadingHistory: false, metaError: null, historyError: null };
const integration = { installation: null, selectedLayoutId: null, errors: [], hotkeyRegistered: false, miniOpen: false, miniShortcuts: null,
  gsi: { listening: false, configured: false, port: 49732, lastReceivedAt: null, gameState: null, accountId: null, error: null },
  ai: { status: 'idle', message: 'Ask AI for a pick. It runs in the background through ChatGPT or Claude.' },
  vision: { enabled: false, status: 'off', message: 'Automatic portrait recognition is off.', calibrated: false, slots: [] } };

function save() {
  // Standalone manual boards can be reopened. Live corrections only apply
  // to this match, even when the app is closed before the end of selection.
  const persisted = draftSession.liveBoard ? emptyBoard(state) : provenance.persisted(state);
  const json = JSON.stringify({ version: 3, state: persisted, token, stats, vision: visionSettings, stratz: stratzSaved }, null, 2);
  // Most updates (the game feed several times a second) change nothing that is saved.
  if (json === savedJson) return;
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  const temp = `${configPath}.tmp`;
  fs.writeFileSync(temp, json, 'utf8');
  fs.renameSync(temp, configPath);
  savedJson = json;
}
/**
 * Your Dota account, read on this PC: the Steam folder of the hero layout you
 * use, the only account with Dota layouts, or the account the game feed
 * reports while you play. No sign-in is needed: the ID is all OpenDota needs.
 */
function historyAccountId() {
  const matched = layouts.find(layout => layout.id === state.layoutId)?.accountId;
  if (matched) return matched;
  const accounts = new Set(layouts.map(layout => layout.accountId).filter(Boolean));
  if (accounts.size === 1) return [...accounts][0];
  return integration.gsi.accountId || null;
}
function draftStats() {
  const accountId = historyAccountId();
  const own = row => accountId && row?.accountId === accountId ? row : null;
  // The store keeps working offline: its patch is current unless Valve listed a newer one.
  const current = meta && (!stats.patch || (stats.patch.name === meta.patch && stats.patch.since === meta.patchSince)) ? meta : null;
  return { ...stats, ...statsStatus, accountId, meta: current,
    history: own(stats.history), player: own(stats.player), heroTotals: own(stats.heroTotals), vsRecords: vsRecordsFor(accountId) };
}
function vsRecordsFor(accountId) {
  if (!accountId) return {};
  return Object.fromEntries(state.enemies.flatMap(enemyId => {
    const data = vsRecords.get(`${accountId}:${enemyId}`)?.data;
    return data ? [[enemyId, data]] : [];
  }));
}
/** Fetch your record against each confirmed enemy once, then every few hours. */
function ensureVsRecords() {
  const accountId = historyAccountId();
  if (testMode || !accountId || live().matchType === 'bots') return;
  for (const enemyId of state.enemies) {
    const key = `${accountId}:${enemyId}`;
    const old = vsRecords.get(key);
    if (old && (old.status === 'loading' || Date.now() - old.at < (old.status === 'ready' ? VS_TTL_MS : VS_RETRY_MS))) continue;
    const entry = { status: 'loading', at: Date.now(), data: old?.data || null };
    vsRecords.set(key, entry);
    fetchVsRecords(accountId, enemyId).then(data => { Object.assign(entry, { status: 'ready', data, at: Date.now() }); publish(); },
      () => { Object.assign(entry, { status: 'error', at: Date.now() }); });
  }
  while (vsRecords.size > 300) vsRecords.delete(vsRecords.keys().next().value);
}
/** Your teammates' hovered heroes: stable grey portraits on your team, other than your own slot. */
function teammatePrePicks() {
  const team = ['radiant', 'dire'].includes(state.side) ? state.side : null;
  if (!team || !integration.vision.enabled) return [];
  const taken = new Set([...state.allies, ...state.enemies, ...state.banned]);
  return (integration.vision.slots || []).filter(slot => slot.team === team && slot.index !== draftSession.mySlot
    && Number.isInteger(slot.heroId) && slot.status === 'candidate' && slot.stable && !slot.confirmed && !taken.has(slot.heroId))
    .map(slot => ({ heroId: slot.heroId, slot: slot.index }));
}
/** The locked portrait in your slot tells which ally you are. */
function syncMyHeroFromSlot(slots = integration.vision.slots) {
  const team = ['radiant', 'dire'].includes(state.side) ? state.side : null;
  if (!team || draftSession.mySlot === null || draftSession.ignoreSlot ||
      (state.myHero && state.myHero !== draftSession.fromScreen)) return;
  const slot = (slots || []).find(item => item.team === team && item.index === draftSession.mySlot && item.confirmed);
  if (slot && state.allies.includes(slot.heroId)) {
    draftSession.fromScreen = slot.heroId;
    state = { ...state, myHero: slot.heroId };
  }
}
/**
 * Log the draft once your hero is known: the shortlist as it stood before
 * your pick, then the final lineup. Results come later from your match history.
 */
function gsiMatchId() {
  return /^\d{1,20}$/.test(integration.gsi.matchId || '') && Number(integration.gsi.matchId) > 0 ? integration.gsi.matchId : null;
}
function logKey() {
  return gsiMatchId() ? `match:${gsiMatchId()}` : draftSession.key;
}
function logDraft() {
  // Results come from your ranked matches; other match types never settle, so they are not logged.
  if (draftSession.playing || !draftLog || live().matchType !== 'ranked' || !state.myHero || !state.allies.includes(state.myHero)) return;
  const gsiMatch = gsiMatchId();
  // Without the game feed, a new hero long after the last one is a new game.
  if (!gsiMatch && draftSession.loggedHero && draftSession.loggedHero !== state.myHero && Date.now() - draftSession.loggedAt > 30 * 60 * 1000) {
    draftSession = { ...newDraftSession(), mySlot: draftSession.mySlot };
  }
  const key = logKey();
  const signature = JSON.stringify([key, live().role, live().allyRoles, state.myHero, state.allies, state.enemies, state.banned]);
  if (signature === draftSession.signature) return;
  const before = { ...currentDraft(), allies: state.allies.filter(id => id !== state.myHero), myHero: null };
  const ranked = recommend(before, heroes, 200);
  const rank = ranked.findIndex(row => row.heroId === state.myHero) + 1;
  try {
    draftLog.record({ key, myHero: state.myHero, patch: meta?.patch || stats.patch?.name || null, role: before.role, side: state.side,
      allies: before.allies, enemies: state.enemies, banned: state.banned, rank: rank || null, candidates: ranked.length,
      top: ranked.slice(0, 5).map(row => [row.heroId, row.edge]), matchId: gsiMatch, chat: draftSession.chatPick });
    Object.assign(draftSession, { signature, loggedHero: state.myHero, loggedAt: Date.now() });
  } catch {}
}
function emptyBoard(value) {
  return { ...value, allies: [], enemies: [], banned: [], myHero: null };
}
function startNewDraft({ clearBoard = false, liveBoard = false } = {}) {
  banReader.close();
  latestDraftVisible = false;
  clearOpponents();
  if (clearBoard) {
    state = emptyBoard(provenance.clear(state));
  }
  integration.vision = { ...integration.vision, hud: {}, slots: [], timings: null };
  draftSession = { ...newDraftSession(), liveBoard };
  // Seed the queue from an empty board so even an identical opening pick
  // in two consecutive matches triggers a fresh request.
  adviceQueue.cancel(clearBoard ? '' : undefined);
  cancelAsk('A new draft started.', 'idle');
  chatAsk = null;
  chatAnswers = {};
}
/** Sort IDs so seat swaps do not trigger a request unless the roles change. */
function lineupSignature(context = live()) {
  const sorted = list => [...list].sort((a, b) => a - b).join(',');
  const { role, matchType, allyRoles } = context;
  return JSON.stringify([sorted(state.allies), sorted(state.enemies), sorted(state.banned),
    role, state.side, matchType, state.myHero, allyRoles]);
}
// Data arrives after a pick. Track only populated sources, never loading flags,
// clock ticks or hovers. Avoid serialising the large matchup tables per frame.
function evidenceSignature(context) {
  const data = draftStats();
  const patch = data.meta;
  const opponents = context.matchType !== 'bots' ? opponentRows().flatMap((row, slot) =>
    row?.last50?.matches ? [[slot, row.confirmedHeroId, row.newest, row.last20, row.last50]] : []) : [];
  const versus = context.matchType === 'bots' ? [] : Object.entries(data.vsRecords).map(([id, row]) => [id, row.fetchedAt]);
  return JSON.stringify([data.accountId, data.player?.rankTier, data.patch?.name, patch?.patch, patch?.scope,
    patch?.matches, patch?.fetchedAt, patch?.position?.at, patch?.high?.at, data.history?.fetchedAt, data.heroTotals?.fetchedAt, versus, opponents]);
}
function autoSignature(context = live()) {
  return JSON.stringify([lineupSignature(context), hardSignature(context), evidenceSignature(context)]);
}
function gsiLive() {
  const age = Date.now() - Date.parse(integration.gsi.lastReceivedAt);
  return Number.isFinite(age) && age >= 0 && age < 30000;
}
function cancelAutoAsk() { adviceQueue.cancel(); }
function markUsageLimit(error, provider = aiProvider()) {
  const until = Date.parse(error.resetAt || '');
  aiLimits[provider] = Number.isFinite(until) && until > Date.now() ? { until, known: true } : { until: Date.now() + LIMIT_PAUSE_MS, known: false };
  cancelAutoAsk();
  return limitMessage(provider);
}
function asking() { return !!chatAsk && !chatAsk.reply && !chatAsk.cancelled && !chatAsk.error; }
function live() {
  const context = liveContext(state, draftSession, integration.vision, integration.gsi);
  if (draftSession.playing && draftSession.lockedContext) {
    const locked = draftSession.lockedContext;
    if (!draftSession.roleOverride) Object.assign(context, { role: locked.role, autoRole: locked.autoRole });
    if (!draftSession.modeOverride) context.matchType = locked.matchType;
    context.allyRoles = locked.allyRoles;
  }
  const seconds = context.budgetSeconds;
  const key = JSON.stringify([aiProvider(), aiModel(), aiEffort('pick')]);
  if (!state.myHero && seconds !== null && key !== estimateCache?.key)
    estimateCache = { key, ms: estimateMs(adviceLog?.list() || [], aiModel(), aiEffort('pick'), aiProvider()) };
  const expectedMs = state.myHero || seconds === null ? null : estimateCache.ms;
  const { tooLate } = pickBudget(seconds, expectedMs);
  return { ...context, tooLate, expectedMs };
}
function liveEffort() { return aiEffort(state.myHero ? 'plan' : 'pick'); }
function hardSignature({ role, matchType } = live()) {
  return JSON.stringify([state.myHero, role, matchType, state.side, state.patch, state.rank, state.notes,
    state.heroPool, state.rolePools, state.comfort, state.layoutId, state.briefStyle, state.includeScreenshot,
    aiProvider(), aiModel(), liveEffort()]);
}
// A background fetch can yield identical evidence. Compare the actual brief
// once per revision before marking advice stale or spending another request.
function isCurrent(ask, signature = autoSignature()) {
  if (!ask || ask.cancelled || ask.error) return false;
  if (ask.signature === signature) return true;
  if (ask.checked !== signature) {
    ask.checked = signature;
    ask.sameBrief = ask.hard === hardSignature() && ask.lineup === lineupSignature() && ask.prompt === promptText(state.briefStyle, currentDraft(), ask.locale);
  }
  return ask.sameBrief;
}
function cancelAsk(message, status = 'idle') {
  if (!chatAsk || chatAsk.reply?.done || chatAsk.cancelled || chatAsk.error) return;
  chatAsk.cancelled = true;
  adviceLog.update(chatAsk.logId, { status: 'cancelled', detail: message });
  integration.ai = { status, message };
  aiClient(chatAsk.provider)?.cancel(message);
}
/** Signed in to the chosen assistant (ChatGPT needs a ChatGPT account, not an API key) and not mid sign-in. */
function aiReady(provider = aiProvider()) {
  const account = aiClient(provider)?.status();
  return Boolean(account?.signedIn && (provider === 'claude' || account.method === 'chatgpt') && account.login.status !== 'waiting');
}
function canAutoAsk() {
  const settling = integration.vision.enabled && integration.vision.timings?.settling &&
    Date.now() - Date.parse(integration.vision.lastScannedAt) < 1500;
  return state.autoAsk && !draftSession.playing && !draftSession.beforeGap && !settling && state.heroPool.length > 0 && (state.allies.length || state.enemies.length) && (state.myHero || state.allies.length < 5)
    && aiReady() && !limitActive()
    && (!gsiLive() || !integration.gsi.gameState || DRAFT_STATES.includes(integration.gsi.gameState));
}
function maybeAutoAsk(retry = false) {
  if (!state || !aiClient()) return;
  const context = live();
  const signature = autoSignature(context);
  const lineup = lineupSignature(context);
  const unchanged = lineup === draftSession.lastLineup;
  if (!unchanged) {
    draftSession.lastLineup = lineup;
    draftSession.observedAt = draftSession.screenAt || Date.now();
  }
  draftSession.screenAt = null;
  const active = !draftSession.playing && (!gsiLive() || !integration.gsi.gameState || DRAFT_STATES.includes(integration.gsi.gameState));
  const enabled = state.autoAsk && active && (state.allies.length || state.enemies.length) &&
    state.heroPool.length && (state.myHero || state.allies.length < 5);
  // A stats refresh on startup must not send a restored manual board by itself.
  const idleBoard = unchanged && !chatAsk && !adviceQueue.waiting() && !draftSession.needsPool;
  draftSession.needsPool = !state.heroPool.length && !!(state.allies.length || state.enemies.length);
  adviceQueue.update({ signature, lineup, enabled, ready: canAutoAsk(), busy: asking(),
    tooLate: context.tooLate, retry, current: idleBoard || isCurrent(chatAsk, signature) });
}
function chatReply({ id, text, done }) {
  if (!chatAsk || chatAsk.id !== id || typeof text !== 'string') return;
  const parsed = parseReply(text, heroes);
  const valid = chatAsk.kind === 'pick' ? (parsed.pick?.heroId || parsed.pick?.none) : parsed.plan;
  const previous = chatAnswers[chatAsk.kind];
  const hasUsableAnswer = previous?.myHero === chatAsk.myHero && (chatAsk.kind === 'pick'
    ? previous.reply.pick?.heroId || previous.reply.pick?.none : previous.reply.plan);
  const missing = `The update had no usable ${chatAsk.kind === 'pick' ? 'PICK' : 'PLAN'} line.`;
  if (done) adviceLog.update(chatAsk.logId, { firstAnswerMs: chatAsk.firstAnswerMs, status: valid ? 'answered' : 'failed', detail: valid ? '' : missing,
    answer: text, pick: parsed.pick?.heroId, backups: parsed.backups.map(row => row.heroId) });
  if (done && valid) estimateCache = null;
  if (done && !valid && hasUsableAnswer) {
    chatAsk.error = missing;
    integration.ai = { status: 'error', message: chatAsk.error };
    publish();
    return;
  }
  chatAsk.reply = { text: text.slice(0, 12000), done: !!done, at: new Date().toISOString(), ...parsed };
  const current = isCurrent(chatAsk);
  const stillAllowed = chatAsk.kind === 'plan' || normalizeDraft(currentDraft(), heroes).eligible.includes(parsed.pick?.heroId);
  if (done && (current || (stillAllowed && !hasUsableAnswer))) chatAnswers[chatAsk.kind] = chatAsk;
  if (done && current && stillAllowed && chatAsk.kind === 'pick' && parsed.pick?.heroId) {
    // The log keeps the pick and backups; the answer itself stays for this draft's review export.
    const allowed = normalizeDraft(currentDraft(), heroes).eligible;
    const backups = [...new Set(parsed.backups.map(row => row.heroId))].filter(id => id !== parsed.pick.heroId && allowed.includes(id)).slice(0, 2);
    draftSession.chatPick = { pick: parsed.pick.heroId, backups, text: text.slice(0, 12000), assistant: aiName(chatAsk.provider) };
  }
  publish();
}
function chatView() {
  const kind = state.myHero ? 'plan' : 'pick';
  const ask = chatAsk?.kind === kind && chatAsk.myHero === state.myHero ? chatAsk : null;
  const saved = chatAnswers[kind];
  const answer = saved?.myHero === state.myHero ? saved : null;
  if (!ask && !answer) return null;
  const preview = asking() && isCurrent(ask) && ask.preview;
  const reply = preview || answer?.reply;
  const working = Boolean(ask && !ask.reply && !ask.cancelled && !ask.error);
  const taken = [...state.allies, ...state.enemies, ...state.banned];
  const allowed = reply && kind === 'pick' ? normalizeDraft(currentDraft(), heroes).eligible : [];
  const provider = aiProvider();
  return { kind, cancelled: !!ask?.cancelled, auto: !!ask?.auto, error: ask?.error || null, working,
    // Who wrote the answer shown, and who answers the next ask.
    provider: (preview ? ask : answer || ask)?.provider || provider,
    limit: limitActive(provider) ? { until: new Date(aiLimits[provider].until).toISOString(), known: aiLimits[provider].known } : null,
    refreshing: working || (adviceQueue.waiting() && !live().tooLate),
    stale: !preview && !isCurrent(answer || ask),
    reply: reply ? { ...reply, problems: kind === 'pick' ? reviewReply(reply, { allowed, taken }) : [] } : null };
}
function rebuildMeta() {
  const patch = matchStore?.patch();
  const accountId = historyAccountId();
  const rankTier = accountId && stats.player?.accountId === accountId ? stats.player.rankTier : null;
  meta = patch ? buildMeta(matchStore.table(), { patch, rankTier, fetchedAt: matchStore.updatedAt() }) : null;
  if (meta) for (const key of ['position', 'high']) {
    if (isUsable(stats.feeds?.[key], patch)) meta[key] = stats.feeds[key];
  }
  // With STRATZ connected, position rates come from the player's own rank bracket.
  const rank = stats.feeds?.rank, bracket = stratzBracket();
  if (meta && bracket && rank?.bracket === bracket && isUsable(rank, patch)) meta.position = { ...rank, label: BRACKETS[bracket].label };
}
/** The STRATZ bracket of the player's own medal, from their public profile. */
function ownBracket() {
  const accountId = historyAccountId();
  return bracketFor(accountId && stats.player?.accountId === accountId ? stats.player.rankTier : null);
}
/** The STRATZ bracket in use: the one chosen in Settings, else the player's own. */
function stratzBracket() {
  if (!stratz?.connected()) return null;
  return BRACKETS[stratzSaved.bracket] ? stratzSaved.bracket : ownBracket();
}
function stratzView() {
  const active = stratzBracket(), feed = stats.feeds?.rank, own = ownBracket();
  return { connected: Boolean(stratz?.connected()), bracket: stratzSaved.bracket, active, label: active ? BRACKETS[active].label : null,
    own: own ? BRACKETS[own].label : null, brackets: Object.fromEntries(Object.entries(BRACKETS).map(([key, value]) => [key, value.label])),
    checking: stratzStatus.checking, error: stratzStatus.error, kind: stratzStatus.kind,
    feed: active && feed?.bracket === active ? { at: feed.at, count: feed.count, patch: feed.patch } : null };
}
/** The starting purchase in the player's STRATZ bracket, for the overlay before the horn. */
async function rankStart(heroId, role) {
  const bracket = stratzBracket();
  if (!bracket) return null;
  const result = await stratz.items(heroId, /^[1-5]$/.test(role) ? role : 'any', bracket, matchStore?.patch());
  if (!result.start?.items.length) return null;
  const items = await Promise.all(result.start.items.map(async item => ({ ...item, icon: await safeIcon(item.key) })));
  return { ...result.start, items, label: result.label };
}
/** Read the bracket's position rates when they are missing, stale or for another bracket. */
function refreshRankFeed({ force = false } = {}) {
  const bracket = stratzBracket(), patch = matchStore?.patch(), feed = stats.feeds?.rank;
  // One request at a time. A request for another bracket is obsolete: ask again when it ends.
  if (stratzRefresh) return stratzRefresh.bracket === bracket ? stratzRefresh.done : stratzRefresh.done.then(() => refreshRankFeed({ force }));
  if (!bracket || !patch?.name) return Promise.resolve();
  if (!force && feed?.bracket === bracket && isUsable(feed, patch) && Date.now() - feed.at < RANK_REFRESH_MS) return Promise.resolve();
  stratzStatus.checking = true;
  publish();
  const done = (async () => {
    try {
      const next = await stratz.positions(bracket, heroes, patch);
      // A disconnect or another bracket while waiting makes this answer obsolete.
      if (stratzBracket() !== bracket) return;
      stats.feeds = { ...stats.feeds, rank: next };
      Object.assign(stratzStatus, { error: null, kind: null });
      save();
      rebuildMeta();
    } catch (error) {
      if (stratzBracket() === bracket) Object.assign(stratzStatus, { error: error.message, kind: error.kind || null });
    } finally {
      stratzRefresh = null;
      stratzStatus.checking = false;
      publish();
    }
  })();
  stratzRefresh = { bracket, done };
  return done;
}
function comfortAuto(draftStatsValue) {
  const totals = draftStatsValue.heroTotals;
  if (!Array.isArray(totals?.heroes)) return null;
  const rows = new Map(totals.heroes.map(row => [row.heroId, row]));
  return Object.fromEntries(state.heroPool.map(id => {
    const row = rows.get(id);
    return [id, { level: autoComfort(row?.games || 0), games: row?.games || 0, wins: row?.wins || 0 }];
  }));
}
function opponentRows() {
  if (live().matchType === 'bots') return [];
  const team = state.side === 'radiant' ? 'dire' : state.side === 'dire' ? 'radiant' : null;
  const slots = integration.vision.slots || [];
  const assigned = new Set(foeRoster.map(row => row?.assignedHeroId).filter(id => state.enemies.includes(id)));
  return foeRoster.map((row, index) => {
    if (!row) return null;
    const visual = !row.assignedHeroId && team && slots.find(slot => slot.team === team && slot.index === index && slot.confirmed
      && state.enemies.includes(slot.heroId) && !assigned.has(slot.heroId));
    const confirmedHeroId = state.enemies.includes(row.assignedHeroId) ? row.assignedHeroId : visual?.heroId || null;
    return { ...row, confirmedHeroId };
  });
}
function summaryFor(rows, enemies) {
  return opponentEvidence(rows, enemies, new Map(heroes.map(h => [h.id,h])), meta?.position?.rows);
}
function cardsFor(rows, enemies) {
  const summary = summaryFor(rows, enemies);
  return rows.map((row,i) => row && ({ ...row, summary: summary.find(x => x.slot === i + 1) }));
}
function currentDraft() {
  const { role, matchType, allyRoles, autoRole } = live();
  return { ...state, role, matchType, allyRoles, autoRole, stats: draftStats(), opponents: opponentRows(), prePicks: teammatePrePicks() };
}
function timingSettings() {
  const { role, matchType } = live();
  return { enabled: state.timingOverlay && !timingHidden, mode: matchType, role,
    side: state.timingSide, locale: state.uiLocale, patch: timingPatch };
}
function markEnemyItem({ key, session } = {}) {
  if (timingFeed.mark(key, session, timingSettings())) publish();
}
function timingShortcut() {
  if (testMode) return;
  const key = 'CommandOrControl+Shift+F9';
  const picker = 'CommandOrControl+Shift+F10';
  if (integration.timingHotkey) globalShortcut.unregister(key);
  if (integration.itemHotkey) globalShortcut.unregister(picker);
  integration.itemHotkey = state.timingOverlay && globalShortcut.register(picker, () => timingWindow?.togglePicker());
  integration.timingHotkey = state.timingOverlay && globalShortcut.register(key, () => {
    if (!timingFeed.status().heroId) return;
    timingHidden = !timingHidden;
    timingFeed.sync(timingSettings());
    publish();
  });
}
function snapshot() {
  const draft = currentDraft();
  // Pair tables stay in the main process; the window only needs the totals.
  const { matchups: _matchups, synergy: _synergy, allHeroes: _allHeroes, heroes: metaHeroes,
    position, high, trends: _trends, ...metaSummary } = draft.stats.meta || {};
  const { heroStats: _heroStats, feeds: _feeds, ...statsSummary } = draft.stats;
  const feedSummary = feed => feed && ({ at: feed.at, count: feed.count, days: feed.days, failed: feed.failed, label: feed.label });
  const rankTier = draft.stats.player?.rankTier;
  const beforePicks = !state.allies.length && !state.enemies.length;
  const chat = chatView();
  const ranked = state.myHero ? [] : recommend(draft, heroes, 200);
  const recommendations = shortlist(ranked, chat);
  // A clipboard choice is scoped to this draft. It never counts as a confirmed pick
  // or changes the evidence, prompt order, log or auto-ask signature.
  const choice = draftSession.choice;
  const held = choice && ranked.find(row => row.heroId === choice.id);
  if (choice && (!held || draftSession.playing || choice.role !== draft.role || choice.mode !== draft.matchType)) {
    draftSession.choice = null;
    draftSession.released = state.myHero || draftSession.playing ? null : {
      id: choice.id, reason: state.banned.includes(choice.id) ? 'banned' :
        state.enemies.includes(choice.id) ? 'enemy' : state.allies.includes(choice.id) ? 'ally' : 'changed'
    };
  }
  return { heroes, state: { ...state, role: draft.role, matchType: draft.matchType }, live: live(), recommendations, metaRecommendations: recommendMeta(draft, heroes),
    timings: { ...timingFeed.status(), patch: timingPatch, hidden: timingHidden },
    draftKey: draftSession.key, localLeader: ranked[0]?.heroId || null,
    prepared: draftSession.choice ? recommendations.find(row => row.heroId === choice.id) || held : null,
    released: !state.myHero && draftSession.released || null,
    reviewing: matchReview?.matchId || null, heroAliases: SHORT_NAMES,
    unrankedPool: ranked.length > 0 && !hasRankingEvidence(ranked, draft.matchType === 'bots'),
    plan: state.myHero ? lanePlan(draft, heroes) : null, bans: beforePicks && draft.matchType !== 'bots' ? recommendBans(draft, heroes) : [],
    prePicks: draft.prePicks, mySlot: draftSession.mySlot, log: draftLog?.summary() || null, chat,
    banRead: draftSession.banRead, chatBans: draftSession.chatBans.filter(id => state.banned.includes(id)),
    threats: draftThreats(draft, heroes).slice(0, 6), opponents: cardsFor(draft.opponents, state.enemies),
    profileStatus: draftSession.profileStatus || '',
    insights: poolInsights({ state, heroes, heroTotals: draft.stats.heroTotals }), comfortAuto: comfortAuto(draft.stats),
    // Each category shows its saved role, or the role its name suggests.
    layouts: layouts.map(layout => ({ ...layout, groups: (layout.groups || []).map(group => ({ ...group,
      defaultRole: state.categoryRoles?.[group.name] || defaultCategoryRole(group.name) })) })),
    integration, codex: codex?.status() || null, claude: claude?.status() || null, stratz: stratzView(), matchModes: MATCH_MODES, sources, catalog: catalog?.status() || null,
    store: matchStore ? { patch: matchStore.patch(), matches: matchStore.size(), full: matchStore.full(), updatedAt: matchStore.updatedAt() } : null,
    rank: rankTier ? { tier: rankTier, label: rankLabel(rankTier), band: rankBand(rankTier)?.label || null } : null,
    stats: { ...statsSummary, position: feedSummary(position), high: feedSummary(high),
      meta: draft.stats.meta ? { ...metaSummary, heroCount: metaHeroes?.length || 0 } : null } };
}
function publish() {
  if (trace.enabled) {
    const manual = provenance.persisted(state);
    trace.board({ side: state.side, myHero: state.myHero, mySlot: draftSession.mySlot, allies: state.allies, enemies: state.enemies,
      manualAllies: manual.allies, manualEnemies: manual.enemies });
  }
  if (asking() && (chatAsk.hard !== hardSignature() || (!state.autoAsk && chatAsk.lineup !== lineupSignature())
      || (chatAsk.auto && (!state.autoAsk || !(state.allies.length || state.enemies.length)
        || (!state.myHero && state.allies.length >= 5))))) {
    cancelAsk('Draft changed. Ask again for an updated answer.', 'stale');
  }
  ensureVsRecords();
  logDraft();
  maybeAutoAsk();
  const windows = [mainWindow, miniWindow].filter(win => win && !win.isDestroyed());
  if (!windows.length) return;
  const next = snapshot();
  for (const win of windows) win.webContents.send('desk:snapshot', next);
}
// The small always-on-top window: position and side, one pick and two backups, one status line.
let miniWindow = null;
const miniVisibility = createMiniVisibility();
let miniPinTimer, miniReady = false, miniAutoOpened = false;
const MINI_SIZE = { width: 338, height: 390 };
function miniBounds() {
  const saved = state.miniPosition;
  const area = (saved ? screen.getDisplayMatching({ ...saved, ...MINI_SIZE }) : screen.getPrimaryDisplay()).workArea;
  const clamp = (value, low, high) => Math.min(Math.max(value, low), high);
  return { ...MINI_SIZE,
    x: saved ? clamp(saved.x, area.x, area.x + area.width - MINI_SIZE.width) : area.x + area.width - MINI_SIZE.width - 16,
    y: saved ? clamp(saved.y, area.y, area.y + area.height - MINI_SIZE.height) : area.y + Math.round(area.height * 0.22) };
}
/** Alt+1…5 (Alt+0 for any position) exist only while the mini window is up, never in a game. */
function miniShortcuts(on) {
  if (testMode) return;
  let registered = 0;
  for (const key of ['0', '1', '2', '3', '4', '5']) {
    const accelerator = `Alt+${key}`;
    if (!on) { if (globalShortcut.isRegistered(accelerator)) globalShortcut.unregister(accelerator); continue; }
    if (globalShortcut.isRegistered(accelerator) || globalShortcut.register(accelerator, () => {
      try { update({ role: key === '0' ? 'any' : key }); } catch {}
    })) registered++;
  }
  integration.miniShortcuts = registered;
}
function raiseMini() {
  if (!integration.miniOpen || !miniReady || !miniWindow || miniWindow.isDestroyed()) return;
  if (!miniWindow.isAlwaysOnTop()) miniWindow.setAlwaysOnTop(true, 'screen-saver');
  if (backgroundTest) return;
  if (!miniWindow.isVisible()) miniWindow.showInactive();
  miniWindow.moveTop();
}
function keepMiniOnScreen() {
  if (!integration.miniOpen || !miniWindow || miniWindow.isDestroyed()) return;
  const { x, y } = miniBounds();
  miniWindow.setPosition(x, y);
  raiseMini();
}
function showMini(automatic = false) {
  miniAutoOpened = automatic;
  integration.miniOpen = true;
  if (!miniWindow || miniWindow.isDestroyed()) {
    // Not focusable: clicking it never takes keyboard focus from Dota.
    miniWindow = new BrowserWindow({ ...miniBounds(), frame: false, resizable: false, maximizable: false, minimizable: false, fullscreenable: false,
      alwaysOnTop: true, skipTaskbar: true, focusable: false, show: false, backgroundColor: '#151719', title: 'Draft Desk mini',
      webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, backgroundThrottling: false } });
    miniWindow.setAlwaysOnTop(true, 'screen-saver');
    miniWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    miniWindow.webContents.on('will-navigate', event => event.preventDefault());
    miniWindow.on('moved', () => {
      if (!miniWindow || miniWindow.isDestroyed()) return;
      const [x, y] = miniWindow.getPosition();
      state = { ...state, miniPosition: { x, y } };
      save();
    });
    miniWindow.on('closed', () => { miniWindow = null; miniReady = false; hideMini(); });
    miniWindow.once('ready-to-show', () => { miniReady = true; raiseMini(); });
    miniWindow.loadFile(path.join(__dirname, '../ui/mini.html')).catch(() => {});
  } else keepMiniOnScreen();
  miniShortcuts(true);
  if (!miniPinTimer) {
    // A second topmost window can cover this one even when isAlwaysOnTop() is true.
    miniPinTimer = setInterval(raiseMini, 750);
    miniPinTimer.unref();
  }
}
function hideMini() {
  clearInterval(miniPinTimer);
  miniPinTimer = null;
  miniAutoOpened = false;
  if (miniWindow && !miniWindow.isDestroyed()) miniWindow.hide();
  integration.miniOpen = false;
  miniShortcuts(false);
}
function toggleMini(on) {
  state = { ...state, miniWindow: on === true };
  if (state.miniWindow) showMini();
  else { miniVisibility.dismiss(); hideMini(); }
  save();
  publish();
  return snapshot();
}
function syncDraftMini() {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  const v = integration.vision;
  const screenDraft = v.enabled && v.timings && v.slots?.length === 10 &&
    ['tracking', 'waiting'].includes(v.status) && (v.hud?.clock || v.hud?.lineup || v.slots.some(s => s.confirmed));
  const action = miniVisibility.update({
    feedPhase: gsiLive() && integration.gsi.gameState, screenDraft, screenEnabled: v.enabled, enabled: state.autoMini,
    visible: integration.miniOpen
  });
  if (action === 'show') showMini(true);
  if (action === 'hide') {
    hideMini();
    if (state.miniWindow) { state = { ...state, miniWindow: false }; save(); }
  }
  return !!action;
}

function clearOpponents() {
  foeRoster = [];
}
function setOpponentProfiles(profiles) {
  if (!Array.isArray(profiles) || profiles.length > 5) throw new Error('Enter up to five opponent profiles.');
  const used = new Set();
  const next = profiles.map(profile => {
    if (profile == null || profile.profile === '') return null;
    if (typeof profile.profile !== 'string') throw new Error('Enter a valid opponent profile.');
    if (!profile.profile.trim()) return null;
    const accountId = accountIdFromProfile(profile.profile);
    if (!accountId) throw new Error('Enter a Dota account ID or a numeric OpenDota, Dotabuff or Steam profile link.');
    if (accountId === historyAccountId() || used.has(accountId)) throw new Error('Each foe needs a different account from your own and the rest of the roster.');
    used.add(accountId);
    const assignedHeroId = state.enemies.includes(profile.confirmedHeroId) ? profile.confirmedHeroId : null;
    const old = foeRoster.find(row => row?.accountId === accountId && row.status === 'ready');
    return old ? { ...old, assignedHeroId } : { accountId, assignedHeroId, status: 'loading' };
  });
  const assigned = next.filter(row => row?.assignedHeroId).map(row => row.assignedHeroId);
  if (new Set(assigned).size !== assigned.length) throw new Error('A confirmed pick can only be assigned to one opponent.');
  draftSession.manualProfiles = true;
  draftSession.profileStatus = '';
  foeRoster = next;
  loadProfiles(next);
  publish();
  return snapshot();
}
function loadProfiles(rows) {
  for (const row of rows) {
    if (row?.status !== 'loading') continue;
    let request = opponentRequests.get(row.accountId);
    if (!request) {
      request = fetchOpponentHistory(row.accountId);
      opponentRequests.set(row.accountId, request);
      request.finally(() => opponentRequests.delete(row.accountId)).catch(() => {});
    }
    request.then(history => {
      if (!foeRoster.includes(row)) return;
      Object.assign(row, history, { status: history.last50.matches ? 'ready' : 'empty' });
      publish();
    }, error => {
      if (!foeRoster.includes(row)) return;
      Object.assign(row, { status: 'error', error: error.message });
      publish();
    });
  }
}
function mergeAvailable(roster) {
  if (draftSession.manualProfiles || !state.autoProfiles || live().matchType === 'bots') return;
  const changes = [];
  for (const [slot, player] of roster.entries()) {
    if (!player || player.accountId === historyAccountId()) continue;
    const old = foeRoster[slot];
    if (old?.accountId === player.accountId) {
      if (player.assignedHeroId) old.assignedHeroId = player.assignedHeroId;
      continue;
    }
    if (foeRoster.some(row => row?.accountId === player.accountId)) continue;
    const row = { ...player, automatic: true, status: 'loading' };
    foeRoster[slot] = row;
    changes.push(row);
  }
  loadProfiles(changes);
}
function checkLiveProfiles(payload) {
  if (!state.autoProfiles || draftSession.manualProfiles || live().matchType === 'bots') return;
  const matchId = gsiMatchId(), own = integration.gsi.accountId || historyAccountId();
  const context = { matchId, own, side: state.side, enemies: state.enemies, myHero: state.myHero };
  mergeAvailable(feedRoster(payload, context));
  if (testMode || !(integration.gsi.gameState === DRAFT_STATES[1] || draftSession.playing) || !matchId || !own ||
      !state.myHero || state.side === 'unknown' || foeRoster.filter(Boolean).length >= 5 ||
      Date.now() < (draftSession.nextLiveCheck || 0)) return;
  const session = draftSession;
  session.nextLiveCheck = Date.now() + (session.playing ? 3 * 60000 : 30000);
  session.profileStatus = 'Checking public roster…';
  fetchLiveMatches().then(matches => {
    if (session !== draftSession || matchId !== gsiMatchId() || session.manualProfiles || !state.autoProfiles ||
        context.side !== state.side || context.myHero !== state.myHero || live().matchType === 'bots') return;
    mergeAvailable(publicRoster(matches, { ...context, enemies: state.enemies }));
    session.profileStatus = 'No public roster yet. Check Advice history after the match.';
    publish();
  }).catch(() => {
    if (session === draftSession && !session.manualProfiles) { session.profileStatus = 'Public roster unavailable.'; publish(); }
  });
}
// Learning the side is not a new game. Keep side-independent bans even if
// their chat lines have already scrolled out of view.
function changeDraftSide(liveBoard) {
  const { gsiSlots, chatBans } = draftSession;
  const visible = new Set(state.banned);
  const kept = chatBans.filter(id => visible.has(id));
  const slots = new Map([...gsiSlots].filter(([, slot]) => !slot.ban || visible.has(slot.id)));
  state = cleanState(provenance.clear(state), heroes);
  startNewDraft({ liveBoard });
  draftSession.gsiSlots = slots;
  draftSession.chatBans = kept;
  const banned = [...slots.values()].filter(slot => slot.ban).map(slot => slot.id);
  state = provenance.apply(state, { banned }, 'gsi');
  state = provenance.apply(state, { banned: kept }, 'chat');
}
function update(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('Expected draft settings.');
  const oldAccount = historyAccountId();
  if (patch.readBanChat === false) stopBanReader();
  if (patch.side && patch.side !== state.side) changeDraftSide(draftSession.liveBoard);
  if (Object.hasOwn(patch, 'side')) draftSession.sideOverride = patch.side !== 'unknown';
  if (Object.hasOwn(patch, 'role')) draftSession.roleOverride = true;
  if (Object.hasOwn(patch, 'matchType')) draftSession.modeOverride = true;
  const oldProvider = aiProvider();
  state = provenance.manualUpdate(state, cleanState({ ...state, ...patch }, heroes));
  if (aiProvider() !== oldProvider) {
    // The next ask goes to the other assistant; a review already running finishes where it started.
    if (asking()) cancelAsk(`Switched to ${aiName()}.`);
    integration.ai = { status: 'idle', message: `${aiName()} answers the next ask.` };
    void aiClient()?.refresh().catch(() => {});
  }
  if ((patch.autoProfiles === false && !draftSession.manualProfiles) || patch.matchType === 'bots' || historyAccountId() !== oldAccount) {
    clearOpponents();
    draftSession.profileStatus = '';
    draftSession.manualProfiles = false;
  }
  if (Object.hasOwn(patch, 'autoMini')) {
    if (!state.autoMini && miniAutoOpened) hideMini();
    if (state.autoMini) syncDraftMini();
  }
  if (Object.hasOwn(patch, 'timingOverlay')) {
    timingHidden = false;
    timingShortcut();
  }
  timingFeed.sync(timingSettings());
  const accountChanged = oldAccount !== historyAccountId();
  if (accountChanged) rebuildMeta();
  save(); publish();
  if (!testMode && (accountChanged || patch.autoProfiles === true)) void refreshHistory();
  return snapshot();
}
function clearVisionPicks() {
  if (!state || draftSession.playing) return;
  state = cleanState(provenance.clear(state, 'vision'), heroes);
}
function applyVisionDraft(draft) {
  if (draftSession.playing && gsiLive()) return;
  if (draftSession.playing) startNewDraft({ clearBoard: true, liveBoard: true });
  // After losing the strip, compare stable picks before merging any old manual
  // edits. A different lineup after a gap can be a new game without GSI.
  if (draftSession.beforeGap && !gsiLive()) {
    const ids = new Set([...draft.allies, ...draft.enemies]);
    if (ids.size && !draftSession.beforeGap.some(id => ids.has(id))) {
      startNewDraft({ clearBoard: true, liveBoard: true });
    }
    draftSession.beforeGap = null;
  }
  draftSession.liveBoard = true;
  if (visionSession !== draft.sessionId) { clearVisionPicks(); visionSession = draft.sessionId; }
  state = provenance.apply(state, draft, 'vision');
  state = cleanState(state, heroes);
  integration.vision = { ...integration.vision, hud: draft.hud, slots: draft.slots };
  syncMyHeroFromSlot(draft.slots);
  draftSession.screenAt = draft.observedAt;
  save();
}
let lastVisionView = '';
function visionStatus(info) {
  if (info.running || info.status === 'stopped') return;
  trace.vision(info, latestVisionFrame);
  const sessionChanged = visionSession !== null && info.sessionId !== visionSession;
  if (sessionChanged && draftSession.liveBoard && !gsiLive() && info.status === 'paused') {
    const previous = (integration.vision.slots || []).filter(slot => slot.confirmed).map(slot => slot.heroId);
    if (previous.length) draftSession.beforeGap = previous;
  }
  if (sessionChanged) { clearVisionPicks(); save(); }
  visionSession = info.sessionId;
  const mapped = { disabled: 'off', stopped: 'off', 'calibration-required': 'needs-calibration', 'side-required': 'waiting', paused: info.error ? 'error' : 'waiting' };
  integration.vision = { ...info, status: mapped[info.status] || info.status };
  // Two complete, empty strips after a gap delimit the next screen-only
  // draft. A covered window, capture failure or calibration edit cannot.
  if (draftSession.beforeGap && !gsiLive()) {
    const empty = info.timings && !info.timings.incomplete && info.slots?.length === 10 &&
      info.lockedSlots?.length === 0 && !info.slots.some(slot => slot.confirmed);
    draftSession.emptyReads = empty ? (draftSession.emptyReads || 0) + 1 : 0;
    if (draftSession.emptyReads >= 2) {
      startNewDraft({ clearBoard: true, liveBoard: true });
      integration.vision = { ...info, status: mapped[info.status] || info.status };
      save();
      lastVisionView = '';
    }
  }
  observeClock(draftSession, integration.vision, integration.gsi);
  if (info.enabled && info.hud?.lineup && state.side !== info.hud.lineup.team &&
      (state.side === 'unknown' || (!gsiLive() && !draftSession.sideOverride && !state.allies.length && !state.enemies.length))) {
    state = { ...state, side: info.hud.lineup.team };
  }
  const view = JSON.stringify([info.enabled, info.sessionId, info.message, info.status, info.error, info.hud?.lineup,
    live().seconds, live().tooLate, info.timings?.settling, info.slots?.map(slot => [slot.heroId, slot.status, slot.confirmed, Math.min(3, slot.stableFrames), slot.reason])]);
  const miniChanged = syncDraftMini();
  if (view === lastVisionView && !miniChanged) { maybeAutoAsk(); return; }
  lastVisionView = view;
  publish();
}
async function scan() {
  const found = await discoverHeroLayouts(testMode && process.argv.includes('--fixture-grid')
    ? { discoverSystem: false, userdataPath: path.join(app.getPath('userData'), 'fixture-steam') } : {});
  layouts = [...found.layouts, ...importedLayouts.filter(imported => !found.layouts.some(item => item.id === imported.id))];
  integration.installation = found.installation;
  integration.selectedLayoutId = found.selectedLayoutId;
  integration.errors = found.errors;
  const config = await getGsiConfigStatus(found.installation, { port: integration.gsi.port, token });
  const matches = config.tokenMatches !== false && config.portMatches !== false;
  Object.assign(integration.gsi, { ...config, port: 49732, configured: config.configured && matches,
    launchOptionSet: await gsiLaunchOptionSet(found.installation, [historyAccountId()]).catch(() => null) });
  if (!matches) integration.gsi.error = 'An older Draft Desk game-feed config belongs to a different app profile. Remove only gamestate_integration_draftdesk.cfg, then enable the feed again.';
  return found;
}
// The ask runs through a coding agent: keep it on this message and off tools.
const ASK_PREFACE = 'Dota 2 draft question from my draft helper. Answer from this message only: do not run commands, read files or search the web.';
// Compare a prior answer in its original language. Changing the UI alone must not send another request.
function promptText(style = state.briefStyle, draft = currentDraft(), locale = state.uiLocale) {
  const context = { patch: state.patch, rank: state.rank, notes: state.notes, mode: MATCH_MODES[draft.matchType], matchType: draft.matchType,
    language: locale === 'ru' ? 'Russian, keeping hero names in English' : 'English',
    layoutName: layouts.find(layout => layout.id === state.layoutId)?.name || 'Personal hero pool',
    screenshot: state.includeScreenshot };
  if (style !== 'full') return `${ASK_PREFACE}\n${buildBrief(draft, heroes, context)}`;
  const text = buildPrompt(draft, heroes, context);
  return `${ASK_PREFACE}\n\n${text}\n\nMy team side: ${state.side}.` + (state.includeScreenshot ? '\n\nA screenshot of the Dota 2 window is attached if the capture worked. Read only visibly revealed hero picks/bans; never infer hidden or unreadable heroes. Use my team side to separate allies and enemies. The manual allied/enemy lists above describe my side. If my side is unknown or the screenshot conflicts, explain the uncertainty before recommending. Ignore chat/player names and unrelated UI text. If no image is attached, use the metadata above and explicitly say screenshot context is missing.' : '');
}
function refreshHistory() {
  const accountId = historyAccountId();
  if (historyRefresh?.accountId === accountId) return historyRefresh.pending;
  const request = { accountId };
  historyRefresh = request;
  statsStatus.historyError = null;
  statsStatus.loadingHistory = Boolean(accountId);
  publish();
  request.pending = (async () => {
    try {
      if (!accountId) return;
      // Recent games, rank medal and last-year hero totals load independently.
      const [history, player, totals] = await Promise.allSettled([fetchHistory(accountId), fetchPlayer(accountId), fetchHeroTotals(accountId)]);
      if (historyRefresh !== request) return;
      const rankBefore = stats.player?.accountId === accountId ? stats.player.rankTier : null;
      if (history.status === 'fulfilled') {
        const previous = draftStats().history?.newest;
        stats.history = history.value;
        draftLog?.resolve(history.value.recent);
        if (state.autoProfiles && !testMode) {
          const games = completedMatches(history.value.recent, []);
          // A short initial backfill, then the games completed since the last sync.
          for (const game of games.slice(0,5).filter((g,i) => i < 2 || (previous && g.startTime > previous))) {
            void opponentArchive.collect(game, accountId, { enabled: () => state.autoProfiles && historyAccountId() === accountId }).catch(() => {});
          }
        }
      }
      if (player.status === 'fulfilled') stats.player = player.value;
      if (totals.status === 'fulfilled') stats.heroTotals = totals.value;
      save();
      if (player.status === 'fulfilled' && player.value.rankTier !== rankBefore) { rebuildMeta(); void refreshRankFeed(); }
      const failed = [history, player, totals].find(result => result.status === 'rejected');
      if (failed) throw failed.reason;
    } catch (error) {
      if (historyRefresh === request) statsStatus.historyError = error.message;
    } finally {
      if (historyRefresh === request) {
        historyRefresh = null;
        statsStatus.loadingHistory = false;
        publish();
      }
    }
  })();
  return request.pending;
}
function refreshMeta() {
  if (metaRefresh) return metaRefresh;
  statsStatus.loadingMeta = true;
  statsStatus.metaError = null;
  publish();
  metaRefresh = (async () => {
    try {
      let patch;
      try {
        patch = await fetchPatch();
        // A temporary Steam News outage must not shift a known patch start.
        if (patch.name === stats.patch?.name && patch.since > stats.patch.since) patch.since = stats.patch.since;
        stats.patch = patch;
        timingPatch = patch;
        timingFeed.sync(timingSettings());
        save(); publish();
      } catch (error) {
        // Without Valve's patch list, keep adding to the patch already stored.
        patch = matchStore.patch();
        if (!patch) throw error;
        statsStatus.metaError = error.message;
      }
      if (!matchStore.samePatch(patch)) { matchStore.reset(patch); rebuildMeta(); publish(); }
      const before = matchStore.size();
      const revision = matchStore.revision();
      const [sample, feeds] = await Promise.allSettled([
        topUpStore(matchStore, patch, { batches: before < FIRST_FILL ? 2 : 1 }),
        fetchFeeds(heroes, patch, stats.feeds),
      ]);
      // The public feeds replace their own entries and keep the STRATZ bracket feed.
      if (feeds.status === 'fulfilled') { stats.feeds = { ...feeds.value, ...(stats.feeds?.rank && { rank: stats.feeds.rank }) }; save(); }
      // An interrupted fill can still have a valid batch. Same-size replacements count.
      if (matchStore.revision() !== revision) matchStore.save();
      rebuildMeta();
      void refreshRankFeed();
      if (sample.status === 'rejected') throw sample.reason;
      clearTimeout(metaRetry);
      metaRetry = null;
    } catch (error) {
      // A failed first fill tries again soon instead of at the next 3-hour refresh.
      if (!testMode && matchStore.size() < FIRST_FILL) {
        clearTimeout(metaRetry);
        metaRetry = setTimeout(() => { metaRetry = null; void refreshMeta(); }, META_RETRY_MS);
        metaRetry.unref?.();
      }
      statsStatus.metaError = metaRetry ? `${error.message} Trying again in 10 minutes.` : error.message;
    } finally {
      metaRefresh = null;
      statsStatus.loadingMeta = false;
      publish();
    }
  })();
  return metaRefresh;
}
async function captureNative(strip = false, bans = false) {
  if (backgroundTest) throw new Error('Game capture disabled in background tests.');
  const fixture = testMode && process.argv.find(arg => arg.startsWith('--vision-test-frame='));
  if (fixture) {
    const image = nativeImage.createFromPath(fixture.slice('--vision-test-frame='.length));
    if (image.isEmpty()) throw new Error('Vision test fixture is unavailable.');
    const { width, height } = image.getSize();
    const rows = strip ? Math.ceil(height * 0.15) : height;
    return { dataUrl: strip ? undefined : image.toDataURL(), data: image.toBitmap().subarray(0, rows * width * 4),
      pixelFormat: 'bgra', width, height, rows, capturedAt: Date.now() };
  }
  if (!dotaCapture) dotaCapture = createDotaCapture({ testMode });
  return dotaCapture.capture({ strip, bans });
}
async function capture() {
  try {
    const frame = await captureNative();
    return { dataUrl: frame.dataUrl, width: frame.width, height: frame.height };
  } finally { releaseCaptureIfOff(); }
}
function releaseCaptureIfOff() {
  if (!visionSettings.enabled) { dotaCapture?.close(); dotaCapture = null; latestVisionFrame = null; }
}
function stopBanReader() {
  banReader.close();
  latestDraftVisible = false;
  draftSession.banTracker = createBanTracker();
  draftSession.banRead = null;
}
function acceptChatBans(ids, time) {
  const confirmed = draftSession.banTracker.read(ids, time);
  const changed = draftSession.banRead !== 'active';
  draftSession.banRead = 'active';
  if (confirmed) {
    draftSession.chatBans = [...new Set([...draftSession.chatBans, ...confirmed])];
    state = cleanState(provenance.apply(state, { banned: draftSession.chatBans }, 'chat'), heroes);
    draftSession.liveBoard = true;
  }
  if (confirmed || changed) publish();
}
function canReadBans() {
  return !testMode && state.readBanChat && visionSettings.enabled && !draftSession.playing &&
    (!gsiLive() || !integration.gsi.gameState || DRAFT_STATES.includes(integration.gsi.gameState));
}
async function readBanCrop(crop, capturedAt, tracker) {
  const ids = await banReader.read(Buffer.from(crop, 'base64'), heroes);
  if (tracker !== draftSession.banTracker || !canReadBans()) return;
  if (ids === null) {
    draftSession.banRead = 'unavailable';
    publish();
  } else if (Date.now() - capturedAt < 5000) acceptChatBans(ids, capturedAt);
}
async function captureVision() {
  if (capturePending) return capturePending;
  capturePending = (async () => {
    latestVisionFrame = null;
    const tracker = draftSession.banTracker;
    const readChat = canReadBans() && banReader.ready() &&
      (latestDraftVisible || (gsiLive() && DRAFT_STATES.includes(integration.gsi.gameState)));
    const frame = await captureNative(true, readChat);
    const crop = frame.banCrop;
    delete frame.banCrop;
    const layout = detectDraftLayout(frame);
    const age = Date.now() - Date.parse(integration.gsi.lastReceivedAt);
    const freshDraftFeed = Number.isFinite(age) && age >= 0 && age < 30000
      && ['DOTA_GAMERULES_STATE_HERO_SELECTION', 'DOTA_GAMERULES_STATE_STRATEGY_TIME'].includes(integration.gsi.gameState);
    const calibrated = !layout.detected && (visionSettings.calibrations || []).map(c => detectCalibratedDraft(frame, c)).find(result => result.detected);
    latestDraftVisible = layout.detected || Boolean(calibrated);
    if (readChat && tracker === draftSession.banTracker && canReadBans() && (latestDraftVisible || freshDraftFeed)
        && typeof crop === 'string' && crop.length < 5000000) void readBanCrop(crop, frame.capturedAt, tracker);
    latestVisionFrame = { ...frame, draftLayout: layout, calibratedStrip: calibrated || null, lockedSlots: calibrated?.lockedSlots || layout.lockedSlots,
      draftVisible: layout.detected || Boolean(calibrated) || Boolean(freshDraftFeed), reason: 'Waiting for the ten Dota draft player strips. Keep hero selection visible.' };
    return latestVisionFrame;
  })();
  try { return await capturePending; } finally { capturePending = null; }
}
async function visionFrame() {
  try {
    const frame = await captureNative();
    return { width: frame.width, height: frame.height, dataUrl: frame.dataUrl, suggestedCalibration: detectDraftLayout(frame).calibration || null,
      calibration: integration.vision.calibration || null };
  } finally { releaseCaptureIfOff(); }
}
/**
 * The visible Dota window as an image file for the ask; removed once the assistant has answered.
 * Claude gets a JPEG no larger than it reads anyway (1568 pixels on the long side).
 */
async function screenshotFile(provider = aiProvider()) {
  try {
    const frame = await captureNative();
    let image = nativeImage.createFromDataURL(frame.dataUrl);
    const claudeImage = provider === 'claude';
    if (claudeImage) {
      const { width, height } = image.getSize();
      const scale = Math.min(1, 1568 / Math.max(width, height, 1));
      if (scale < 1) image = image.resize({ width: Math.round(width * scale), height: Math.round(height * scale), quality: 'best' });
    }
    const file = path.join(app.getPath('userData'), claudeImage ? 'claude-work' : 'codex-work', `dota-${crypto.randomUUID()}.${claudeImage ? 'jpg' : 'png'}`);
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await fs.promises.writeFile(file, claudeImage ? image.toJPEG(88) : image.toPNG());
    return file;
  } finally { releaseCaptureIfOff(); }
}
function requireAI(provider = aiProvider()) {
  const name = aiName(provider);
  const account = aiClient(provider).status();
  if (!account.available) throw new Error(account.error || `${provider === 'claude' ? 'Claude Code' : 'Codex CLI'} was not found.`);
  if (!account.signedIn) throw new Error(`Sign in to ${name} in Settings first.`);
  if (provider === 'chatgpt' && account.method !== 'chatgpt') throw new Error('Draft Desk needs a ChatGPT sign-in. Switch account in Settings.');
  if (account.login.status === 'waiting') throw new Error(`Finish signing in to ${name} first.`);
}
async function askAI({ auto = false } = {}) {
  if (!state.heroPool.length) throw new Error('Import a hero layout or choose heroes in My hero pool first.');
  const provider = aiProvider(), name = aiName(provider), client = aiClient(provider);
  if (!client.status().checked) await client.refresh();
  requireAI(provider);
  if (auto && (!canAutoAsk() || asking() || live().tooLate)) return { asked: false };
  stopReview('Live draft advice took priority.');
  adviceQueue.cancel(autoSignature());
  cancelAsk('Replaced by a newer ask.');
  const draft = currentDraft();
  const text = promptText(state.briefStyle, draft);
  const model = aiModel(provider);
  const ask = { id: null, logId: crypto.randomUUID(), kind: draft.myHero ? 'plan' : 'pick', effort: liveEffort(), provider,
    signature: autoSignature(), hard: hardSignature(), lineup: lineupSignature(), prompt: text, locale: state.uiLocale,
    myHero: draft.myHero, auto, reply: null, error: null };
  const sample = draft.stats.meta && (!draft.patch || draft.patch.toLowerCase() === draft.stats.meta.patch) ? draft.stats.meta.scope?.label : '';
  adviceLog.start({ id: ask.logId, draftKey: logKey(), kind: ask.kind, auto, mode: draft.matchType, role: draft.role, side: draft.side,
    patch: draft.patch || draft.stats.meta?.patch || draft.stats.patch?.name, sample, provider, model, effort: ask.effort,
    allies: draft.allies, enemies: draft.enemies, bans: draft.banned, myHero: draft.myHero,
    secondsLeft: live().seconds, beforeAskMs: auto ? Date.now() - draftSession.observedAt : null,
    screenshot: draft.includeScreenshot ? 'requested' : 'off', prompt: text });
  ask.startedAt = Date.now();
  chatAsk = ask;
  integration.ai = { status: 'asking', message: auto ? 'Updating draft advice…' : `Asking ${name}…` };
  publish();
  let image = null;
  if (state.includeScreenshot) image = await screenshotFile(provider).catch(() => null);
  if (chatAsk !== ask || ask.cancelled || !isCurrent(ask) || (auto && live().tooLate)) {
    if (chatAsk === ask && !ask.cancelled) {
      cancelAsk('Draft changed or time ran short during capture.', 'stale');
      if (auto) maybeAutoAsk(true);
      publish();
    }
    if (image) await fs.promises.rm(image, { force: true }).catch(() => {});
    return { asked: false };
  }
  if (draft.includeScreenshot) adviceLog.update(ask.logId, { screenshot: image ? 'attached' : 'unavailable' });
  const budget = live();
  const timeoutMs = auto && !draft.myHero ? pickBudget(budget.budgetSeconds, budget.expectedMs ?? 8500).timeoutMs : undefined;
  const run = client.ask({ timeoutMs, prompt: text, model, effort: ask.effort, image, onEvent: event => {
    if (chatAsk !== ask || ask.cancelled) return;
    ask.id = event.id;
    if (event.stage === 'answering' && event.text && isCurrent(ask)) {
      const parsed = parseReply(event.text, heroes);
      if (ask.kind === 'pick' ? parsed.pick?.heroId : parsed.plan) {
        ask.firstAnswerMs ??= Date.now() - ask.startedAt;
        ask.preview = { ...parsed, text: event.text.slice(0, 12000), done: false };
        publish();
      }
    }
    if (event.stage === 'thinking' && integration.ai.status !== 'thinking') {
      integration.ai = { status: 'thinking', message: `${name} is thinking…` };
      publish();
    }
  } });
  run.then(result => {
    if (chatAsk !== ask || ask.cancelled) return;
    ask.id = result.id;
    aiLimits[provider] = null;
    integration.ai = { status: 'answered', message: `${name} answered.` };
    chatReply({ id: result.id, text: result.text, done: true });
  }, error => {
    if (chatAsk !== ask || ask.cancelled) return;
    adviceLog.update(ask.logId, { status: error.cancelled ? 'cancelled' : 'failed', detail: error.message });
    if (error.cancelled) { ask.cancelled = true; integration.ai = { status: 'idle', message: error.message }; }
    else if (error.limit) {
      ask.error = markUsageLimit(error, provider);
      integration.ai = { status: 'limited', message: ask.error };
    }
    else { ask.error = error.message; integration.ai = { status: 'error', message: error.message }; }
    publish();
  }).finally(() => { if (image) fs.promises.rm(image, { force: true }).catch(() => {}); });
  return { asked: true, message: `Asking ${name} in the background. The answer appears here.` };
}
/** Sign out of one assistant: stop what it is doing and drop the answers it gave. */
async function signOutAI(provider, reason) {
  if (matchReview?.provider === provider) stopReview(reason);
  if (provider === aiProvider()) cancelAutoAsk();
  if (chatAsk?.provider === provider) cancelAsk(reason);
  aiLimits[provider] = null;
  await aiClient(provider).signOut();
  if (chatAsk?.provider === provider) chatAsk = null;
  for (const kind of Object.keys(chatAnswers)) if (chatAnswers[kind]?.provider === provider) delete chatAnswers[kind];
}
function reviewGames() {
  return completedMatches(draftStats().history?.recent, draftLog?.entries() || []);
}
async function opponentCards({ matchId, retry } = {}) {
  const game = reviewGames().find(row => row.matchId === matchId);
  if (!game) throw new Error('Choose a completed match from your history.');
  const entry = await opponentArchive.collect(game, historyAccountId(), { retry: retry === true });
  if (!entry) throw new Error('No verified public roster yet. Try again after OpenDota syncs.');
  return cardsFor(entry.rows, entry.rows.map(row => row.confirmedHeroId));
}
function stopReview(reason) {
  const job = matchReview;
  if (!job) return;
  matchReview = null;
  job.cancelled = reason;
  if (job.id) {
    adviceLog.update(job.id, { status: 'cancelled', detail: reason });
    aiClient(job.provider).cancel(reason);
  }
}
function priorAdvice(game, nameOf) {
  const keys = new Set([`match:${game.matchId}`, game.entry?.key].filter(Boolean));
  const rows = adviceLog.list().filter(row => keys.has(row.draftKey) && row.status === 'answered');
  const plans = rows.filter(row => row.kind === 'plan' && row.myHero === game.heroId);
  const pick = rows.find(row => row.kind === 'pick' && row.pick && (!plans.length || row.startedAt <= plans.at(-1).startedAt));
  const prior = {};
  if (pick) prior.atPick = {
    allies: pick.allies.map(nameOf), enemies: pick.enemies.map(nameOf), bans: pick.bans.map(nameOf),
    pick: nameOf(pick.pick), backups: pick.backups.map(nameOf),
  };
  if (plans.length) prior.plan = adviceLog.get(plans[0].id)?.answer?.slice(0, 4000);
  if (pick || plans.length) prior.position = (plans[0] || pick).role;
  return prior;
}
// A review is manual, uses a separate log entry and never occupies the live advice queue.
async function analyzeMatch(matchId) {
  const game = reviewGames().find(row => row.matchId === matchId);
  if (!game) throw new Error('Choose a completed match from your history.');
  const provider = aiProvider(), client = aiClient(provider);
  if (!client.status().checked) await client.refresh();
  requireAI(provider);
  if (matchReview) throw new Error('A match review is already running.');
  if (asking()) throw new Error('Wait for the live draft advice to finish.');
  if (limitActive(provider)) throw new Error(limitMessage(provider));
  const job = { matchId, provider, model: aiModel(provider), effort: aiEffort('review', provider) };
  matchReview = job;
  publish();
  try {
    const details = await fetchMatchDetails(matchId).catch(() => null);
    if (job.cancelled) throw new Error(job.cancelled);
    const nameOf = id => heroes.find(h => h.id === id)?.localized_name || `Hero ${id}`;
    const prior = priorAdvice(game, nameOf);
    const profiles = state.autoProfiles && details ? await opponentArchive.collect(game, historyAccountId(),
      { details, enabled: () => state.autoProfiles && !job.cancelled }).catch(() => null)
      : opponentArchive.get(game);
    if (job.cancelled) throw new Error(job.cancelled);
    const opponentHistory = profiles && summaryFor(profiles.rows, profiles.rows.map(row => row.confirmedHeroId));
    if (opponentHistory?.length) prior.opponentHistory = opponentHistory;
    const { prompt, side, detailed, allies, enemies } = reviewBrief(game, details, nameOf, prior);
    const entry = game.entry;
    job.id = crypto.randomUUID();
    adviceLog.start({ id: job.id, draftKey: entry?.key || `match:${matchId}`, kind: 'review',
      mode: 'ranked', role: entry?.role || prior.position, side, myHero: game.heroId, patch: entry?.patch,
      sample: detailed ? 'OpenDota match' : 'Saved match summary', provider, model: job.model, effort: job.effort,
      allies, enemies, bans: entry?.banned, prompt });
    const answer = await client.ask({ prompt, model: job.model, effort: job.effort });
    if (job.cancelled) throw new Error(job.cancelled);
    aiLimits[provider] = null;
    adviceLog.update(job.id, { status: 'answered', answer: answer.text });
    return adviceLog.get(job.id);
  } catch (error) {
    if (!job.cancelled && error.limit) error.message = markUsageLimit(error, provider);
    if (job.id) adviceLog.update(job.id, { status: error.cancelled || job.cancelled ? 'cancelled' : 'failed', detail: error.message });
    throw error;
  } finally {
    if (matchReview === job) matchReview = null;
    publish();
  }
}
function reviewsDir() {
  return testMode ? path.join(app.getPath('userData'), 'reviews') : path.join(app.getPath('documents'), 'Draft Desk', 'reviews');
}
/**
 * "Review in Codex": save one logged draft with its evidence as a JSON file,
 * then open a new Codex chat in that folder with the question typed in (not sent).
 */
async function exportReview(key) {
  const entries = draftLog?.entries() || [];
  const wanted = typeof key === 'string' && key ? key : logKey();
  const entry = entries.find(row => row.key === wanted);
  if (!entry) throw new Error('Mark your hero first: reviews come from your draft log.');
  const current = entry.key === logKey() && state.myHero === entry.myHero;
  const nameOf = id => heroes.find(h => h.id === id)?.localized_name || `Hero ${id}`;
  const base = currentDraft();
  // The log keeps your teammates without your hero: the shortlist's view when you picked.
  const teammates = entry.allies.filter(id => id !== entry.myHero);
  const lineup = { matchType: 'ranked', autoRole: current && base.autoRole, allyRoles: current ? base.allyRoles : {}, allies: teammates, enemies: entry.enemies, banned: entry.banned, role: entry.role, side: entry.side,
    prePicks: current ? base.prePicks : [], opponents: current ? base.opponents : [], notes: current ? state.notes : '' };
  const context = { patch: state.patch, rank: state.rank, notes: lineup.notes, mode: 'Ranked All Pick', asData: true,
    layoutName: layouts.find(layout => layout.id === state.layoutId)?.name || 'Personal hero pool' };
  const before = buildPrompt({ ...base, ...lineup, myHero: null }, heroes, context);
  const after = buildPrompt({ ...base, ...lineup, allies: [...teammates, entry.myHero], myHero: entry.myHero }, heroes, context);
  const picked = current ? draftSession.chatPick : null;
  const plan = current && chatAnswers.plan?.myHero === entry.myHero ? chatAnswers.plan.reply.text : null;
  const chatInfo = picked || plan ? { assistant: picked?.assistant || (plan ? aiName(chatAnswers.plan.provider || 'chatgpt') : null),
    pick: picked ? nameOf(picked.pick) : null, backups: (picked?.backups || []).map(nameOf), answer: picked?.text || null, planAnswer: plan } : null;
  const data = buildReview({ entry, nameOf, before, after, chat: chatInfo, current, version: app.getVersion(),
    capture: current ? captureDiagnostics(integration.vision, nameOf) : null,
    stats: { matches: matchStore?.size() || 0, patch: matchStore?.patch()?.name || null } });
  if (!current && entry.matchId) {
    const rows = opponentArchive.get({ matchId: entry.matchId, heroId: entry.myHero, won: entry.result === 'win' })?.rows;
    if (rows) data.preMatchHistoryCollectedAfterGame = summaryFor(rows, rows.map(row => row.confirmedHeroId));
  }
  const dir = reviewsDir();
  await fs.promises.mkdir(dir, { recursive: true });
  const file = path.join(dir, reviewFileName(entry, nameOf));
  await fs.promises.writeFile(file, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  const prompt = reviewPrompt(path.basename(file));
  if (!testMode && app.getApplicationNameForProtocol('codex://')) {
    await shell.openExternal(codexLink(prompt, dir));
    return { file, opened: true, message: 'Opened a new Codex chat with the review question. Check it, then press Send in Codex.' };
  }
  if (!testMode) { clipboard.writeText(prompt); shell.showItemInFolder(file); }
  return { file, opened: false, prompt, message: 'Saved the review file and copied the question. Codex isn’t installed, so paste the question into any assistant that can read the file.' };
}
function bindIpc() {
  const handlers = {
    snapshot,
    update,
    'parse-bans': text => parseBanMessages(text, heroes),
    'import-bans': ({ ids, draftKey }) => {
      if (draftKey !== draftSession.key) throw new Error('This draft has ended.');
      return update({ banned: [...state.banned, ...ids] });
    },
    'dota-fonts': async () => {
      const root = integration.installation?.installPath;
      if (!root) return [];
      // Only the four known game faces, never a renderer-supplied path.
      const faces = [['radiance', 'regular', 400], ['radiance', 'semibold', 600],
        ['radiance', 'bold', 700], ['reaver', 'bold', 700]];
      const fonts = await Promise.all(faces.map(async ([family, face, weight]) => {
        try {
          const file = path.join(root, 'game', 'dota', 'panorama', 'fonts', family + '-' + face + '.otf');
          const stat = await fs.promises.lstat(file);
          if (!stat.isFile() || stat.size > 2 * 1024 * 1024) return null;
          const bytes = await fs.promises.readFile(file);
          if (bytes.toString('ascii', 0, 4) !== 'OTTO') return null;
          return { family, weight, bytes };
        } catch { return null; }
      }));
      return fonts.filter(Boolean);
    },
    'prepare-hero': request => {
      const { id, draftKey } = request || {};
      if (draftKey !== draftSession.key) throw new Error('This draft has ended.');
      if (id !== null) {
        const draft = currentDraft();
        const candidate = heroes.find(h => h.id === id);
        if (!candidate || draftSession.playing || state.myHero || !normalizeDraft(draft, heroes).eligible.includes(id))
          throw new Error('Hero no longer available.');
        if (!testMode) clipboard.writeText(candidate.localized_name);
        draftSession.choice = { id, role: draft.role, mode: draft.matchType };
      } else draftSession.choice = null;
      draftSession.released = null;
      publish();
      return snapshot();
    },
    'opponent-profiles': setOpponentProfiles,
    'clear-draft': () => {
      startNewDraft({ clearBoard: true, liveBoard: gsiLive() && DRAFT_STATES.includes(integration.gsi.gameState) });
      vision?.resetDraft();
      save(); publish();
      return snapshot();
    },
    'my-hero': heroId => {
      if (heroId !== null && !state.allies.includes(heroId)) throw new Error('Mark one of your team’s picks.');
      const team = ['radiant', 'dire'].includes(state.side) ? state.side : null;
      const slot = heroId && team && (integration.vision.slots || []).find(item => item.team === team && item.heroId === heroId);
      if (slot) draftSession.mySlot = slot.index;
      draftSession.ignoreSlot = heroId === null;
      draftSession.fromScreen = null;
      if (heroId === null && state.myHero) draftLog?.forget(logKey());
      if (heroId === null) Object.assign(draftSession, { signature: '', loggedHero: null });
      return update({ myHero: heroId });
    },
    'my-slot': slot => {
      if (slot !== null && !(Number.isInteger(slot) && slot >= 0 && slot <= 4)) throw new Error('Invalid slot.');
      if (draftSession.fromScreen === state.myHero) state = { ...state, myHero: null };
      draftSession.mySlot = slot;
      draftSession.ignoreSlot = false;
      draftSession.fromScreen = null;
      syncMyHeroFromSlot();
      save(); publish();
      return snapshot();
    },
    rescan: async () => {
      const oldAccount = historyAccountId();
      await scan();
      const accountChanged = oldAccount !== historyAccountId();
      if (accountChanged) rebuildMeta();
      publish();
      if (!testMode && accountChanged) void refreshHistory();
      return snapshot();
    },
    import: ({ layoutId, groupNames, categoryRoles } = {}) => {
      const layout = layouts.find(item => item.id === layoutId);
      if (!layout) throw new Error('That layout is no longer available. Rescan your Dota layouts.');
      if (groupNames !== undefined && (!Array.isArray(groupNames) || groupNames.some(name => typeof name !== 'string'))) throw new Error('Invalid group selection.');
      if (categoryRoles !== undefined && (!categoryRoles || typeof categoryRoles !== 'object' || Array.isArray(categoryRoles)
        || Object.values(categoryRoles).some(role => !CATEGORY_ROLES.includes(role)))) throw new Error('Invalid category roles.');
      return update(stateFromLayout(state, layout, categoryRoles ? { categoryRoles } : groupNames));
    },
    'hero-roles': ({ heroId, positions } = {}) => {
      if (!heroes.some(hero => hero.id === heroId)) throw new Error('Unknown hero.');
      if (!Array.isArray(positions) || positions.some(position => !['1', '2', '3', '4', '5'].includes(position))) throw new Error('Invalid positions.');
      return update(applyHeroRoles(state, { [heroId]: positions }));
    },
    'dismiss-insight': key => {
      if (typeof key !== 'string' || !/^[a-z-]{1,20}:\d{1,4}$/.test(key)) throw new Error('Invalid suggestion.');
      return update({ dismissedInsights: [...state.dismissedInsights, key] });
    },
    file: async () => {
      const result = await dialog.showOpenDialog(mainWindow, { title: 'Import Dota hero layout', properties: ['openFile'], filters: [{ name: 'Dota hero grid', extensions: ['json'] }] });
      if (result.canceled) return snapshot();
      const sourcePath = result.filePaths[0];
      if (fs.statSync(sourcePath).size > 2 * 1024 * 1024) throw new Error('Hero layout files must be smaller than 2 MB.');
      const imported = parseHeroLayout(fs.readFileSync(sourcePath, 'utf8'), { sourcePath });
      if (!imported.length) throw new Error('No hero layouts found in this JSON file.');
      importedLayouts = [...importedLayouts.filter(old => !imported.some(item => item.id === old.id)), ...imported];
      layouts = [...layouts.filter(old => !imported.some(item => item.id === old.id)), ...imported];
      publish(); return snapshot();
    },
    prompt: style => ({ text: promptText(['short', 'full'].includes(style) ? style : state.briefStyle) }),
    copy: style => { const text = promptText(['short', 'full'].includes(style) ? style : state.briefStyle); if (!testMode) clipboard.writeText(text); return { text }; },
    'copy-hero': id => {
      const hero = heroes.find(h => h.id === id);
      if (!hero || !normalizeDraft(currentDraft(), heroes).eligible.includes(id)) throw new Error('Hero no longer available.');
      if (!testMode) clipboard.writeText(hero.localized_name);
      return hero.localized_name;
    },
    chat: () => askAI(),
    'advice-list': () => ({ ...adviceLog.summary(), entries: adviceLog.list(),
      matches: reviewGames().slice(0, 30).map(({ matchId, heroId, won, startTime }) => ({ matchId, heroId, won, startTime })) }),
    'advice-entry': id => adviceLog.get(id),
    'opponent-cards': opponentCards,
    'open-profile': ({ accountId, site }) => {
      if (typeof accountId !== 'string' || accountIdFromProfile(accountId) !== accountId || !['dotabuff','opendota'].includes(site))
        throw new Error('Invalid profile.');
      if (!testMode) return shell.openExternal(`https://www.${site}.com/players/${accountId}`);
    },
    'analyze-match': analyzeMatch,
    'cancel-review': () => { stopReview('Stopped match review.'); publish(); },
    'chat-cancel': () => { adviceQueue.cancel(autoSignature(), lineupSignature()); cancelAsk('Stopped. Ask again when you are ready.'); publish(); return snapshot(); },
    // Each assistant keeps its own sign-in; these take 'chatgpt' or 'claude'.
    'ai-refresh': async provider => { await aiClient(aiProviderOf(provider)).refresh(); publish(); return snapshot(); },
    'ai-models': provider => aiClient(aiProviderOf(provider)).listModels(),
    // Claude signs in with a Claude plan, or with an Anthropic Console account (billed by the API) when console is set.
    'ai-sign-in': async ({ provider, console: useConsole } = {}) => {
      if (aiProviderOf(provider) === 'claude') await claude.signIn({ console: useConsole === true });
      else await codex.signIn();
      return snapshot();
    },
    'ai-cancel-sign-in': provider => { aiClient(aiProviderOf(provider)).cancelSignIn(); return snapshot(); },
    'ai-open-sign-in': provider => {
      const claudePage = aiProviderOf(provider) === 'claude';
      const url = aiClient(provider).status().login.url;
      const valid = claudePage ? CLAUDE_AUTH_URL.test(url || '') && CLAUDE_AUTH_ORIGIN.test(url)
        : url && AUTH_URL.test(url) && url.startsWith('https://auth.openai.com/');
      if (valid) return shell.openExternal(url);
      throw new Error('The sign-in page is not ready yet.');
    },
    // The code the Claude sign-in page shows when it cannot pass the sign-in back by itself.
    'ai-sign-in-code': ({ provider, code } = {}) => {
      if (aiProviderOf(provider) !== 'claude') throw new Error('Only the Claude sign-in takes a code.');
      claude.submitCode(code);
      return snapshot();
    },
    'ai-sign-out': async provider => {
      await signOutAI(aiProviderOf(provider), 'Signed out.');
      if (provider === aiProvider()) integration.ai = { status: 'idle', message: `Signed out of ${aiName(provider)}.` };
      publish(); return snapshot();
    },
    // Switch account: sign out here, then sign in again (pick the other account on the sign-in page).
    'ai-switch': async provider => {
      const useConsole = aiProviderOf(provider) === 'claude' && claude.status().method === 'console';
      await signOutAI(provider, 'Switching accounts.');
      if (provider === 'claude') await claude.signIn({ console: useConsole });
      else await codex.signIn();
      publish(); return snapshot();
    },
    review: key => exportReview(key),
    mini: toggleMini,
    timings: id => {
      if (!heroes.some(h => h.id === id)) throw new Error('Unknown hero.');
      return timingReports.load(id, timingPatch);
    },
    'item-plan': async ({ heroId, role, position = role, inventory, enemies, seconds, gold }) => {
      const hero = heroes.find(h => h.id === heroId);
      const valid = list => Array.isArray(list) && list.length <= 24 && list.every(k => typeof k === 'string' && /^[a-z][a-z0-9_]{0,60}$/.test(k));
      if (!hero || ![role, position].every(v => ['any','1','2','3','4','5'].includes(v)) || !valid(inventory) || !valid(enemies)
          || !Number.isInteger(seconds) || seconds < -600 || seconds > 14400) throw new Error('Invalid purchase preview.');
      const report = await timingReports.load(heroId, timingPatch);
      return shoppingPlan(report, role, hero, { inventory, enemies, seconds, gold }, position);
    },
    'mark-enemy-item': markEnemyItem,
    // A STRATZ token is stored (encrypted) only after STRATZ has accepted it.
    'stratz-connect': async value => {
      const candidate = cleanToken(value);
      Object.assign(stratzStatus, { error: null, kind: null });
      if (!candidate) Object.assign(stratzStatus, { error: 'Paste the API token from stratz.com/api.', kind: 'input' });
      else if (!safeStorage.isEncryptionAvailable()) {
        Object.assign(stratzStatus, { error: 'Windows cannot encrypt the token for this account, so Draft Desk does not store it.', kind: 'input' });
      } else {
        stratzStatus.checking = true;
        publish();
        try {
          const trial = createStratz({ endpoint: stratzEndpoint });
          trial.setToken(candidate);
          await trial.check();
          const sealed = safeStorage.encryptString(candidate).toString('base64');
          stratz.setToken(candidate);
          stratzSaved.token = sealed;
          save();
        } catch (error) {
          Object.assign(stratzStatus, { error: error.message, kind: error.kind || null });
        } finally {
          stratzStatus.checking = false;
        }
        if (stratz.connected() && !stratzStatus.error) { rebuildMeta(); await refreshRankFeed({ force: true }); }
      }
      publish(); return snapshot();
    },
    'stratz-disconnect': () => {
      stratz.setToken(null);
      stratzSaved.token = null;
      const { rank: _rank, ...feeds } = stats.feeds || {};
      stats.feeds = feeds;
      Object.assign(stratzStatus, { error: null, kind: null });
      save(); rebuildMeta(); publish();
      return snapshot();
    },
    'stratz-bracket': value => {
      if (value !== 'auto' && !BRACKETS[value]) throw new Error('Unknown rank bracket.');
      stratzSaved.bracket = value;
      Object.assign(stratzStatus, { error: null, kind: null });
      save(); rebuildMeta(); publish();
      void refreshRankFeed();
      return snapshot();
    },
    'stratz-refresh': async () => { await refreshRankFeed({ force: true }); return snapshot(); },
    'stratz-items': async ({ heroId, role } = {}) => {
      if (!heroes.some(hero => hero.id === heroId) || !['any', '1', '2', '3', '4', '5'].includes(role)) throw new Error('Invalid hero or position.');
      const bracket = stratzBracket();
      if (!bracket) return { heroId, role, error: stratz?.connected() ? 'bracket' : 'token' };
      try {
        const result = await stratz.items(heroId, role, bracket, matchStore?.patch());
        const keys = new Set([...result.items, ...(result.start?.items || [])].map(item => item.key));
        const icons = Object.fromEntries(await Promise.all([...keys].map(async key => [key, await safeIcon(key)])));
        return { ...result, icons };
      } catch (error) {
        if (error.kind === 'token') { Object.assign(stratzStatus, { error: error.message, kind: 'token' }); publish(); }
        return { heroId, role, bracket, error: error.kind || 'network', message: error.message };
      }
    },
    'stratz-token-page': () => shell.openExternal('https://stratz.com/api'),
    gsi: async () => {
      if (!integration.installation) throw new Error('Dota 2 was not found. Rescan after installing it through Steam.');
      if (!integration.gsi.listening) throw new Error(integration.gsi.error || 'The local game feed is not listening. Restart Draft Desk.');
      Object.assign(integration.gsi, await installGsiConfig(integration.installation, { port: integration.gsi.port, token }));
      publish(); return snapshot();
    },
    stats: async () => {
      await Promise.all([refreshMeta(), refreshHistory()]);
      return snapshot();
    },
    dotabuff: () => {
      const id = historyAccountId();
      if (id && /^\d{1,10}$/.test(id)) return shell.openExternal(`https://www.dotabuff.com/players/${id}/matches`);
    },
    capture,
    'vision-frame': visionFrame,
    'vision-enabled': async enabled => {
      await vision.setEnabled(enabled);
      if (!enabled) stopBanReader();
      if (!enabled) { dotaCapture?.close(); dotaCapture = null; latestVisionFrame = null; }
      return snapshot();
    },
    'vision-calibrate': async calibration => { await vision.saveCalibration(calibration); return snapshot(); },
    'vision-reset': async () => { await vision.resetCalibration(); return snapshot(); },
    'vision-scan': async () => { try { await vision.scanOnce(); return snapshot(); } finally { releaseCaptureIfOff(); } },
    'copy-capture': async () => { const image = await capture(); clipboard.writeImage(nativeImage.createFromDataURL(image.dataUrl)); return { copied: true }; }
  };
  // The mini window can copy only a validated, currently eligible hero name.
  const miniCalls = new Set(['snapshot', 'update', 'chat', 'chat-cancel', 'mini', 'copy-hero', 'dota-fonts', 'prepare-hero']);
  for (const [name, handler] of Object.entries(handlers)) ipcMain.handle(`desk:${name}`, async (event, value) => {
    const from = win => win && !win.isDestroyed() && event.sender.id === win.webContents.id && event.senderFrame === win.webContents.mainFrame;
    if (from(mainWindow)) return handler(value);
    if (from(miniWindow) && miniCalls.has(name)) {
      if (name === 'update' && (!value || typeof value !== 'object' || Object.keys(value).some(key => !['role', 'side', 'matchType'].includes(key)))) throw new Error('The mini window sets only your position, side and match type.');
      return handler(value);
    }
    throw new Error('Untrusted app window.');
  });
}
async function createMainWindow() {
  mainWindow = new BrowserWindow({ width: 1440, height: 960, minWidth: 1060, minHeight: 720,
    title: 'Draft Desk', backgroundColor: '#151719', icon: path.join(__dirname, '../ui/assets/app.ico'), autoHideMenuBar: true, show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, backgroundThrottling: false } });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, url) => {
    try { if (fileURLToPath(url) !== path.join(__dirname, '../ui/index.html')) event.preventDefault(); } catch { event.preventDefault(); }
  });
  if (!backgroundTest) mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('blur', raiseMini);
  mainWindow.on('restore', raiseMini);
  mainWindow.on('closed', () => { dotaCapture?.close(); app.quit(); });
  await mainWindow.loadFile(path.join(__dirname, '../ui/index.html'));
}

function onGsiPayload(payload) {
  trace.gsi(payload);
  const viewKey = () => JSON.stringify([state, draftSession.mySlot, integration.gsi.gameState, integration.gsi.matchId, integration.gsi.accountId]);
  const before = viewKey();
  const oldMatch = integration.gsi.matchId;
  const oldPhase = integration.gsi.gameState;
  integration.gsi.lastReceivedAt = new Date().toISOString();
  const phase = String(payload?.map?.game_state || '').slice(0, 120);
  const matchId = String(payload?.map?.matchid || '').slice(0, 80);
  // Partial packets (including a transient zero match ID) are not transitions.
  integration.gsi.gameState = phase || oldPhase;
  const drafting = DRAFT_STATES.includes(integration.gsi.gameState);
  const wasDrafting = DRAFT_STATES.includes(oldPhase);
  const playingNow = GAME_STATES.includes(integration.gsi.gameState);
  integration.gsi.matchId = Number(matchId) > 0 ? matchId : (drafting && wasDrafting || playingNow && (wasDrafting || draftSession.playing)) ? oldMatch : null;
  // The account you are playing on: a fallback when your Steam folders don't settle it.
  const playing = accountIdFromProfile(String(payload?.player?.accountid ?? '')) ||
    accountIdFromProfile(String(payload?.player?.steamid ?? '')) || '';
  const previousAccount = historyAccountId();
  if (/^\d{1,10}$/.test(playing) && Number(playing) > 0 && playing !== integration.gsi.accountId) {
    integration.gsi.accountId = playing;
  }
  const oldSeconds = integration.gsi.clock?.seconds;
  const clock = payload?.draft?.activeteam_time_remaining;
  integration.gsi.clock = Number.isFinite(clock) && (clock > 0 || [2, 3].includes(payload.draft.activeteam)) && clock >= 0 && clock <= 180
    ? { seconds: Math.floor(clock), at: Date.now() } : null;
  const side = payload?.player?.team_name;
  const sideChanged = ['radiant', 'dire'].includes(side) && side !== state.side;
  const matchChanged = Number(oldMatch) > 0 && Number(integration.gsi.matchId) > 0 && oldMatch !== integration.gsi.matchId;
  const draftEnded = wasDrafting && !drafting;
  const enteredDraft = drafting && !wasDrafting;
  const joinedScreenDraft = enteredDraft && !oldPhase && draftSession.liveBoard && !draftSession.beforeGap;
  if (matchChanged || (enteredDraft && !joinedScreenDraft) || ((draftEnded || draftSession.playing) && !playingNow)) {
    startNewDraft({ clearBoard: true, liveBoard: drafting });
    vision?.resetDraft();
  } else if (sideChanged) {
    changeDraftSide(drafting);
  }
  if (sideChanged) state = { ...state, side };
  // Preserve the locked lineup and public profiles through play. No automatic
  // AI asks are triggered outside draft/strategy. Keep the mini hidden.
  if (playingNow && draftSession.liveBoard && !draftSession.playing) {
    draftSession.lockedContext = liveContext(state, draftSession, integration.vision, { ...integration.gsi, gameState: oldPhase });
    draftSession.playing = true;
    draftSession.pickClock = null;
    for (const row of opponentRows()) if (row?.confirmedHeroId) {
      const original = foeRoster.find(item => item?.accountId === row.accountId);
      if (original) original.assignedHeroId = row.confirmedHeroId;
    }
    if (chatAsk?.kind === 'pick') cancelAsk('Hero selection ended.', 'idle');
    cancelAutoAsk();
  }
  if (drafting) {
    draftSession.beforeGap = null;
    observeClock(draftSession, integration.vision, integration.gsi);
  }
  if (previousAccount !== historyAccountId()) {
    rebuildMeta();
    if (!testMode) void refreshHistory();
  }
  // Hero selection brings up the mini window and checks the assistant's sign-in; the game puts the mini window away.
  if (enteredDraft) void aiClient().refresh().catch(() => {});
  const miniChanged = syncDraftMini();
  if (drafting) {
    const known = new Set(heroes.map(hero => hero.id));
    const draft = parseGsiDraft(payload, known, draftSession.gsiSlots, heroes, state.side);
    const me = parseGsiPlayer(payload, known);
    if (me.slot !== null) draftSession.mySlot = me.slot;
    // Your own pick joins your team even when the feed's draft section is empty.
    const observed = draft || { allies: [], enemies: [], banned: [] };
    if (me.heroId) draftSession.gsiHero = me.heroId;
    const ownHero = draftSession.gsiHero;
    if (ownHero && !observed.allies.includes(ownHero)) observed.allies = [...observed.allies.slice(0, 4), ownHero];
    if (observed.allies.length || observed.enemies.length || observed.banned.length) state = provenance.apply(state, observed, 'gsi');
    if (me.heroId) draftSession.fromScreen = null;
    state = cleanState(me.heroId && state.allies.includes(me.heroId) ? { ...state, myHero: me.heroId } : state, heroes);
    syncMyHeroFromSlot();
  }
  if (!playingNow || matchChanged) timingHidden = false;
  const inventoryChanged = timingFeed.accept(payload, heroes, timingSettings());
  if (drafting || draftSession.playing) checkLiveProfiles(payload);
  // Results reach OpenDota a few minutes after the game ends.
  if (integration.gsi.gameState === 'DOTA_GAMERULES_STATE_POST_GAME' && oldPhase !== integration.gsi.gameState) {
    setTimeout(() => { void refreshHistory(); }, 5 * 60 * 1000).unref?.();
  }
  // In a match Dota reports several times a second (clock, gold). Save and redraw on a
  // change; otherwise only refresh the last-update time every few seconds.
  const changed = viewKey() !== before;
  if (changed) save();
  if (changed || miniChanged || inventoryChanged || oldSeconds !== integration.gsi.clock?.seconds || Date.now() - gsiPublishedAt >= GSI_REFRESH_MS) { gsiPublishedAt = Date.now(); publish(); }
}

const locked = testMode || app.requestSingleInstanceLock();
if (!locked) app.quit();
else {
  app.on('second-instance', () => { if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.show(); mainWindow.focus(); } });
  app.whenReady().then(async () => {
    nativeTheme.themeSource = 'dark';
    const userData = app.getPath('userData');
    configPath = path.join(userData, 'settings.json');
    catalog = createHeroCatalog({ bundled: bundledHeroes, bundledPortraitDir: path.join(__dirname, '../ui/assets/heroes'),
      cacheDir: path.join(userData, 'hero-cache'), userAgent: 'DraftDesk/1.10' });
    heroes = catalog.load();
    matchStore = createMatchStore({ file: path.join(userData, 'match-store.bin') });
    matchStore.load();
    opponentArchive = createOpponentArchive({ file: path.join(userData, 'opponent-history.json') });
    draftLog = createDraftLog({ file: path.join(userData, 'draft-log.json') });
    draftLog.load();
    adviceLog = createAdviceLog({ file: path.join(userData, 'advice-log.json') });
    trace = createDraftTrace({ dir: path.join(userData, 'draft-trace'), enabled: !testMode && process.env.DRAFTDESK_TRACE === '1',
      encodeFrame: ({ width, height, data }) => nativeImage.createFromBitmap(data, { width, height }).toJPEG(90) });
    adviceLog.load();
    let saved = null;
    try { if (fs.statSync(configPath).size < 3 * 1024 * 1024) saved = JSON.parse(fs.readFileSync(configPath, 'utf8')); } catch {}
    token = /^[\w-]{16,128}$/.test(saved?.token || '') ? saved.token : crypto.randomBytes(32).toString('hex');
    state = cleanState({ ...DEFAULT_STATE, uiLocale: testMode ? 'en' : 'ru', ...saved?.state }, heroes);
    if (saved?.vision && typeof saved.vision === 'object') visionSettings = saved.vision;
    if (saved?.stats?.heroStats && Array.isArray(saved.stats.heroStats)) stats = saved.stats;
    // Earlier versions kept a two-day match sample here; the match store replaces it.
    delete stats.meta; delete stats.error;
    // Tests point STRATZ at a stand-in address and never reach the real API.
    stratzEndpoint = testMode ? process.argv.find(arg => arg.startsWith('--fake-stratz='))?.slice('--fake-stratz='.length) || 'http://127.0.0.1:9/graphql' : undefined;
    // The rank table lists the same items as Frequent purchases on the Timings page.
    stratz = createStratz({ endpoint: stratzEndpoint, store: stratzStore, equipment: new Set(Object.keys(require('../data/timing-items.json').names)) });
    // Answers saved more than four weeks ago are of no use any more.
    timingStore.prune();
    stratzStore.prune();
    if (saved?.stratz && typeof saved.stratz === 'object') stratzSaved = {
      token: typeof saved.stratz.token === 'string' && saved.stratz.token.length <= 20000 ? saved.stratz.token : null,
      bracket: BRACKETS[saved.stratz.bracket] ? saved.stratz.bracket : 'auto' };
    if (stratzSaved.token) {
      let restored = null;
      try { restored = cleanToken(safeStorage.decryptString(Buffer.from(stratzSaved.token, 'base64'))); } catch {}
      if (restored) stratz.setToken(restored);
      else {
        stratzSaved.token = null;
        Object.assign(stratzStatus, { error: 'Connect STRATZ again: the saved token cannot be read for this Windows account.', kind: 'token' });
      }
    }
    await scan();
    timingTimer = setInterval(() => timingFeed.expire(), 1000);
    timingTimer.unref();
    if (testMode) {
      timingPatch = matchStore.patch();
      app.on('fixture-gsi', onGsiPayload);
      app.on('fixture-timing-picker', () => timingWindow?.togglePicker());
    }
    timingShortcut();
    if (!saved?.state) {
      const selected = layouts.find(layout => layout.selected) || layouts[0];
      if (selected) state = cleanState(stateFromLayout(state, selected), heroes);
    } else if (!(saved.version >= 3)) {
      // Earlier versions ignored BANS categories; they now feed the ban helper.
      state = cleanState(migrateBanList(state, layouts.find(layout => layout.id === state.layoutId)), heroes);
    }
    rebuildMeta();
    save();
    // Tests run a stand-in for the Codex CLI with this app's own executable as Node.
    const fakeCodex = testMode && process.argv.find(arg => arg.startsWith('--fake-codex='))?.slice('--fake-codex='.length);
    codex = createCodexCli({ home: path.join(userData, 'codex'), workDir: path.join(userData, 'codex-work'), onChange: () => publish(),
      locate: fakeCodex ? () => ({ command: process.execPath, prefix: [fakeCodex], env: { ELECTRON_RUN_AS_NODE: '1' }, source: 'test' }) : findCodex,
      askTimeoutMs: testMode ? 20000 : 150000 });
    void codex.refresh().catch(() => {});
    // Tests run a stand-in for Claude Code the same way, and never the Claude Code on this PC.
    const fakeClaude = testMode && process.argv.find(arg => arg.startsWith('--fake-claude='))?.slice('--fake-claude='.length);
    claude = createClaudeCli({ home: path.join(userData, 'claude'), workDir: path.join(userData, 'claude-work'), onChange: () => publish(),
      locate: fakeClaude ? () => ({ command: process.execPath, prefix: [fakeClaude], env: { ELECTRON_RUN_AS_NODE: '1' }, source: 'test' }) : testMode ? () => null : findClaude,
      askTimeoutMs: testMode ? 20000 : 300000 });
    void claude.refresh().catch(() => {});
    visionEngine = createWorkerVisionEngine();
    vision = createVisionController({ heroes, engine: visionEngine, templateDirectory: path.join(__dirname, '../ui/assets/heroes'),
      captureFrame: captureVision, activeIntervalMs: 210,
      loadTemplate: (hero, templatePath) => {
        // Heroes newer than this build use the portrait cached by the hero catalogue.
        const image = nativeImage.createFromPath(fs.existsSync(templatePath) ? templatePath : catalog.portraitPath(hero.id));
        if (image.isEmpty()) return null;
        return { heroId: hero.id, ...image.getSize(), data: image.toBitmap(), pixelFormat: 'bgra' };
      },
      // Arcana and persona portraits come from the Dota files on this PC.
      loadVariants: list => readPortraitVariants(integration.installation, list, { decodePng: buffer => {
        const image = nativeImage.createFromBuffer(buffer);
        return image.isEmpty() ? null : { ...image.getSize(), data: image.toBitmap(), pixelFormat: 'bgra' };
      } }),
      autoCalibration: frame => frame.draftLayout?.calibration || null,
      readState: () => ({ state, integration }), readSettings: () => visionSettings,
      saveSettings: settings => { visionSettings = settings; save(); }, onDraft: applyVisionDraft, onStatus: visionStatus
    });
    visionStatus(vision.getStatus());
    bindIpc();
    if (!testMode) {
      gsiServer = startGsiServer({ port: integration.gsi.port, token,
        onPayload: onGsiPayload,
        onError: error => { integration.gsi.listening = false; integration.gsi.error = error.code === 'EADDRINUSE' ? 'Port 49732 is in use. Close the other draft helper and restart Draft Desk.' : error.message; publish(); }
      });
      gsiServer.on('listening', () => { integration.gsi.listening = true; publish(); });
      integration.miniHotkey = globalShortcut.register('CommandOrControl+Shift+F8', () => toggleMini(!integration.miniOpen));
      integration.hotkeyRegistered = globalShortcut.register('CommandOrControl+Shift+D', () => askAI().catch(error => {
        if (mainWindow) { mainWindow.show(); mainWindow.focus(); }
        dialog.showErrorBox('Draft Desk', error.message);
      }));
    }
    if (!testMode) {
      void refreshHistory();
      void refreshMeta();
      void catalog.refresh().then(changed => {
        if (!changed) return;
        heroes = catalog.heroes();
        vision.setHeroes(heroes);
        publish();
      });
      // Keep adding matches while the app stays open between games.
      metaTimer = setInterval(() => { void refreshMeta(); }, META_REFRESH_MS);
      metaTimer.unref?.();
      // Settle logged drafts once their matches reach OpenDota.
      logTimer = setInterval(() => { if (draftLog.pending()) void refreshHistory(); }, LOG_CHECK_MS);
      logTimer.unref?.();
    }
    await createMainWindow();
    screen.on('display-removed', keepMiniOnScreen);
    screen.on('display-metrics-changed', keepMiniOnScreen);
    if (state.miniWindow && !integration.miniOpen) showMini();
    if (syncDraftMini() || integration.miniOpen) publish();
    app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createMainWindow(); });
  }).catch(error => { dialog.showErrorBox('Draft Desk could not start', error.stack || error.message); app.quit(); });
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => { banReader.close(); clearInterval(metaTimer); clearInterval(logTimer); clearInterval(timingTimer); clearTimeout(metaRetry); cancelAutoAsk(); vision?.stop(); visionEngine?.close(); dotaCapture?.close(); globalShortcut.unregisterAll(); gsiServer?.close(); codex?.close(); claude?.close(); });
}
