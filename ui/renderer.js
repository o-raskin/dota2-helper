import { loadFonts, heroFocus, rationale, releaseMessage } from './presentation.js';
import { translateControls, localizedLabel } from './locale.js';
import { createTimingsView } from './timings.js';
const api = window.draftDesk;
void loadFonts(api);
const app = document.querySelector('#app');
const modalRoot = document.querySelector('#modal-root');
const toastRegion = document.querySelector('#toast-region');
const icons = {
  draft: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  heroes: '<path d="M12 3 4 7v6c0 4 8 8 8 8s8-4 8-8V7z"/><path d="m8 10 4 4 4-4M12 14v5"/>',
  settings: '<path d="m10 3-1 3-3 1-3 3 2 3v4l4 1 3 3 3-3 4-1v-4l2-3-3-3-3-1-1-3z"/><circle cx="12" cy="12" r="3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  x: '<path d="m6 6 12 12M18 6 6 18"/>',
  spark: '<path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5z"/>',
  arrow: '<path d="M4 12h16m-6-6 6 6-6 6"/>',
  external: '<path d="M14 3h7v7m0-7L11 13"/><path d="M10 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/>',
  refresh: '<path d="M20 8a8 8 0 0 0-14-3L3 8m0-5v5h5M4 16a8 8 0 0 0 14 3l3-3m0 5v-5h-5"/>',
  copy: '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M8 13h8M8 17h6"/>',
  folder: '<path d="M3 7V5a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  monitor: '<rect x="3" y="3" width="18" height="13" rx="2"/><path d="M8 21h8M12 16v5"/>',
  camera: '<path d="M7 6l2-3h6l2 3h3a1 1 0 0 1 1 1v13H3V7a1 1 0 0 1 1-1z"/><circle cx="12" cy="13" r="4"/>',
  signal: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  reset: '<path d="M3 10a9 9 0 1 1 1 7M3 4v6h6"/>',
  eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
};
const icon = (name, cls = '') => `<svg viewBox="0 0 24 24" aria-hidden="true" class="${cls}">${icons[name] || icons.info}</svg>`;
const esc = (value = '') => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let snapshot = null;
let activeView = 'draft';
let poolSearch = '';
let poolFilter = 'selected';
let connectionGroup = 'all';
let modal = null;
let chatTextOpen = false;
let expandedHero = null;
let inspectId = null;
const t = (en, ru) => snapshot?.state.uiLocale === 'ru' ? ru : en;
const fmtLocale = () => t('en-US', 'ru-RU');
const localText = label => t(label, localizedLabel(label));
const languageRoles = () => t({ ...roles, any:'Any', '4':'Soft', '5':'Hard' },
  { any:'Любая', '1':'Керри', '2':'Мид', '3':'Офлейн', '4':'Поддержка', '5':'Полная' });
const modeName = (key, en) => t(en, { ranked:'Рейтинг', unranked:'Обычный', turbo:'Турбо', bots:'С ботами' }[key] || en);
const compactDraft = window.matchMedia('(max-height: 819px)');
compactDraft.addEventListener('change', () => {
  if (activeView === 'draft' && expandedHero === null) render();
});
let logOpen = false;
let heroSearch = '';
let pickerPoolOnly = false;
let selectedConnectionLayout = '';
const busy = new Set();
let updateSerial = Promise.resolve();
let fieldTimer = null;
let pendingFields = {};
let calibrationPointer = null;
let calibrationImage = null;
const roles = { any: 'Any role', '1': 'Carry', '2': 'Mid', '3': 'Offlane', '4': 'Soft support', '5': 'Hard support' };
const reasoningFields = [
  ['codexEffort', 'codex-effort', 'Hero pick'],
  ['codexPlanEffort', 'codex-plan-effort', 'Game plan'],
  ['codexReviewEffort', 'codex-review-effort', 'Match review'],
];
const calibrationAnchors = [
  { key: 'radiant-0', team: 'radiant', index: 0, label: 'Radiant · first portrait' },
  { key: 'radiant-4', team: 'radiant', index: 4, label: 'Radiant · last portrait' },
  { key: 'dire-0', team: 'dire', index: 0, label: 'Dire · first portrait' },
  { key: 'dire-4', team: 'dire', index: 4, label: 'Dire · last portrait' },
];

function hero(id) { return snapshot?.heroes?.find(h => Number(h.id) === Number(id)); }
function heroName(id) { return hero(id)?.localized_name || `Hero ${id}`; }
function imageHtml(h, className, alt = '') {
  if (!h) return '';
  let remote = h.img || '';
  if (remote.startsWith('/')) remote = `https://cdn.cloudflare.steamstatic.com${remote}`;
  return `<img src="./assets/heroes/${Number(h.id)}.png" data-fallback="${esc(remote)}" class="${className}" alt="${esc(alt)}" loading="lazy"/>`;
}
function button(label, action, options = {}) {
  const { primary = false, small = false, subtle = false, icon: glyph, key = action, disabled = false, extra = '' } = options;
  return `<button type="button" class="button${primary ? ' primary' : ''}${small ? ' small-button' : ''}${subtle ? ' subtle' : ''}" data-action="${action}" ${extra} ${disabled || busy.has(key) ? 'disabled' : ''}>${busy.has(key) ? '<span class="loading-indicator" aria-hidden="true"></span>' : glyph ? icon(glyph) : ''}${esc(label)}</button>`;
}
function dateLabel(value) {
  if (!value) return 'Not fetched yet';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Unknown' : date.toLocaleDateString(fmtLocale(), { month: 'short', day: 'numeric' });
}
function selectedLayout() {
  const id = snapshot.state.layoutId || snapshot.integration?.selectedLayoutId;
  return snapshot.layouts?.find(layout => layout.id === id) || snapshot.layouts?.find(layout => layout.selected) || null;
}
function currentLayoutForImport() {
  return snapshot.layouts?.find(layout => layout.id === (modal?.layoutId || selectedConnectionLayout)) || selectedLayout() || snapshot.layouts?.[0];
}
function gsiLabel() {
  const gsi = snapshot.integration?.gsi || {};
  if (gsi.error) return 'Game connection needs attention';
  if (gsi.lastReceivedAt) return 'Dota connected';
  if (gsi.configured && gsi.launchOptionSet === false) return 'Dota launch option missing';
  if (gsi.configured && gsi.listening) return 'Waiting for Dota';
  if (gsi.listening) return 'Game feed ready';
  return 'Manual draft';
}
function saveFocus() {
  const target = document.activeElement;
  return target?.dataset?.focus ? { key: target.dataset.focus, start: target.selectionStart, end: target.selectionEnd, value: target.value } : null;
}
function restoreFocus(saved) {
  if (!saved) return;
  const element = [...document.querySelectorAll('[data-focus]')].find(el => el.dataset.focus === saved.key);
  if (element) {
    if ((element.dataset.stateField || element.dataset.opponentProfile !== undefined) && saved.value !== undefined) element.value = saved.value;
    element.focus({ preventScroll: true });
    if (saved.start !== null && typeof element.setSelectionRange === 'function') {
      try { element.setSelectionRange(saved.start, saved.end); } catch { /* Select controls have no text selection. */ }
    }
  }
}
let previousDraft = '';
function render() {
  if (!snapshot) return;
  const focused = saveFocus();
  const poolCount = snapshot.state.heroPool?.length || 0;
  app.setAttribute('aria-busy', 'false');
  const isRu = snapshot.state.uiLocale === 'ru';
  document.documentElement.lang = isRu ? 'ru' : 'en';
  const patch = snapshot.stats?.meta?.patch || snapshot.stats?.patch?.name;
  const navItem = (view, label) => `<button type="button" class="nav-button${activeView === view ? ' active' : ''}" data-action="view" data-view="${view}" ${activeView === view ? 'aria-current="page"' : ''}>${label}</button>`;
  const html = `<div class="app-shell${activeView === 'draft' ? ' draft-screen' : ''}">
    <header class="topbar">
      <button type="button" class="brand" data-action="view" data-view="draft" aria-label="Draft Desk"><img class="phoenix" src="./assets/app.svg" alt=""><span>Draft <b>Desk</b></span></button>
      <nav class="navigation" aria-label="Main navigation">
        ${navItem('draft', t('Draft board','Драфт'))}${navItem('timings', t('Timings','Тайминги'))}${navItem('pool', t('Hero pool','Пул'))}
        <button type="button" class="nav-button" data-action="advice-history">${t('Advice history','История')}</button>
        ${navItem('connections', t('Connections','Настройки'))}
      </nav>
      <div class="topbar-right">
        ${patch ? `<span class="patch-badge">${esc(patch)} · ${esc(localText(snapshot.stats?.meta?.scope?.label) || t('All ranks','Все ранги'))}</span>` : ''}
        <button type="button" data-action="language" class="language" title="English / Русский" aria-label="English / Русский">${isRu ? 'EN' : 'RU'}</button>
        <button type="button" class="mini-toggle${snapshot.integration.miniOpen ? ' on' : ''}" data-action="toggle-mini" aria-pressed="${!!snapshot.integration.miniOpen}" title="Ctrl + Shift + F8 · Alt + 1…5">${icon('monitor')}${t('Mini window','Мини-окно')}</button>
      </div>
    </header>
    <main class="page">${activeView === 'draft' ? draftView() : activeView === 'pool' ? poolView() : activeView === 'timings' ? timingsView.view(snapshot) : connectionsView()}</main>
    <footer class="statusbar"><div class="statusbar-left"><button type="button" class="statusbar-item" data-action="view" data-view="connections"><span class="status-dot${snapshot.integration?.gsi?.lastReceivedAt ? ' live' : ''}"></span>${esc(gsiLabel())}</button><span class="divider">/</span><span>${poolCount} ${t('in pool','в пуле')}</span><span class="divider">/</span><span>${snapshot.store?.matches ? `${numberLabel(snapshot.store.matches)} ${t('matches','матчей')} · ${esc(dateLabel(snapshot.store.updatedAt))}` : t('Waiting for statistics','Ожидание статистики')}</span></div><span>ChatGPT　Ctrl + Shift + D　　 ${t('Mini','Мини')}　Ctrl + Shift + F8</span></footer>
  </div>`;
  // A new reading of the clock should not interrupt a click, selection or open dropdown.
  const changed = html !== previousDraft;
  if (changed) {
    app.innerHTML = html;
    if (isRu) translateControls(app);
  }
  previousDraft = html;
  const clock = app.querySelector('.pick-clock');
  if (clock) {
    const { seconds, tooLate } = snapshot.live;
    clock.classList.toggle('urgent', tooLate || seconds <= 5);
    clock.querySelector('span').textContent = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
  }
  if (modal && !calibrationPointer) renderModal();
  if (changed) restoreFocus(focused);
}
function draftView() {
  const state = snapshot.state;
  const live = snapshot.live || {};
  const timer = Number.isInteger(live.seconds) ? `<strong class="pick-clock" title="Last timer read from Dota"><span></span></strong>` : '<span class="clock-placeholder" aria-hidden="true">–:––</span>';
  const phase = state.myHero ? t('Strategy','Стратегия') : Number.isInteger(live.seconds) ? t('Pick time','До пика') : t('Hero pick','Выбор героя');
  const names = languageRoles();
  const modes = MATCH_TYPES.map(([key, label]) => `<option value="${key}" ${state.matchType === key ? 'selected' : ''}>${modeName(key, label)}</option>`);
  const bans = state.banned.map(id => `<span class="ban-chip"${snapshot.chatBans?.includes(id) ? ` title="${t('From chat','Из чата Dota')}"` : ''}>${heroLabel(id)}<button type="button" data-action="remove-hero" data-lane="banned" data-id="${Number(id)}" aria-label="Remove ${heroLabel(id)}">${icon('x')}</button></span>`).join('');
  const disabled = !(state.allies.length || state.enemies.length || state.banned.length || snapshot.opponents?.some(Boolean));
  return `<div class="draft-layout">
    <section class="draft-panel" aria-label="Draft board">
      ${draftLane('allies', t('Your team','Союзники'), state.allies)}
      <div class="draft-title">${timer}<span class="phase">${phase}</span></div>
      ${draftLane('enemies', t('The opposition','Соперники'), state.enemies)}
    </section>
    <div class="draft-controls">
      <div class="role-options" role="group" aria-label="${t('Your position','Ваша позиция')}">${['any','1','2','3','4','5'].map(value =>
        `<button type="button" class="role-button${state.role === value ? ' active' : ''}" data-action="set-role" data-role="${value}" aria-pressed="${state.role === value}" title="${names[value]}">${value === 'any' ? names.any : value + ' · ' + names[value]}</button>`).join('')}</div>
      <select id="draft-mode" data-focus="draft-mode" aria-label="${t('Match type','Режим')}">${modes.join('')}</select>
      <select id="draft-side" data-focus="draft-side" aria-label="${t('Your Dota side','Ваша сторона')}">${[['unknown', t('Side?','Сторона?')], ['radiant','Radiant'], ['dire','Dire']].map(([key,label]) => `<option value="${key}" ${state.side === key ? 'selected' : ''}>${label}</option>`).join('')}</select>
    </div>
    ${prePickStrip()}
    ${snapshot.integration?.vision?.enabled && state.side === 'unknown' ? visionDraftStrip() : ''}
    ${recommendationsPanel()}
    <div class="draft-tools">
      <div class="bans"><span class="bans-label">${t('Banned','Баны')}</span>${bans}<button type="button" class="ban-add" data-action="add-hero" data-lane="banned">${icon('plus')}${t('Add ban','Добавить бан')}</button>
        <button type="button" class="ban-add" data-action="ban-chat">${icon('file')}${t('From chat','Из чата')}</button>
        ${state.readBanChat && snapshot.integration.vision?.enabled && snapshot.banRead ? `<small class="ban-status">${snapshot.banRead === 'active' ? t('OCR on','OCR вкл.') : t('OCR unavailable · paste text','OCR недоступен · вставьте текст')}</small>` : ''}
      </div>
      <button class="button text-button small-button" type="button" data-action="clear-draft" ${disabled ? 'disabled' : ''}>${icon('reset')}${t('Reset picks','Сбросить пики')}</button>
    </div>
    ${!snapshot.integration?.vision?.enabled || state.side !== 'unknown' ? visionDraftStrip() : ''}
    <div class="draft-details">
      <div>${evidencePanel()}${logPanel()}</div>
      <div class="secondary-column">
        ${metaPicks(snapshot.stats || {})}
        ${opponentStrip()}
        <section class="panel context-panel"><div class="panel-header"><div class="panel-title">${icon('file')}<h2>${t('Match settings','Условия матча')}</h2></div></div><div class="context-body">
        <div class="context-grid">${matchContext()}<label><span class="field-label">${t('Patch','Патч')}</span><input id="patch" data-focus="patch" data-state-field="patch" value="${esc(state.patch)}" placeholder="${esc(snapshot.stats?.patch?.name || 'Auto')}" maxlength="30" aria-label="Patch override"/></label></div>
        <label class="notes-label" for="draft-notes"><span class="field-label">${t('Notes for ChatGPT','Пожелания для ChatGPT')}</span></label><textarea id="draft-notes" data-focus="draft-notes" data-state-field="notes" placeholder="${t('Play style, lane partner or heroes to avoid…','Стиль игры, напарник по линии, нежелательные герои…')}" maxlength="4000">${esc(state.notes)}</textarea></div></section>
      </div>
    </div>
  </div>`;
}
const MATCH_TYPES = [['ranked', 'Ranked'], ['unranked', 'Unranked'], ['turbo', 'Turbo'], ['bots', 'Vs bots']];
function matchContext() {
  const state = snapshot.state;
  const note = state.matchType === 'bots' ? 'Against bots: picks follow the patch meta, without opponent history.'
    : state.matchType === 'ranked' ? 'Ranked drafts go to your draft log, with results from match history.'
      : 'ChatGPT requests are saved in Advice history.';
  return `<div class="match-context"><div><span class="field-label">${esc(modeName(state.matchType, MATCH_TYPES.find(([key]) => key === state.matchType)?.[1]))}</span><span class="match-note">${esc(note)}</span></div></div>`;
}
function codexInfo() {
  return snapshot.codex || { checked: false, available: null, signedIn: false, login: { status: 'idle' } };
}
/** Ask ChatGPT, stop a running ask, or go sign in first. */
function askButton(small = false) {
  const codex = codexInfo();
  if (snapshot.chat?.working) return button('Stop', 'chat-cancel', { small, icon: 'x' });
  if (codex.checked && !codex.signedIn) return button('Sign in to ChatGPT', 'view', { primary: !small, small, icon: 'arrow', key: 'go-sign-in', extra: 'data-view="connections"' });
  return button(snapshot.plan ? (snapshot.chat?.reply ? 'Ask again' : t('Ask for a game plan','Запросить план игры')) : 'Ask ChatGPT', 'open-chatgpt', { primary: !small, small, icon: 'arrow' });
}
function draftLane(lane, label, ids) {
  const { side, myHero: mine } = snapshot.state;
  const own = lane === 'allies' ? snapshot.mySlot : null;
  const otherSide = { radiant: 'dire', dire: 'radiant' }[side];
  const team = lane === 'allies' ? side : otherSide;
  // Only the screen reader knows player colours. Draft arrays can also contain
  // picks added by hand, so fill the remaining space without inventing slots.
  const items = Array(5).fill(null);
  const remaining = new Set(ids);
  for (const { team: seen, index, confirmed, heroId } of snapshot.integration?.vision?.slots || []) {
    if (otherSide && seen === team && confirmed && items[index] === null && remaining.delete(heroId)) {
      items[index] = { id: heroId, player: index + (team === 'dire' ? 5 : 0) };
    }
  }
  if (Number.isInteger(own) && items[own] === null && mine && remaining.delete(mine)) items[own] = { id: mine };
  for (const id of remaining) {
    const free = items.findIndex((item, i) => !item && i !== own);
    if (free !== -1) items[free] = { id };
    else if (items[own] === null) items[own] = { id };
  }
  const meToggle = id => lane !== 'allies' ? '' : `<button type="button" class="me-toggle${id === mine ? ' on' : ''}" data-action="my-hero" data-id="${id === mine ? '' : Number(id)}" aria-pressed="${id === mine}" title="${id === mine ? 'Your hero. Click to unmark.' : 'Mark as your hero'}">${id === mine ? t('YOU','ВЫ') : t('Me?','Я?')}</button>`;
  // Your own record against each enemy hero, on any hero, over the last year.
  const vsMe = id => {
    const overall = lane === 'enemies' ? snapshot.stats?.vsRecords?.[id]?.overall : null;
    return overall?.games ? `<span class="vs-me" title="${esc(`Your ranked games against ${heroName(id)} in the last year, on any hero: ${overall.wins} won, ${overall.games - overall.wins} lost.`)}">${t('You','Вы')} ${overall.wins}–${overall.games - overall.wins}</span>` : '';
  };
  const portraits = items.map((item, i) => {
    if (!item) return `<button type="button" class="hero-slot empty${i === own ? ' mine' : ''}" data-action="add-hero" data-lane="${lane}" aria-label="Add ${lane === 'allies' ? 'ally' : 'enemy'} hero in slot ${i + 1}">
      ${i === own ? `<span>${t('YOU','ВЫ')}</span>` : icon('plus')}</button>`;
    const { id, player } = item;
    return `<div class="hero-slot${lane === 'allies' && id === mine ? ' mine' : ''}" title="${esc(heroName(id))}"${player != null ? ` data-player="${player}"` : ''}>
      ${imageHtml(hero(id), 'hero-portrait')}<span class="hero-slot-name${/\S{11}/.test(heroName(id)) ? ' wide' : ''}">${esc(heroName(id))}</span>${meToggle(id)}${vsMe(id)}
      <button class="remove-hero" type="button" data-action="remove-hero" data-lane="${lane}" data-id="${Number(id)}" aria-label="Remove ${esc(heroName(id))}">${icon('x')}</button>
    </div>`;
  });
  return `<div class="draft-lane"><div class="lane-heading"><span class="lane-label${lane === 'enemies' ? ' enemy' : ''}">${label}</span><span class="lane-count">${ids.length} / 5</span></div><div class="hero-slots">${portraits.join('')}</div></div>`;
}
/** Teammates' grey hover portraits from screen recognition. */
function prePickStrip() {
  const rows = snapshot.prePicks || [];
  const slot = snapshot.mySlot;
  if (!rows.length && !Number.isInteger(slot)) return '';
  const chips = rows.map(row => `<span class="prepick-chip">${imageHtml(hero(row.heroId), 'prepick-image')}<span>${esc(heroName(row.heroId))}${Number.isInteger(row.slot) ? ` · ${t('slot','слот')} ${row.slot + 1}` : ''}</span>${Number.isInteger(row.slot) && !Number.isInteger(slot) ? `<button type="button" data-action="my-slot" data-slot="${row.slot}" title="This hover is yours, not a teammate's">That’s me</button>` : ''}</span>`).join('');
  const own = Number.isInteger(slot) ? `<span class="prepick-own">${t('Your slot:', 'Ваш слот ·')} ${slot + 1}<button type="button" data-action="my-slot" data-slot="" title="Forget your slot">${icon('x')}</button></span>` : '';
  return `<div class="prepick-strip"><span class="bans-label">Teammates hovering</span>${chips || '<span class="muted small">None visible</span>'}${own}</div>`;
}
function opponentStrip() {
  if (snapshot.state.matchType === 'bots') return '';
  const profiles = (snapshot.opponents || []).filter(Boolean);
  const threats = snapshot.threats || [];
  const ready = profiles.filter(row => row.status === 'ready').length;
  return `<section class="opponent-strip"><div class="opponent-strip-title"><div><h3>Opponent history</h3>
    <p>${profiles.length ? `${ready} of ${profiles.length} public histories loaded` : esc(snapshot.state.autoProfiles === false ?
      'Add known profiles for a custom draft.' : snapshot.profileStatus || 'Auto · profiles may be hidden until picks end. See Advice history after the game.')}</p></div>
    ${button(profiles.length ? 'Review profiles' : 'Add profiles', 'open-opponents', { small: true })}</div>
    ${threats.length ? `<div class="opponent-threats"><span>Possible picks</span>${threats.map(row => `<span class="ban-chip">${esc(heroName(row.heroId))}</span>`).join('')}</div>` : ''}
    ${profiles.length ? profileCards(snapshot.opponents) : ''}</section>`;
}
function profileCards(rows) {
  return `<div class="profile-cards">${rows.map((row, i) => {
    if (!row) return '';
    const heroId = row.confirmedHeroId;
    const info = row.summary;
    const status = { unavailable: 'No public ID', empty: 'No eligible public games', error: 'History unavailable', loading: 'Loading…' };
    const title = heroId ? heroName(heroId) : t('Slot ', 'Слот ') + (i + 1);
    const onPick = info?.last50.onPick;
    const period = (label, sample) => `<p><b>${label}${sample.matches < label ? ' · ' + sample.matches + t(' found',' найдено') : ''}</b> ${sample.mostPlayed.slice(0,3).map(h =>
      `<span title="${h.wins} wins in ${h.games} picks">${esc(h.name)} ×${h.games}</span>`).join(' · ')}</p>`;
    return `<article class="profile-card"><div class="profile-name">${heroId ? imageHtml(hero(heroId), 'profile-hero') : ''}<strong>${esc(title)}</strong>
      ${info?.estimatedRoleFromHeroes ? `<small title="Estimated from recently played heroes">${t('Likely pos','Вероятно поз.')} ${info.estimatedRoleFromHeroes}</small>` : ''}
      ${row.accountId ? `<div class="profile-links">${['OpenDota','Dotabuff'].map(site =>
        `<button type="button" data-action="open-profile" data-site="${site.toLowerCase()}" data-account="${esc(row.accountId)}">${site} ↗</button>`).join('')}</div>` : ''}</div>
      ${info ? `${onPick ? `<p class="on-pick">${t('On','На')} ${esc(title)} · ${onPick.games} ${t('of','из')} ${info.last50.matches} ${t('games','игр')} · ${onPick.wins}${t('W','В')} ${onPick.games-onPick.wins}${t('L','П')}</p>` : ''}
        ${period(20,info.last20)}${period(50,info.last50)}` : `<p>${esc(status[row.status] || 'History unavailable')}</p>`}</article>`;
  }).join('')}</div>`;
}
const positionNames = { '1': 'Carry', '2': 'Mid', '3': 'Offlane', '4': 'Soft support', '5': 'Hard support' };
const comfortNames = { 1: 'Learning', 2: 'Comfortable', 3: 'Signature' };
function signedValue(value) {
  const number = Number(value) || 0;
  return `${number > 0 ? '+' : number < 0 ? '−' : '±'}${Math.abs(number).toFixed(1)}`;
}
function numberLabel(value) { return Number(value || 0).toLocaleString(fmtLocale()); }
function insightCard(insight) {
  const key = `insight-${Number(insight.heroId)}`;
  const actions = (insight.positions || []).map(position => button(`Add to ${positionNames[position]}`, 'insight-add',
    { small: true, key, extra: `data-id="${Number(insight.heroId)}" data-positions="${position}"` }));
  if (insight.kind === 'add-pool') actions.push(button('Pool only', 'insight-add', { small: true, subtle: true, key, extra: `data-id="${Number(insight.heroId)}" data-positions=""` }));
  actions.push(button('Dismiss', 'insight-dismiss', { small: true, subtle: true, extra: `data-key="${esc(insight.key)}"` }));
  return `<div class="insight">${imageHtml(hero(insight.heroId), 'insight-image')}<div class="insight-copy"><p>${esc(insight.text)}</p><div class="insight-actions">${actions.join('')}</div></div></div>`;
}
function heroLabel(id) { return esc(heroName(id)); }
function pairFigure(row) {
  return row ? `${row.rate}% · ${numberLabel(row.games)} games · ${signedValue(row.delta)}` : 'not measured yet';
}
function personalLine(evidence) {
  const record = evidence?.personal;
  const own = record ? `${t('You','Вы')} · ${record.wins}–${record.games - record.wins} ${t(record.period, { 'last-year':'за год',recent:'недавние игры',imported:'из истории' }[record.kind] || record.period)}${record.small ? t(' (small sample)',' (мало игр)') : ''}` : '';
  const versus = (evidence?.meVs || []).map(row => `${t('vs','против')} ${heroName(row.heroId)} ${row.wins}–${row.games - row.wins}`).join(' · ');
  const comfort = evidence?.comfort?.level ? `${t('Comfort ', 'Опыт · ')}${localText(comfortNames[evidence.comfort.level])}${evidence.comfort.source === 'auto' ? t(' (auto)',' (авто)') : ''}` : '';
  return [own, versus, comfort].filter(Boolean).join('  •  ');
}
function countersLine(evidence) {
  const rows = evidence?.counters || [];
  return rows.length && snapshot.state.enemies.length < 5 && snapshot.state.matchType !== 'bots'
    ? `<p class="reco-counters" title="Heroes the enemy can still pick that beat this one, most picked first">${t('Open counters:', 'Доступные контрпики ·')} ${rows.map(row => `${esc(heroName(row.heroId))} ${signedValue(row.delta)}`).join(' · ')}</p>` : '';
}
// Keep the original in history. Only simple emphasis is allowed in the displayed answer.
function answerText(text) {
  return esc(text).replace(/^#{1,4}\s+(.+)$/gm, '<strong>$1</strong>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
}
function autoControls() {
  return `<div class="advice-actions">
    <div class="bar-auto"><button type="button" class="switch${snapshot.state.autoAsk ? ' on' : ''}" role="switch" aria-checked="${!!snapshot.state.autoAsk}" aria-label="${t('Ask ChatGPT on every pick','Спрашивать ChatGPT после пиков')}" data-action="toggle-auto-ask"></button>${t('Auto ask','Автозапрос')}</div>
    ${button(t('Preview prompt','Запрос'), 'preview-prompt', { icon: 'eye', small: true })}${askButton(true)}
  </div>`;
}

function recommendationsPanel() {
  const rows = snapshot.recommendations || [];
  const { state, chat, plan, live } = snapshot;
  if (plan) return planPanel(plan);
  const { first, rest, leader, ai, held } = heroFocus(snapshot, inspectId);
  const poolOnly = !ai && snapshot.unrankedPool;
  const reply = chat?.reply;
  const late = live?.tooLate && !ai;
  const status = chat?.limit ? t('ChatGPT usage limit','Лимит запросов ChatGPT') : chat?.refreshing ? t('Updating with ChatGPT…','ChatGPT обновляет совет…') : late ? t('Time is short','Мало времени') :
    chat?.error || (chat?.cancelled ? t('Stopped','Остановлено') : chat?.stale ? t('Draft changed','Драфт изменился') :
    reply && !leader?.advice ? t('No valid ChatGPT pick','Нет доступного пика от ChatGPT') : '');
  const label = held ? t('Your choice','Ваш выбор') : first !== leader ? t('Alternative','Альтернатива')
    : ai ? t('ChatGPT’s pick','Выбор ChatGPT') : poolOnly ? t('Available heroes','Доступные герои') : t('Local shortlist','Локальный расчёт');
  const total = state.allies.length + state.enemies.length;
  const controls = `<div class="chat-head">${!rows.length ? `<span class="chat-label">${label}</span>` : ''}
    <span class="source-count">${total}/10 · ${esc(languageRoles()[state.role])}</span>
    ${status ? `<span class="chat-note${late ? ' deadline' : ''}" title="${esc(status)}">${chat?.refreshing ? '<span class="loading-indicator"></span>' : ''}${esc(status)}</span>` : ''}
    ${autoControls()}</div>`;
  const release = releaseMessage(snapshot, heroName);
  const notice = release ? `<div class="released" role="status">${esc(release)}
    ${snapshot.released.reason === 'ally' && state.allies.includes(snapshot.released.id) ? button(t('This is me','Это я'),'my-hero',{small:true,extra:`data-id="${snapshot.released.id}"`}) : ''}
    ${button(t('Dismiss','Скрыть'),'unpin',{small:true,subtle:true})}</div>` : '';
  if (state.allies.length >= 5) return notice + teamCompletePanel();
  if (!rows.length) return `<section class="pick-summary">${controls}${notice}<div class="feature empty-recommendations">
    <h2>${state.heroPool.length ? t('No heroes available for this position','Нет доступных героев на этой позиции') : t('Choose your hero pool','Соберите пул героев')}</h2>
    <p>${state.heroPool.length ? t('Change your position or check the picks and bans.','Смените позицию или проверьте пики и баны.') : t('Import your Dota layout or select heroes by hand.','Импортируйте сетку Dota или добавьте героев вручную.')}</p>
    ${button(t('Hero pool','Мой пул'),'view',{primary:true, extra:'data-view="pool"'})}</div></section>`;
  const id = first.heroId;
  const detail = rationale(snapshot, first, heroName);
  const problem = (chat?.stale ? [] : reply?.problems || []).map(row =>
    `<p class="chat-problem">${esc(row.heroId ? heroName(row.heroId) : row.name)} ${row.problem === 'taken' ? t('is already picked or banned.','уже выбран или в бане.') : t('is unavailable for this position.','недоступен для этой позиции.')}</p>`).join('');
  const local = snapshot.localLeader;
  const difference = ai && local && local !== id && !snapshot.unrankedPool ? t('Local leader','По статистике') + ' · ' + heroName(local) : '';
  const why = held ? t('Paste the name into Dota search and confirm your pick there.', 'Вставьте имя в поиск Dota и подтвердите выбор в игре.') : detail.why;
  const warning = held ? t('Waiting for your pick in Dota','Ждём подтверждения в Dota') : detail.risk;
  const other = rest.map(row => {
    const info = rationale(snapshot, row, heroName);
    const desc = row === leader ? t('Top suggestion','Главный совет') : info.stamp || info.stat || info.record || t('Available','Доступен');
    return `<article class="backup">
      <button type="button" class="inspect" data-action="inspect" data-id="${row.heroId}" data-focus="inspect-${row.heroId}">
        ${imageHtml(hero(row.heroId),'backup-image')}<span><b>${heroLabel(row.heroId)}</b><small>${esc(desc)}</small></span>${icon('arrow')}</button>
      <button type="button" data-action="copy-hero" data-id="${row.heroId}" title="${t('Copy name','Скопировать имя')}" aria-label="Copy ${heroLabel(row.heroId)}">${icon('copy')}</button>
    </article>`;
  }).join('');
  const full = reply?.text ? `<button type="button" class="chat-toggle" data-action="toggle-chat-text" aria-expanded="${chatTextOpen}">${chatTextOpen ? t('Hide answer','Скрыть ответ') : chat.stale ? t('Show previous answer','Прошлый ответ') : t('Full answer','Весь ответ')}</button>` : '';
  const sample = held ? [detail.stat, detail.record].filter(Boolean).join(' · ') : detail.summary;
  return `<section class="chat-answer pick-summary${chat?.stale ? ' stale' : ''}" aria-live="polite">
    ${controls}${notice}
    <div class="feature chat-pick">
      <div class="feature-art">${imageHtml(hero(id),'chat-pick-image')}${detail.stamp && (detail.reason || held) ? `<span class="stamp">${esc(detail.stamp)}</span>` : ''}</div>
      <div class="feature-body">
        <div class="chat-label kicker">${label}</div>
        <h1 class="chat-pick-name${heroName(id).length > 13 ? ' long-name' : ''}">${heroLabel(id)}</h1>
        ${sample || difference ? `<div class="feature-stats">${esc(sample)}${difference ? `<span>${esc(difference)}</span>` : ''}</div>` : ''}
        <p class="hero-why">${esc(why)}</p>
        ${warning ? `<p class="hero-risk">${!held ? `<b>${t('Risk','Риск')}</b> ` : ''}${esc(warning)}</p>` : ''}
        <div class="feature-actions">
          ${held ? button(t('Unpin','Открепить'), 'unpin') :
            `<button type="button" class="pick-green" data-action="prepare" data-id="${id}" data-focus="prepare-${id}" title="${t('Pin and copy the name. Confirm your pick in Dota.','Закрепить и скопировать имя. Подтвердите пик в Dota.')}">${t('Pick','Пикнуть')} ${heroLabel(id)}</button>`}
          <button type="button" class="copy-hero" data-action="copy-hero" data-id="${id}" aria-label="Copy ${heroLabel(id)}">${icon('copy')}${t('Copy name','Имя для поиска')}</button>
          ${inspectId && !held ? button(t('Back to leader','К лидеру'),'inspect',{small:true}) : ''}
          ${full}
        </div>
        ${held ? '' : `<small class="pick-help">${t('Copies the name · confirm in Dota','Копирует имя · подтверждение в Dota')}</small>`}
      </div>
    </div>
    ${other ? `<div class="chat-backups">${other}</div>` : ''}
    ${problem}
    ${chatTextOpen && reply?.text ? `<div class="chat-text">${answerText(reply.text)}</div>` : ''}
  </section>`;
}
/** The game plan stays separate from the pick shortlist. */
function chatPanel() {
  const chat = snapshot.chat;
  if (!chat) return '';
  const status = snapshot.integration?.chatGPT || {};
  const reply = chat.reply;
  const time = value => value ? new Date(value).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
  const working = chat.working;
  const label = reply && chat.refreshing ? 'updating…'
    : chat.limit ? 'usage limit' : chat.error ? 'update failed' : chat.cancelled ? 'stopped' : chat.stale ? 'previous draft state'
      : reply?.done ? `${t('answered', 'ответ в')} ${time(reply.at)}` : working ? `${chat.auto ? 'auto · ' : ''}${status.status === 'thinking' ? 'thinking…' : 'asking…'}` : '';
  let body = '';
  if (reply?.plan) {
    body = `<p class="chat-plan">${esc(reply.plan)}</p>`;
  } else if (reply?.done) {
    body = '<p class="chat-note">The answer has no PLAN line. Read it below.</p>';
  } else {
    body = `<p class="chat-note${chat.error ? ' error' : ''}">${working ? '<span class="loading-indicator" aria-hidden="true"></span>' : ''}<span>${esc(chat.error || status.message || 'Waiting for ChatGPT.')}</span></p>`;
  }
  const update = reply && chat.refreshing ? 'Showing the last answer while the draft advice updates.'
    : reply && chat.error ? chat.error : reply && chat.stale ? 'This answer was based on an earlier draft state.' : '';
  const revision = update ? `<p class="chat-note chat-revision" role="status">${esc(update)}</p>` : '';
  const full = reply?.text ? `<button type="button" class="chat-toggle" data-action="toggle-chat-text" aria-expanded="${chatTextOpen}">${chatTextOpen ? 'Hide' : 'Show'} the full answer</button>${chatTextOpen ? `<div class="chat-text">${answerText(reply.text)}</div>` : ''}` : '';
  return `<section class="chat-answer${chat.stale ? ' stale' : ''}" aria-live="polite"><div class="chat-head"><span class="chat-label">${icon('spark')}ChatGPT · game plan</span><span class="chat-state">${esc(label)}</span></div>${body}${revision}${full}</section>`;
}
/** A tag on the shortlist card that ChatGPT named, while its answer is current. */
function chatTag(advice) {
  if (advice === 'pick') return '<span class="chat-tag">ChatGPT’s pick</span>';
  return advice === 'backup' ? '<span class="chat-tag backup">ChatGPT backup</span>' : '';
}
function logPanel() {
  const log = snapshot.log;
  if (!log?.logged) return '';
  const record = row => `${row.wins}–${row.losses}`;
  const settled = log.settled && snapshot.state.uiLocale === 'ru' ? `Первый совет · ${record(log.first)}. Другой из топ-5 · ${record(log.topFive)}. Остальные · ${record(log.other)}.`
    : log.settled ? `Took the #1 suggestion: ${record(log.first)} · another top-5 hero: ${record(log.topFive)} · anything else: ${record(log.other)}.`
    : 'Results appear once your matches reach OpenDota.';
  const chat = log.asked && log.settled && snapshot.state.uiLocale === 'ru' ? ` По совету ChatGPT · ${record(log.tookChat)}. Другой герой · ${record(log.ignoredChat)}.` : log.asked && log.settled ? ` When you asked ChatGPT: took its pick ${record(log.tookChat)} · took another hero ${record(log.ignoredChat)}.` : '';
  const day = value => new Date(value).toLocaleDateString(fmtLocale(), { month: 'short', day: 'numeric' });
  const outcome = { win: ['won', 'Won'], loss: ['lost', 'Lost'], unknown: ['none', 'No result'] };
  const rows = (log.recent || []).map(row => {
    const [cls, label] = outcome[row.result] || ['waiting', 'Waiting'];
    const said = row.chatPick ? (row.chatPick === row.myHero ? t('ChatGPT’s pick','По совету ChatGPT') : `${t('ChatGPT said','Выбор ChatGPT ·')} ${heroName(row.chatPick)}`) : '';
    const detail = [day(row.at), row.rank ? t(`#${row.rank} on the shortlist`, `№${row.rank} в списке`) : t('not on the shortlist','вне списка'), said].filter(Boolean).join(' · ');
    const analyze = row.matchId && ['win', 'loss'].includes(row.result)
      ? `<button class="log-review" type="button" data-action="advice-history" data-match="${esc(row.matchId)}" title="Review this match in Draft Desk">Analyze</button>` : '';
    return `<li class="log-row">${imageHtml(hero(row.myHero), 'log-image')}<span class="log-hero">${esc(heroName(row.myHero))}<small>${esc(detail)}</small></span><span class="log-result ${cls}">${label}</span>${analyze}<button type="button" class="log-review" data-action="review-draft" data-key="${esc(row.key)}" title="Save this draft with its numbers as a file and open a new Codex chat about it" ${busy.has('review-draft') ? 'disabled' : ''}>Codex</button></li>`;
  }).join('');
  const recent = rows ? `<button type="button" class="chat-toggle" data-action="toggle-log" aria-expanded="${logOpen}">${logOpen ? 'Hide' : 'Show'} recent drafts</button>${logOpen ? `<ol class="log-list">${rows}</ol>` : ''}` : '';
  return `<section class="meta-picks draft-log"><div class="meta-picks-heading"><h3>Your draft log</h3><span>${numberLabel(log.logged)} ${log.logged === 1 ? 'draft' : 'drafts'}</span></div><p>${esc(localText(settled) + chat)}${log.waiting ? t(` ${numberLabel(log.waiting)} waiting for a result.`, ` Ждём результатов · ${numberLabel(log.waiting)}.`) : ''}</p>${recent}</section>`;
}
function banPanel() {
  const rows = (snapshot.bans || []).slice(0, 10);
  if (!rows.length) return '';
  const position = snapshot.state.role !== 'any' ? (positionNames[snapshot.state.role] || 'position') : 'pool';
  return `<section class="ban-helper"><div class="meta-picks-heading"><h3>Ban helper</h3><span>before picks</span></div><ol>${rows.map(row => `<li title="${esc(`${heroName(row.heroId)}: picked in ${row.pickRate}% of matches, ${row.rate}% win rate in ${numberLabel(row.games)} games. Against your ${position} heroes: ${signedValue(row.threat)} points beyond what win rates predict (${row.measured} measured).`)}"><div class="ban-line"><span>${heroLabel(row.heroId)}${row.fromList ? '<small class="from-list">your list</small>' : ''}</span><span>${row.pickRate}% ${t('picked','пиков')} · ${row.rate}% ${t('win','побед')}</span></div>${row.worst.length ? `<div class="ban-worst">${t('Hurts your','Силен против')} ${row.worst.map(item => `${heroLabel(item.heroId)} ${signedValue(item.delta)}`).join(', ')}</div>` : ''}</li>`).join('')}</ol><p>${t(`Order: how often it is picked × (win rate above 50% + how much more it beats your ${esc(position)} heroes than expected).`, 'Частота пика × (винрейт сверх 50% + преимущество против ваших героев).')}</p></section>`;
}
function planPanel(plan) {
  const h = hero(plan.heroId);
  const evidence = plan.evidence || {};
  const position = plan.position ? `${plan.position} · ${t(positionNames[plan.position], languageRoles()[plan.position])}${plan.positionBasis === 'selected' ? '' : ' (guessed)'}` : 'Position not set';
  const statLine = evidence.hero ? `${localText(evidence.hero.scope)} · ${evidence.hero.rate}% ${t('in','за')} ${numberLabel(evidence.hero.games)} ${t('games','игр')}` : 'No patch statistics for this hero yet';
  const row = (id, figure, note = '') => `<div class="plan-row">${imageHtml(hero(id), 'plan-image')}<span class="plan-name">${heroLabel(id)}${note ? `<small>${esc(note)}</small>` : ''}</span><span class="plan-figure">${esc(figure)}</span></div>`;
  const lane = plan.lane ? `<section class="plan-section"><h3>${esc(plan.lane)}</h3>${plan.opponents.length ? plan.opponents.map(item => row(item.heroId, pairFigure(item.vs), `${item.sure ? t('likely','вероятно') : t('maybe','возможно')} ${t('pos','поз.')} ${item.position}`)).join('')
    : `<p class="muted small">${plan.openEnemySlots ? 'Your lane opponents are not picked yet.' : 'No enemy fits the opposing lane in the position guide.'}</p>`}${plan.partner ? row(plan.partner.heroId, pairFigure(plan.partner.with), `${t('with you · pos','с вами · поз.')} ${plan.partner.position}`) : ''}</section>` : '';
  const others = plan.others.length ? `<section class="plan-section"><h3>Against the rest</h3>${plan.others.map(item => row(item.heroId, pairFigure(item.vs), item.position ? `${t('likely pos','вероятно поз.')} ${item.position}` : '')).join('')}</section>` : '';
  const personal = personalLine(evidence);
  const laneWith = plan.partner ? (t('Partner','Напарник') + ' · ' + heroName(plan.partner.heroId)) : '';
  const opposition = (plan.opponents || []).map(r => heroName(r.heroId) + (r.sure ? '' : '?')).join(', ');
  return `<section class="plan-panel">
    <div class="chat-head"><h2>${t('Your pick','Ваш герой')}</h2>${autoControls()}</div>
    <div class="feature">
      <div class="feature-art">${imageHtml(h,'chat-pick-image')}<span class="stamp">${esc(plan.lane || position)}</span></div>
      <div class="feature-body">
        <div class="kicker">${t('Game plan','План игры')}</div><h1 class="${heroName(plan.heroId).length > 13 ? 'long-name' : ''}">${heroLabel(plan.heroId)}</h1>
        <p class="feature-stats">${esc(laneWith)}${opposition ? `<span>${t('Likely opponents','Вероятные соперники')} · ${esc(opposition)}</span>` : ''}</p>
        ${chatPanel() || `<p class="hero-why">${esc(statLine)}</p>`}
        <div class="plan-actions">
          ${button(t('Review in Codex','Разобрать в Codex'), 'review-draft', { small: true, icon: 'file' })}
          <button type="button" class="button text-button small-button plan-unmark" data-action="my-hero" data-id="">${t('Not me','Не мой герой')}</button>
        </div>
      </div>
    </div>
    <div class="matchups"><section class="plan-facts"><h3>${esc(position)}</h3><p>${esc(statLine)}</p>${signalsView(evidence.signals)}${personal ? `<p>${esc(personal)}</p>` : ''}</section>${lane}${others}</div>
    ${countersLine(evidence)}
    <p class="plan-note">${t('Whole-match results. Lane assignments are estimates.', 'Результаты за весь матч. Расстановка по линиям предположительная.')}</p>
  </section>`;
}
function teamCompletePanel() {
  return `<aside class="panel recommendations"><div class="panel-header"><div class="panel-title">${icon('spark')}<h2>Your team is complete</h2></div><span class="count-badge">5 / 5</span></div><div class="empty-recommendations"><h3>Which hero is yours?</h3><p>Mark your hero for a lane plan, and to log this draft against the shortlist.</p><div class="pick-me-list">${snapshot.state.allies.map(id => `<button type="button" class="pick-me" data-action="my-hero" data-id="${Number(id)}">${imageHtml(hero(id), '')}<span>${heroLabel(id)}</span></button>`).join('')}</div></div></aside>`;
}
function evidencePanel() {
  if (snapshot.plan || snapshot.state.allies.length >= 5) return '';
  const recommendations = snapshot.recommendations || [];
  if (!recommendations.length) return banPanel();
  const ai = recommendations[0]?.advice === 'pick';
  const stats = snapshot.stats || {};
  const role = snapshot.state.role;
  // A hero you play for this position but left out of its group.
  const missing = role !== 'any' ? (snapshot.insights || []).filter(item => item.positions?.includes(role)).slice(0, 2) : [];
  const scope = stats.meta?.scope?.label;
  const rankingNote = snapshot.state.uiLocale === 'ru' ? (snapshot.unrankedPool ? 'Пока недостаточно данных для сравнения.' : `Локальный рейтинг суммирует разницу в винрейте в процентных пунктах${scope ? ' · ' + localText(scope) : ''}.`) : snapshot.unrankedPool ? 'No local ranking data for these heroes.'
    : snapshot.state.matchType === 'bots' ? 'Local order uses patch win rates, then your own games.'
    : `Local scores combine measured differences${scope ? ` for ${scope}` : ''} in percentage points.`;
  return `<aside class="panel recommendations"><div class="panel-header"><div class="panel-title">${icon('spark')}<h2>Your shortlist</h2></div><span class="count-badge" title="${esc(stats.meta ? `${numberLabel(stats.meta.matches)} ranked matches on ${stats.meta.patch}` : '')}">${scope ? esc(scope.toUpperCase()) : recommendations.length ? `${Math.min(recommendations.length, 5)} SUGGESTIONS` : 'FROM YOUR POOL'}</span></div>${banPanel()}<div class="reco-list">${recommendations.map((rec, index) => {
    const h = hero(rec.heroId);
    const evidence = rec.evidence || {};
    const subtitle = role !== 'any' ? `${role} · ${roles[role] || 'Selected position'}` : (h?.roles || []).slice(0, 2).join(' · ');
    const reasons = Array.isArray(rec.reasons) ? rec.reasons : [];
    const cautions = Array.isArray(rec.cautions) ? rec.cautions : [];
    const statLine = evidence.hero ? `${evidence.hero.scope} · ${evidence.hero.rate}% in ${numberLabel(evidence.hero.games)} games`
      : stats.loadingMeta ? 'Loading patch statistics…' : 'No patch statistics for this hero yet';
    const personal = personalLine(evidence);
    const notes = reasons.slice(0, 2).map(reason => `<li title="${esc(reason)}">${esc(reason)}</li>`).join('')
      + cautions.slice(0, 1).map(reason => `<li class="caution" title="${esc(reason)}">${esc(reason)}</li>`).join('');
    const counterNotes = (rec.counterNotes || []).map(note => `<p class="reco-stats">${esc(note)}</p>`).join('');
    const tag = rec.fits === false ? 'OFF-ROLE' : snapshot.unrankedPool || snapshot.state.matchType === 'bots' ? '' : signedValue(rec.edge);
    const open = expandedHero === null ? index === 0 && !compactDraft.matches : expandedHero === rec.heroId;
    const record = evidence.personal ? `${t('You','Вы')} ${evidence.personal.wins}–${evidence.personal.games - evidence.personal.wins}` : '';
    const statsLine = [evidence.hero ? `${evidence.hero.rate}%${compactDraft.matches && record ? ' patch WR' : ` · ${numberLabel(evidence.hero.games)} games`}` : subtitle, record].filter(Boolean).join(' · ');
    return `<article class="reco-card${open ? ' expanded' : ''}" data-hero="${rec.heroId}">
      <button type="button" class="reco-top" data-action="toggle-evidence" data-id="${rec.heroId}" data-focus="evidence-${rec.heroId}" aria-expanded="${open}" aria-label="Details for ${heroLabel(rec.heroId)}">
      <span class="reco-rank">${snapshot.unrankedPool && !ai ? '' : index + 1}</span>${imageHtml(h, 'reco-image')}
      <span class="reco-copy"><span class="reco-name">${heroLabel(rec.heroId)}</span>${chatTag(rec.advice)}<span class="reco-role" title="${esc(statLine)}">${esc(statsLine)}</span>${rec.hoveredBy && !open ? '<span class="hover-warning">Teammate hovering</span>' : ''}</span>
      ${tag ? `<span class="fit-tag" title="Local score in percentage points">${esc(tag)}</span>` : ''}${icon('arrow','disclosure')}</button>
      ${open ? `<div class="reco-detail">${evidence.hero && !(compactDraft.matches && record) ? '' : `<p class="reco-evidence">${esc(statLine)}</p>`}${signalsView(evidence.signals)}${notes ? `<ul class="reco-reasons">${notes}</ul>` : ''}${counterNotes}${countersLine(evidence)}${personal ? `<p class="reco-stats">${esc(personal)}</p>` : ''}</div>` : ''}</article>`;
  }).join('')}</div>${missing.length ? `<div class="reco-insights">${missing.map(insightCard).join('')}</div>` : ''}<div class="recommendation-footer">${icon('info')}<span>${ai ? t('ChatGPT’s choices come first. ', 'Сначала показаны герои, которых выбрал ChatGPT. ') : ''}${esc(rankingNote)}</span></div></aside>`;
}
function signalsView(data) {
  if (!data) return '';
  const tag = (label, value) => value ? `<div><span>${esc(label)}</span><strong>${value.rate}%</strong><span>${numberLabel(value.games)} games</span></div>` : '';
  return `<div class="meta-signals">
    ${tag('Pos ' + data.position?.role + ' · STRATZ, all ranks', data.position)}
    ${tag('Pos ' + data.high?.role + ' · Immortal, ' + data.high?.days + 'd', data.high)}
    ${tag('3d · all positions', data.three)}${tag('7d · all positions', data.seven)}
    ${data.pickChange != null ? `<small>${t('Pick rate','Частота пика')} ${data.three.picked}% · ${signedValue(data.pickChange)} ${t('pp vs previous 3 days','п. п. к предыдущим 3 дням')}</small>` : ''}
  </div>`;
}
function metaPicks(stats) {
  const rows = snapshot.metaRecommendations || [];
  const override = (snapshot.state.patch || '').trim().toLowerCase();
  const status = stats.loadingMeta ? 'Collecting ranked matches for this patch…' : stats.metaError
    ? 'Patch statistics couldn’t refresh. See Connections.' : 'Waiting for patch statistics.';
  const available = override && override !== stats.meta?.patch
    ? 'The patch override differs from the stored matches.' : 'No available heroes meet the 20-game minimum.';
  return `<section class="meta-picks"><div class="meta-picks-heading"><h3>Strongest this patch in your pool</h3>${stats.patch ? `<span>${esc(stats.patch.name)}</span>` : ''}</div>
    ${rows.length ? `<ol>${rows.map(row => {
      const pos = row.signals?.position;
      return `<li><span>${esc(heroName(row.heroId))}</span><span>${pos ? 'P' + pos.role + ' · ' + pos.rate + '%' : 'All · ' + (row.wins / row.games * 100).toFixed(1) + '%'} · ${numberLabel(pos?.games || row.games)} games</span></li>`;
    }).join('')}</ol>
      <p>${numberLabel(stats.meta.matches)} ranked matches · ${esc(stats.meta.scope?.label || 'All ranks')} · through ${esc(adviceTime(stats.meta.newest * 1000))}</p>
      ${rows.some(r => r.signals?.position) ? '<p>P1–5 show STRATZ role rates across ranks. All shows the rank sample across positions.</p>' : ''}`
    : `<p>${esc(stats.meta ? available : status)}</p>`}</section>`;
}

function visionInfo() {
  const vision = snapshot.integration?.vision || { enabled: false, status: 'off', message: 'Read hero picks from the visible Dota window.', calibrated: false, slots: [] };
  return { ...vision, frameSize: vision.frameSize || vision.frame || null };
}
function visionStatusLabel(vision = visionInfo()) {
  return ({ off: 'Off', waiting: 'Waiting for Dota', scanning: 'Reading the draft', tracking: 'Reading visible picks', 'needs-calibration': 'Set up your pick slots', error: 'Needs attention' })[vision.status] || 'Waiting';
}
function visionDraftStrip() {
  const vision = visionInfo();
  const gsi = snapshot.integration?.gsi || {};
  const slots = vision.slots || [];
  const read = slots.filter(slot => slot.confirmed && slot.heroId).length;
  const needsSide = vision.enabled && !['radiant', 'dire'].includes(snapshot.state.side);
  const feedOff = !gsi.configured;
  const optionMissing = gsi.configured && gsi.launchOptionSet === false && !gsi.lastReceivedAt;
  // Without your side, read picks can't be split into teams: say so instead of a generic scan message.
  const message = needsSide && snapshot.state.uiLocale === 'ru' ? 'Выберите сторону, чтобы разделить союзников и соперников. GSI может передавать сторону автоматически.' : needsSide
    ? `Your side is unknown, so read picks can’t be split into your team and the enemy. Choose your side${feedOff ? ', or enable the game feed so Dota reports it (then restart Dota)'
      : optionMissing ? ', or add -gamestateintegration to Dota’s launch options in Steam and restart Dota so it reports your side' : ''}.`
    : vision.message || (vision.enabled ? 'Keep the Dota picking screen visible.' : 'Turn on to read the visible pick strip.');
  const live = snapshot.live || {};
  const total = snapshot.state.allies.length + snapshot.state.enemies.length;
  const count = [`${total}/10 ${t('on board','на доске')}`, vision.enabled && slots.length ? t(`${read} of 10 picks read from screen`, `с экрана ${read}/10`) : ''].filter(Boolean).join(' · ');
  const context = [live.detectedMode && 'Ranked', live.detectedRole && `Pos ${live.detectedRole}`].filter(Boolean);
  const conflict = (live.detectedMode && live.detectedMode !== snapshot.state.matchType) || (live.detectedRole && live.detectedRole !== snapshot.state.role);
  const info = context.length ? `<span class="vision-state${conflict ? ' conflict' : ' active'}">${conflict ? 'Check settings · ' : ''}Dota · ${esc(context.join(' · '))}</span>` : '';
  const sides = needsSide ? `${button('Radiant', 'set-side', { small: true, key: 'side-radiant', extra: 'data-side="radiant"' })}${button('Dire', 'set-side', { small: true, key: 'side-dire', extra: 'data-side="dire"' })}` : '';
  const feed = vision.enabled && feedOff ? button('Enable game feed', 'install-gsi', { small: true, icon: 'signal' }) : '';
  return `<section class="vision-draft-strip${vision.status === 'error' ? ' has-error' : ''}${needsSide ? ' needs-side' : ''}" aria-label="Automatic draft recognition"><div class="vision-strip-icon">${icon('eye')}</div><div class="vision-strip-copy"><div><strong>Screen recognition</strong><span class="vision-state ${vision.status === 'tracking' ? 'active' : ''}">${esc(needsSide ? 'Choose your side' : visionStatusLabel(vision))}</span>${info}</div><p title="${esc(localText(message))}">${esc(count)} · ${esc(vision.enabled ? localText(message) : t('Screen reading is off. Turn it on to follow visible picks.', 'Включите распознавание для автоматического обновления пиков.'))}</p></div><div class="vision-strip-actions">${sides}${feed}${button('Calibrate', 'vision-calibrate', { small: true, icon: 'camera' })}<button type="button" class="switch${vision.enabled ? ' on' : ''}" role="switch" aria-checked="${!!vision.enabled}" aria-label="Automatic draft recognition" data-action="vision-toggle" ${busy.has('vision-toggle') ? 'disabled' : ''}></button></div></section>`;
}
function visionSlotsHtml() {
  const vision = visionInfo();
  return `<div class="vision-slot-groups">${['radiant', 'dire'].map(team => `<div><div class="vision-team-label ${team}">${team === 'radiant' ? 'Radiant' : 'Dire'}</div><div class="vision-slot-row">${Array.from({ length: 5 }, (_, index) => {
    const slot = (vision.slots || []).find(item => item.team === team && item.index === index);
    const recognized = slot?.confirmed === true;
    const status = recognized ? (slot.reason?.startsWith('Last confirmed') ? 'held' : 'confirmed')
      : slot?.status === 'candidate' ? (slot.stable ? 'preview' : `checking ${slot.stableFrames}/3`) : slot?.status || 'unknown';
    const confidence = Number(slot?.score);
    const confidenceLabel = Number.isFinite(confidence) && confidence > 0 ? `${Math.round(confidence <= 1 ? confidence * 100 : confidence)}% image match` : '';
    const label = slot?.heroId ? heroName(slot.heroId) : 'Unknown';
    return `<div class="vision-mini-slot${recognized ? ' recognized' : ''}" title="${esc(`${team} ${index + 1}: ${label} · ${status}${confidenceLabel ? ` · ${confidenceLabel}` : ''}${confidenceLabel ? ` · margin ${Number(slot.margin || 0).toFixed(2)}` : ''}${slot?.reason ? ` · ${slot.reason}` : ''}`)}"><span class="vision-slot-number">${index + 1}</span><strong>${esc(label)}</strong><span>${esc(status.replaceAll('-', ' '))}</span>${confidenceLabel ? `<small>${esc(confidenceLabel)}</small>` : ''}</div>`;
  }).join('')}</div></div>`).join('')}</div>`;
}
const toggle = (label, subtitle, on, action) => `<div class="toggle-row"><div><div class="toggle-label">${label}</div><div class="toggle-subtitle">${subtitle}</div></div><button type="button" class="switch${on ? ' on' : ''}" role="switch" aria-checked="${!!on}" aria-label="${label}" data-action="${action}"></button></div>`;
function visionConnectionCard() {
  const vision = visionInfo();
  return `<section class="panel connection-card vision-card"><div class="panel-header"><div class="panel-title">${icon('eye')}<h2>Automatic draft recognition</h2></div><div class="vision-header-status"><span class="vision-state ${vision.status === 'tracking' ? 'active' : ''}">${esc(visionStatusLabel(vision))}</span><button type="button" class="switch${vision.enabled ? ' on' : ''}" role="switch" aria-checked="${!!vision.enabled}" aria-label="Automatic draft recognition" data-action="vision-toggle" ${busy.has('vision-toggle') ? 'disabled' : ''}></button></div></div><div class="connection-body vision-connection-layout"><div><p>Read hero portraits from Dota’s visible pick strip on this PC. The standard top player strip is found automatically. Calibrate its portrait slots if the layout is not detected.</p><div class="vision-message${vision.status === 'error' ? ' error' : ''}" role="status">${icon(vision.status === 'scanning' ? 'refresh' : 'info', vision.status === 'scanning' ? 'busy-icon' : '')}<span>${esc(vision.message || 'Open the Dota picking screen, then calibrate the top player portrait strip.')}</span></div><dl class="detail-list vision-details"><dt>Pick slots</dt><dd>${vision.calibrated ? esc(vision.layoutProfile || 'Calibrated for your Dota window') : 'Calibration needed'}</dd><dt>Last scan</dt><dd>${vision.lastScannedAt ? esc(new Date(vision.lastScannedAt).toLocaleTimeString()) : 'No scan yet'}</dd>${vision.timings ? `<dt>Scan cost</dt><dd>${Number(vision.timings.totalMs)} ms · capture ${Number(vision.timings.captureMs)} · prepare ${Number(vision.timings.prepareMs)} · match ${Number(vision.timings.matchMs)} · ${Number(vision.timings.reused || 0)} reused</dd>` : ''}<dt>Window size</dt><dd>${vision.frameSize ? `${Number(vision.frameSize.width)} × ${Number(vision.frameSize.height)}` : 'Waiting for a Dota frame'}</dd></dl><div class="connection-actions">${button(vision.calibrated ? 'Recalibrate' : 'Calibrate pick slots', 'vision-calibrate', { small: true, icon: 'camera' })}${button('Scan once', 'vision-scan', { small: true, icon: 'refresh' })}${button('Reset calibration', 'vision-reset', { small: true, disabled: !vision.calibrated })}</div><p class="connection-note">Use the top draft portrait strip. A match needs three stable frames and a visible player-colour lock cue; grey previews and low-confidence matches stay uncertain. Point to a slot for its matching details. A held pick stays on the board while the strip is obscured. Calibration saves coordinates, not your screenshot.</p></div><div class="vision-diagnostics"><span class="field-label">Last screen read</span>${visionSlotsHtml()}<p class="connection-note">Image-match confidence describes portrait recognition, not a win chance. Set Your side on the draft board to map Radiant and Dire to your team.</p>
    ${toggle('Show mini window during drafts', snapshot.integration.miniHotkey === false ? 'Always on top. Ctrl + Shift + F8 is unavailable. Use the Mini window button.' : 'Always on top. Ctrl + Shift + F8 shows or hides it. Closing it keeps it hidden for this draft.', snapshot.state.autoMini !== false, 'toggle-auto-mini')}
    ${toggle(t('Read ban announcements','Распознавать баны из чата'), t('During screen recognition, local Windows OCR checks the draft chat for confirmed bans in English or Russian. Only hero names enter the brief.', 'При распознавании экрана Windows OCR локально ищет сообщения о банах в чате драфта на русском и английском. В бриф попадают только имена героев.'), snapshot.state.readBanChat !== false, 'toggle-ban-chat')}
    ${toggle('Collect public opponent profiles', 'Uses available game IDs and OpenDota. Saves up to 30 completed match rosters locally. Text prompts include anonymous hero stats.', snapshot.state.autoProfiles !== false, 'toggle-auto-profiles')}
    </div></div></section>`;
}
// Dota names and shortcuts are English even if the keyboard is still set to Russian.
function searchHeroes(heroes, input) {
  const ru = 'йцукенгшщзхъфывапролджэячсмитьбю';
  const en = "qwertyuiop[]asdfghjkl;'zxcvbnm,.";
  const text = input.trim().toLowerCase().replace(/[а-я]/g, c => en[ru.indexOf(c)] || c);
  const query = text.replace(/[^a-z0-9]/g, '');
  if (!query) return text ? [] : heroes;
  const alias = Object.hasOwn(snapshot.heroAliases || {}, query) && snapshot.heroAliases[query];
  // A shortcut may also begin another name, e.g. WR and Wraith King. Keep both choices.
  if (alias) return heroes.filter(h => h.localized_name === alias || h.localized_name.toLowerCase().startsWith(query))
    .sort((a, b) => Number(b.localized_name === alias) - Number(a.localized_name === alias));
  return heroes.filter(h =>
    [h.localized_name, (h.name || '').replace(/^npc_dota_hero_/, '')].some(name =>
      name.toLowerCase().replace(/[^a-z0-9]/g, '').includes(query)));
}
function poolView() {
  const state = snapshot.state;
  const layout = selectedLayout();
  const groups = layout?.groups || [];
  let heroes = [...snapshot.heroes];
  if (poolFilter === 'selected') heroes = heroes.filter(h => state.heroPool.includes(h.id));
  else if (poolFilter.startsWith('role:')) heroes = heroes.filter(h => state.heroPool.includes(h.id) && state.rolePools?.[poolFilter.slice(5)]?.includes(h.id));
  else if (poolFilter.startsWith('group:')) heroes = heroes.filter(h => groups.find(g => g.name === poolFilter.slice(6))?.heroIds?.includes(h.id));
  heroes.sort((a, b) => a.localized_name.localeCompare(b.localized_name));
  if (poolSearch.trim()) heroes = searchHeroes(heroes, poolSearch);
  const insights = snapshot.insights || [];
  const insightsPanel = insights.length ? `<section class="insights-panel" aria-label="Suggestions from your ranked games"><div class="insights-heading"><h3>From your ranked games</h3><span>OpenDota · last year</span></div>${insights.map(insightCard).join('')}</section>` : '';
  return `<div class="page-heading"><div><div class="eyebrow">${esc(layout?.name || t("Personal layout", "Личная сетка"))}</div><h1>${t("Hero pool", "Пул героев")}</h1><p>${t("Assign positions and adjust your comfort on each hero.", "Выберите позиции и укажите, насколько уверенно играете на каждом герое.")}</p></div><div class="heading-actions">${button('Import hero layout', 'choose-import', { icon: 'folder', primary: true })}</div></div>
    <div class="pool-layout"><aside class="panel pool-sidebar"><div class="panel-header"><h2>Hero selection</h2>${icon('heroes')}</div><div class="layout-info"><div class="layout-title">${esc(layout?.name || 'Your personal pool')}</div><div class="layout-meta">${layout ? `${layout.heroIds?.length || 0} ${t('heroes in this layout','героев в сетке')}` : 'No Dota layout imported yet.'}</div>${button('Change layout', 'choose-import', { small: true, icon: 'folder' })}</div><div class="group-list"><button type="button" class="group-button${poolFilter === 'all' ? ' active' : ''}" data-action="pool-filter" data-filter="all"><span>All heroes</span><span>${snapshot.heroes.length}</span></button><button type="button" class="group-button${poolFilter === 'selected' ? ' active' : ''}" data-action="pool-filter" data-filter="selected"><span>In my pool</span><span>${state.heroPool.length}</span></button>${['1','2','3','4','5'].map(role => `<button type="button" class="group-button${poolFilter === 'role:'+role?' active':''}" data-action="pool-filter" data-filter="role:${role}"><span>${role} · ${languageRoles()[role]}</span><span>${(state.rolePools?.[role] || []).filter(id => state.heroPool.includes(id)).length}</span></button>`).join('')}${groups.map(group => `<button type="button" class="group-button${poolFilter === `group:${group.name}` ? ' active' : ''}" data-action="pool-filter" data-filter="group:${esc(group.name)}"><span>${esc(group.name)}</span><span>${group.heroIds?.length || 0}</span></button>`).join('')}</div><div class="pool-legend">Click a hero to include them. Numbers 1–5 set the positions you play them in. Comfort starts from your ranked games in the last year; choose a level to override it.</div></aside><section aria-label="Hero pool">${insightsPanel}<div class="toolbar"><label class="search-field">${icon('search')}<input type="search" id="pool-search" data-focus="pool-search" placeholder="Find a hero…" value="${esc(poolSearch)}" aria-label="Search heroes"/></label><span class="pool-count"><strong>${state.heroPool.length}</strong> ${t('in your pool','в пуле')} <span class="muted">· ${t(`${heroes.length} shown`, `на экране ${heroes.length}`)}</span></span></div><div class="pool-grid">${heroes.length ? heroes.map(h => {
      const selected = state.heroPool.includes(h.id);
      const comfort = Number(state.comfort?.[h.id] || 0);
      const auto = snapshot.comfortAuto?.[h.id];
      const autoLabel = auto ? `Auto · ${comfortNames[auto.level]}` : 'Not set';
      const autoTitle = auto ? `${auto.games} ranked games in the last year, ${auto.wins} wins` : 'No ranked games loaded for this hero';
      const positions = ['1', '2', '3', '4', '5'].filter(position => state.rolePools?.[position]?.includes(h.id));
      const toggles = selected ? `<div class="position-toggles" role="group" aria-label="${esc(h.localized_name)} positions">${['1', '2', '3', '4', '5'].map(position => `<button type="button" class="position-toggle${positions.includes(position) ? ' on' : ''}" data-action="hero-position" data-id="${h.id}" data-position="${position}" aria-pressed="${positions.includes(position)}" title="${positionNames[position]}">${position}</button>`).join('')}</div>` : '';
      return `<article class="pool-card${selected ? ' selected' : ''}"><button type="button" class="pool-image-button" data-action="toggle-pool" data-id="${h.id}" aria-label="${selected ? 'Remove' : 'Add'} ${esc(h.localized_name)} ${selected ? 'from' : 'to'} your pool" aria-pressed="${selected}">${imageHtml(h, 'pool-image')}<span class="pool-check">${icon('check')}</span></button><div class="pool-card-bottom"><div class="pool-hero-name">${esc(h.localized_name)}</div>${auto?.games ? `<div class="pool-record">${auto.games} ${t("games","игр")} · ${Math.round(auto.wins / auto.games * 100)}% ${t("wins","побед")}</div>` : ""}${toggles}<label class="comfort-line"><span>COMFORT</span><select data-comfort="${h.id}" aria-label="${esc(h.localized_name)} comfort" title="${esc(autoTitle)}" ${!selected ? 'disabled' : ''}><option value="" ${!comfort ? 'selected' : ''}>${esc(autoLabel)}</option><option value="1" ${comfort === 1 ? 'selected' : ''}>Learning</option><option value="2" ${comfort === 2 ? 'selected' : ''}>Comfortable</option><option value="3" ${comfort === 3 ? 'selected' : ''}>Signature</option></select></label></div></article>`;
    }).join('') : '<div class="empty-state pool-empty"><h3>No heroes here yet</h3>Try another search or add heroes from the full roster.</div>'}</div></section></div>`;
}
/** Your ChatGPT account for Draft Desk: sign in, switch, sign out; how each ask runs. */
function codexCard(integration) {
  const codex = codexInfo();
  const state = snapshot.state;
  const login = codex.login || { status: 'idle' };
  const plan = codex.plan ? ` · ${codex.plan[0].toUpperCase()}${codex.plan.slice(1)}` : '';
  const waiting = login.status === 'waiting';
  const stateLine = !codex.checked ? 'Checking the Codex CLI…' : !codex.available ? 'Codex CLI not found'
    : waiting ? 'Waiting for you to sign in…' : codex.signedIn ? `Signed in${codex.email ? ` as ${codex.email}` : ''}${plan}` : 'Not signed in';
  const live = codex.signedIn && !waiting;
  const actions = codex.checked && !codex.available ? button('Check again', 'codex-refresh', { small: true, icon: 'refresh' })
    : waiting ? `${button('Open the sign-in page', 'codex-open-sign-in', { small: true, icon: 'arrow', disabled: !login.url })}${button('Cancel', 'codex-cancel-sign-in', { small: true })}`
      : codex.signedIn ? `${button('Switch account', 'codex-switch', { small: true, icon: 'refresh' })}${button('Sign out', 'codex-sign-out', { small: true })}`
        : button('Sign in with ChatGPT', 'codex-sign-in', { small: true, primary: true, icon: 'arrow', disabled: !codex.available });
  const message = login.status === 'error' || waiting ? login.message : codex.error;
  const cli = codex.available ? `${codex.version ? `v${codex.version}` : 'Found'}${codex.source ? ` · ${codex.source}` : ''}` : codex.checked ? 'Not found' : 'Checking…';

  return `<section class="panel connection-card codex-card"><div class="panel-header"><div class="panel-title">${icon('spark')}<h2>ChatGPT account</h2></div><kbd class="keycap">Ctrl + Shift + D</kbd></div><div class="connection-body">
    <div class="connection-state${live ? '' : ' warning'}"><span class="status-dot${live ? ' live' : ''}"></span>${esc(stateLine)}</div>
    <p>Draft Desk asks ChatGPT in the background through the Codex CLI, with your ChatGPT account. No window opens: the answer appears on the draft board and in the mini window.</p>
    ${message ? `<p class="connection-note${login.status === 'error' || (!waiting && codex.error) ? ' error' : ''}">${esc(message)}</p>` : ''}
    <div class="connection-actions">${actions}</div>
    <dl class="detail-list"><dt>Codex CLI</dt><dd>${esc(cli)}</dd></dl>
    <div class="codex-settings"><div><span class="field-label">Model</span><button type="button" class="button model-trigger" data-action="choose-model" data-focus="codex-model" aria-haspopup="dialog" aria-label="Choose Codex model"><span>${esc(state.codexModel || 'Codex default')}</span>${icon('arrow')}</button></div>
      ${reasoningFields.map(([key, id, label]) => `<label><span class="field-label">${label}</span><select id="${id}" data-focus="${id}" aria-label="${label} reasoning">${['low', 'medium', 'high'].map(value => `<option value="${value}" ${state[key] === value ? 'selected' : ''}>${value[0].toUpperCase() + value.slice(1)}</option>`).join('')}</select></label>`).join('')}
    </div>
    ${toggle('Ask on every pick', 'Local picks appear immediately. ChatGPT updates the order when its answer matches the draft.', state.autoAsk, 'toggle-auto-ask')}
    ${toggle('Include a Dota screenshot', 'Attach the visible Dota window to each ask.', state.includeScreenshot, 'toggle-screenshot')}
    <div class="connection-actions">${button('Preview prompt', 'preview-prompt', { icon: 'eye', small: true })}${button('Test capture', 'capture-dota', { icon: 'camera', small: true })}</div>
    <p class="connection-note">Draft Desk keeps its own Codex sign-in, separate from the Codex app: signing out here leaves the Codex app signed in. The sign-in page opens in your browser, where Google and other sign-in options work. Each ask counts toward your ChatGPT plan’s Codex usage. ${integration.hotkeyRegistered ? 'Ctrl+Shift+D asks from anywhere.' : 'The global shortcut is unavailable; use Ask ChatGPT.'}</p>
  </div></section>`;
}
function connectionsView() {
  const integration = snapshot.integration || {};
  const installation = integration.installation;
  const gsi = integration.gsi || {};
  const state = snapshot.state;
  const layouts = snapshot.layouts || [];
  const layout = selectedLayout();
  const stats = snapshot.stats || {};
  const statsLoading = stats.loadingMeta || stats.loadingHistory;
  const statsError = [stats.metaError, stats.historyError, stats.error].filter(Boolean).join(' ');
  const totals = stats.heroTotals?.heroes || [];
  const totalGames = totals.reduce((sum, row) => sum + row.games, 0);
  const historyLabel = totals.length ? `${numberLabel(totalGames)} ranked games on ${totals.length} heroes in the last year${stats.history?.matches ? ` · ${stats.history.matches} recent` : ''}`
    : stats.history?.matches ? `${stats.history.matches} ranked All Pick matches`
      : stats.accountId ? 'No public matches loaded' : 'Import a Steam hero layout to identify your account';
  const store = snapshot.store;
  const day = seconds => seconds ? new Date(seconds * 1000).toLocaleDateString(fmtLocale(), { month: 'short', day: 'numeric' }) : '';
  const storeLabel = store?.matches ? `${numberLabel(store.matches)} ranked matches${stats.meta?.oldest ? ` · ${day(stats.meta.oldest)} – ${day(stats.meta.newest)}` : ''}${store.full ? ' · rolling' : ''}` : 'Not collected yet';
  const rankLabel = snapshot.rank ? `${snapshot.rank.label}${stats.meta?.scope?.kind === 'band' ? ` · stats use ${stats.meta.scope.label} (${numberLabel(stats.meta.matches)} matches)` : ' · stats use all ranks until your band has enough matches'}`
    : stats.accountId ? 'Not on your public profile · stats use all ranks' : 'Unknown';
  const catalog = snapshot.catalog;
  const catalogLabel = catalog ? `${catalog.count} heroes · ${catalog.source === 'opendota' ? `OpenDota, checked ${dateLabel(catalog.checkedAt)}` : catalog.source === 'cache' ? `OpenDota list from ${dateLabel(catalog.checkedAt)}` : 'bundled list'}${catalog.added?.length ? ` · new: ${catalog.added.map(item => item.name).join(', ')}` : ''}` : `${snapshot.heroes.length} heroes`;
  return `<div class="page-heading"><div><div class="eyebrow">DRAFT DESK</div><h1>${t("Connections", "Настройки")}</h1><p>${t("Game capture, personal statistics and ChatGPT.", "Распознавание, статистика и подключение ChatGPT.")}</p></div><span class="local-badge"><span class="status-dot live"></span>SETTINGS SAVED ON THIS PC</span></div>
    ${(integration.errors || []).length ? `<div class="error-list">${integration.errors.map(error => esc(typeof error === 'string' ? error : error.message)).join('<br/>')}</div>` : ''}
    <div class="connection-tabs" role="group" aria-label="${t('Settings sections','Разделы настроек')}">${[
      ['all',t('Overview','Обзор')],['game',t('Dota & capture','Dota и захват')],['stats',t('Patch & profile','Мета и профиль')],['ai','ChatGPT']
    ].map(([key,label]) => `<button type="button" data-action="connection-tab" data-group="${key}" aria-pressed="${key === connectionGroup}">${label}</button>`).join('')}</div>
    <div class="connections-grid" data-group="${connectionGroup}">${visionConnectionCard()}<section class="panel connection-card"><div class="panel-header"><div class="panel-title">${icon('folder')}<h2>Steam & hero layouts</h2></div><span class="count-badge">${layouts.length} FOUND</span></div><div class="connection-body"><div class="connection-state${!installation ? ' warning' : ''}"><span class="status-dot${installation ? ' live' : ''}"></span>${installation ? 'Dota installation found' : 'Locate your Dota layout'}</div><p>Import the hero selection you use in Dota, then choose what each category means: a position, your pool, your ban list, or ignore.</p><dl class="detail-list"><dt>Dota 2</dt><dd>${esc(installation?.installPath || 'Not detected')}</dd><dt>Steam</dt><dd>${esc(installation?.steamPath || 'Not detected')}</dd><dt>Current layout</dt><dd>${esc(layout?.name || 'None imported')}</dd></dl><div class="connection-actions">${button('Rescan', 'rescan-layouts', { icon: 'refresh', small: true })}${button('Choose a file', 'choose-file', { icon: 'file', small: true })}${button('Import layout', 'choose-import', { small: true, disabled: !layouts.length })}</div><p class="connection-note">BANS categories become your ban list for the ban helper. Importing a layout replaces your current pool; positions you set on single heroes are kept.</p></div></section>
    <section class="panel connection-card"><div class="panel-header"><div class="panel-title">${icon('signal')}<h2>Dota game feed</h2></div><span class="panel-subtitle">LOCALHOST</span></div><div class="connection-body"><div class="connection-state${gsi.error ? ' warning' : ''}"><span class="status-dot${gsi.lastReceivedAt ? ' live' : ''}"></span>${esc(gsiLabel())}</div><p>Game State Integration sends the draft information Dota makes available to this app on your PC.</p><dl class="detail-list"><dt>Configuration</dt><dd>${gsi.configured ? 'Installed' : 'Not installed'}</dd><dt>Listener</dt><dd>${gsi.listening ? `Ready on port ${esc(gsi.port || '3000')}` : 'Offline'}</dd><dt>Launch option</dt><dd>${gsi.lastReceivedAt || gsi.launchOptionSet ? 'Set' : gsi.launchOptionSet === false ? 'Missing in Steam' : 'Not checked'}</dd><dt>Last update</dt><dd>${gsi.lastReceivedAt ? esc(new Date(gsi.lastReceivedAt).toLocaleTimeString()) : 'Waiting for a game update'}</dd></dl>${gsi.configured && gsi.launchOptionSet === false && !gsi.lastReceivedAt ? '<p class="connection-note error">Steam starts Dota without <code>-gamestateintegration</code>, so Dota sends nothing: no side, phase or picks. Add it below, then restart Dota.</p>' : ''}${gsi.error ? `<p class="connection-note">${esc(gsi.error)}</p>` : ''}<div class="connection-actions">${button(gsi.configured ? 'Reinstall game feed' : 'Enable game feed', 'install-gsi', { icon: 'signal', small: true })}</div><p class="connection-note">In Steam, open Dota 2 → Properties → General → Launch Options. Add <code>-gamestateintegration</code>, then restart Dota. Available pick data depends on the game phase; you can always enter picks manually.</p></div></section>
    ${codexCard(integration)}
    <section class="panel connection-card stats-card"><div class="panel-header"><div class="panel-title">${icon('monitor')}<h2>Patch meta &amp; match history</h2></div></div><div class="connection-body"><div class="connection-state${statsError ? ' warning' : ''}"><span class="status-dot${stats.meta || stats.history?.matches ? ' live' : ''}"></span>${statsLoading ? 'Refreshing ranked data…' : statsError ? 'Refresh incomplete' : 'Checks automatically on startup'}</div><dl class="detail-list">
      <dt>Valve patch</dt><dd>${esc(stats.patch?.name ? `${stats.patch.name} · since ${day(stats.patch.since)}` : 'Current patch unavailable')}</dd>
      <dt>Patch matches</dt><dd>${esc(storeLabel)}</dd>
      <dt>Newest match</dt><dd>${stats.meta?.newest ? esc(adviceTime(stats.meta.newest * 1000)) + (Date.now() / 1000 - stats.meta.newest > 86400 ? ' · over 24h old' : '') : 'Waiting for games'}</dd>
      <dt>Last 3 / 7 days</dt><dd>${stats.meta?.windows ? numberLabel(stats.meta.windows.three) + ' / ' + numberLabel(stats.meta.windows.seven) + ' ranked games' : '—'}</dd>
      <dt>STRATZ · all ranks</dt><dd>${stats.position ? esc(stats.position.count + ' heroes by role · ' + adviceTime(stats.position.at) + (stats.position.failed ? ' · cached' : '')) : 'No role sample · using rank rates'}</dd>
      <dt>DotaTrack · Immortal</dt><dd>${stats.high ? esc(stats.high.count + ' heroes · ' + stats.high.days + ' days · fetched ' + adviceTime(stats.high.at) + (stats.high.failed ? ' · cached' : '')) : 'No high-rank sample'}</dd>
      <dt>Your rank</dt><dd>${esc(rankLabel)}</dd>
      <dt>Your games</dt><dd>${esc(historyLabel)}</dd>
      <dt>Hero list</dt><dd>${esc(catalogLabel)}</dd>
      <dt>Match data</dt><dd>OpenDota public matches</dd>
      </dl>${statsError ? `<p class="connection-note">${esc(statsError)}</p>` : ''}<div class="connection-actions">${button('Refresh ranked data', 'refresh-stats', { icon: 'refresh', small: true, disabled: statsLoading })}${stats.accountId ? button('Open Dotabuff', 'open-dotabuff', { icon: 'arrow', small: true }) : ''}</div><p class="connection-note">The sample rotates at 200,000 games. It refreshes on startup and every 3 hours. Rank win rates cover all positions. Role and Immortal samples are shown separately.</p></div></section></div>
    <div class="info-strip">${icon('info')}<span><strong>Your pool stays on this PC.</strong> Asking ChatGPT shares the metadata shown in the prompt preview with ChatGPT. Screenshot capture is optional and requires Dota to be visible.</span></div>`;
}

function toast(message, error = false) {
  const item = document.createElement('div');
  item.className = `toast${error ? ' error' : ''}`;
  item.innerHTML = `${icon(error ? 'info' : 'check')}<span>${esc(localText(message))}</span>`;
  for (const old of toastRegion.querySelectorAll('.toast:not(.error)')) old.remove();
  toastRegion.append(item);
  while (toastRegion.childElementCount > 2) toastRegion.firstElementChild.remove();
  setTimeout(() => item.remove(), error ? 7500 : 3000);
}
function applySnapshot(next) {
  if (!next?.heroes || !next?.state) return;
  const changed = snapshot?.draftKey !== next.draftKey || snapshot?.state.role !== next.state.role || snapshot?.state.matchType !== next.state.matchType;
  if (changed || (expandedHero && !next.recommendations?.some(row => row.heroId === expandedHero))) expandedHero = null;
  const lineupChanged = ['allies', 'enemies', 'banned'].some(key => String(snapshot?.state?.[key] || []) !== String(next.state[key] || []));
  if (changed || lineupChanged || next.prepared || next.recommendations?.[0]?.heroId === inspectId ||
      !next.recommendations?.some(row => row.heroId === inspectId)) inspectId = null;
  if ((next.chat?.stale && !snapshot?.chat?.stale) || next.chat?.kind !== snapshot?.chat?.kind) chatTextOpen = false;
  snapshot = next;
  snapshot.state = { heroPool: [], allies: [], enemies: [], banned: [], comfort: {}, role: 'any', notes: '', patch: '', ...snapshot.state };
  render();
}
async function task(key, fn) {
  if (busy.has(key)) return;
  busy.add(key);
  render();
  try { return await fn(); }
  catch (error) { toast(error?.message || 'Something went wrong. Please try again.', true); }
  finally { busy.delete(key); render(); }
}
function update(patch) {
  updateSerial = updateSerial.then(async () => {
    try { applySnapshot(await api.updateState(patch)); }
    catch (error) { toast(error?.message || 'Could not save this change.', true); }
  });
  return updateSerial;
}
function flushFields() {
  clearTimeout(fieldTimer);
  const patch = pendingFields;
  pendingFields = {};
  return Object.keys(patch).length ? update(patch) : updateSerial;
}
let previousAdvice = '';
function closeModal() { modal = null; previousAdvice = ''; calibrationPointer = null; calibrationImage = null; modalRoot.innerHTML = ''; document.body.classList.remove('no-scroll'); }
function showModal(next) {
  modal = next;
  renderModal();
  document.body.classList.add('no-scroll');
  requestAnimationFrame(() => modalRoot.querySelector('[autofocus], input, select, button')?.focus());
}
function renderModal() {
  if (!modal) return;
  const focused = saveFocus();
  const sameDetail = modal.type === 'advice' && modalRoot.dataset.adviceId === (modal.selected?.id || '');
  const scroll = sameDetail ? [...modalRoot.querySelectorAll('.modal-content, .advice-text')].map(node => node.scrollTop) : [];
  modalRoot.dataset.adviceId = modal.selected?.id || '';
  const modelScroll = modal.type === 'models' ? modalRoot.querySelector('.model-list')?.scrollTop : null;
  let body = '';
  if (modal.type === 'hero') body = heroPickerModal();
  if (modal.type === 'ban-chat') body = banChatModal();
  if (modal.type === 'prompt') body = promptModal();
  if (modal.type === 'layout') body = layoutModal();
  if (modal.type === 'capture') body = captureModal();
  if (modal.type === 'vision') body = visionCalibrationModal();
  if (modal.type === 'opponents') body = opponentModal();
  if (modal.type === 'advice') body = adviceModal();
  if (modal.type === 'models') body = modelsModal();
  if (modal.type === 'advice' && body === previousAdvice) return;
  previousAdvice = modal.type === 'advice' ? body : '';
  modalRoot.innerHTML = `<div class="modal-backdrop" data-backdrop="true"><section class="modal${['prompt', 'capture', 'opponents', 'advice'].includes(modal.type) ? ' wide' : ''}${modal.type === 'vision' ? ' calibration-modal' : ''}" role="dialog" aria-modal="true" aria-labelledby="modal-title">${body}</section></div>`;
  if (snapshot.state.uiLocale === 'ru') translateControls(modalRoot);
  modalRoot.querySelectorAll('.modal-content, .advice-text').forEach((node, i) => {
    if (scroll[i]) node.scrollTop = scroll[i];
  });
  if (modelScroll) {
    const list = modalRoot.querySelector('.model-list');
    if (list) list.scrollTop = modelScroll;
  }
  if (modal.type === 'vision' && !modal.loading) drawCalibration();
  restoreFocus(focused);
}
function modalHeader(title, description) {
  return `<div class="modal-header"><div><h2 id="modal-title">${esc(title)}</h2><p>${esc(description)}</p></div><button type="button" class="icon-button" data-action="close-modal" aria-label="Close dialog">${icon('x')}</button></div>`;
}
function modelsModal() {
  const { models = [], loading, error, search = '' } = modal;
  const selected = snapshot.state.codexModel;
  const defaultModel = models.find(row => row.isDefault);
  const rows = [{ id: '', name: 'Codex default', detail: defaultModel?.name || 'Use the model selected by Codex' },
    ...models.map(row => ({ ...row, detail: row.id })),
    ...(selected && !models.some(row => row.id === selected) ? [{ id: selected, name: selected, detail: 'Saved model' }] : [])];
  const filtered = rows.filter(row => `${row.name} ${row.detail}`.toLowerCase().includes(search.trim().toLowerCase()));
  const options = filtered.map(row => `<li><button type="button" class="advice-row model-row${row.id === selected ? ' selected' : ''}" data-action="select-model" data-model="${esc(row.id)}" data-focus="model-${esc(row.id)}" aria-pressed="${row.id === selected}"><strong>${esc(row.name)}</strong><span>${esc(row.detail)}</span></button></li>`).join('');
  return `${modalHeader('Choose a Codex model', 'Models available to the ChatGPT account connected to Draft Desk.')}<div class="modal-content">
    <input type="search" id="model-search" data-focus="model-search" aria-label="Search models" placeholder="Search models…" value="${esc(search)}" autofocus/>
    ${loading ? '<p class="model-message" role="status">Loading models…</p>' : error ? `<p class="model-message chat-problem" role="status">${esc(error)}</p>` : ''}
    ${options ? `<ul class="advice-list model-list" aria-label="Codex models">${options}</ul>` : '<p class="model-message">No matching models.</p>'}
    <label class="model-custom"><span class="field-label">Custom model ID</span><input type="text" id="model-custom" data-focus="model-custom" maxlength="64" placeholder="Model ID" value="${esc(modal.custom || '')}"/></label>
    </div><div class="modal-footer"><span class="small">Set reasoning separately for hero picks, game plans and match reviews.</span>${button('Use custom model', 'custom-model', { small: true })}</div>`;
}
const ADVICE_STATUS = { pending: 'Waiting', answered: 'Answered', failed: 'Failed', cancelled: 'Cancelled', interrupted: 'Interrupted' };
const adviceStatus = key => t(ADVICE_STATUS[key], { pending: 'Ожидание', answered: 'Есть ответ', failed: 'Ошибка', cancelled: 'Отменено', interrupted: 'Прервано' }[key]);
const adviceTime = at => new Date(at).toLocaleString(fmtLocale(), { dateStyle: 'medium', timeStyle: 'short' });
const adviceDuration = ms => ms === null ? '' : `${(ms / 1000).toFixed(1).replace('.', t('.',','))} ${t('s','с')}`;
function adviceLabel(row) {
  const kind = { pick: 'Pick', plan: 'Game plan', review: 'Match review' }[row.kind];
  const id = row.kind === 'pick' ? row.pick : row.myHero;
  return [modeName(row.mode, MATCH_TYPES.find(([mode]) => mode === row.mode)?.[1]), t(kind, { pick:'Пик',plan:'План игры',review:'Разбор' }[row.kind]), id ? heroName(id) : ''].filter(Boolean).join(' · ');
}
function reviewControls() {
  const matches = modal.matches || [];
  const active = snapshot.reviewing || busy.has('analyze-match');
  const effort = snapshot.state.codexReviewEffort || 'high';
  const info = active ? 'Analyzing the match. You can close this window and return to Advice history.'
    : !matches.length ? 'Completed ranked matches appear here after OpenDota syncs.'
    : snapshot.chat?.working ? 'Live draft advice is running. You can review a match when it finishes.'
    : 'Fetch match stats from OpenDota and ask ChatGPT for a detailed review. Uses your connected account.';
  const match = snapshot.reviewing || modal.matchId || matches[0]?.matchId;
  const options = matches.map(row => `<option value="${esc(row.matchId)}" ${row.matchId === match ? 'selected' : ''}>${esc(adviceTime(row.startTime * 1000))} · ${heroLabel(row.heroId)} · ${row.won ? t('Won','Победа') : t('Lost','Поражение')}</option>`).join('');
  return `<section class="match-review"><h3>${t('Completed match','Завершённый матч')} · ${esc(effort[0].toUpperCase() + effort.slice(1))}</h3>
    <p class="small muted" role="status">${esc(info)}</p>
    <div class="review-controls">${options ? `<select id="review-match" data-focus="review-match" aria-label="Completed match" ${active ? 'disabled' : ''}>${options}</select>` : ''}
    ${snapshot.reviewing ? button('Stop review', 'cancel-review', { small: true })
      : options ? button('Analyze match', 'analyze-match', { small: true, primary: true, icon: 'spark', disabled: !!snapshot.chat?.working })
      : ''}</div>
    ${options ? `<div class="profile-actions">${button(modal.roster?.id === match ? 'Refresh opponents' : 'View opponents', 'match-opponents', { small: true })}
    <span>Public games before this match · no ChatGPT request</span></div>` : ''}
    ${modal.roster?.id === match && modal.roster?.rows ? profileCards(modal.roster.rows) : ''}</section>`;
}
function adviceModal() {
  const { entries = [], error, selected, loading } = modal;
  const header = modalHeader('Advice history', 'The last 100 ChatGPT requests saved on this PC across all match types.');
  if (loading) return `${header}<div class="modal-content" role="status">Loading advice history…</div>`;
  const warning = error ? `<p class="chat-problem" role="status">${esc(error)}</p>` : '';
  if (!selected) return `${header}<div class="modal-content history-view">${warning}${reviewControls()}<div class="history-header"><h3>${t('Recent requests','Последние запросы')}</h3>${button('Refresh history', 'advice-history', { icon: 'refresh', small: true })}</div>${entries.length ? `<ol class="advice-list">${entries.map(row => `<li><button class="advice-row" type="button" data-action="advice-entry" data-id="${esc(row.id)}">${imageHtml(hero(row.pick || row.myHero), "history-portrait")}<strong>${esc(adviceLabel(row))}</strong><span>${esc([adviceTime(row.startedAt), adviceStatus(row.status), adviceDuration(row.elapsedMs)].filter(Boolean).join(' · '))}</span></button></li>`).join('')}</ol>` : '<p class="muted">No advice requests yet.</p>'}</div>`;
  const line = (label, value) => `<dt>${label}</dt><dd>${esc(value || '—')}</dd>`;
  const lineup = ids => ids.map(heroName).join(', ');
  const details = [line('Request', adviceLabel(selected)), line('Started', adviceTime(selected.startedAt)),
    line('Status', [adviceStatus(selected.status), adviceDuration(selected.elapsedMs), Number.isInteger(selected.secondsLeft) ? `${selected.secondsLeft}${t('s on the clock at request',' с на таймере при запросе')}` : '', selected.detail].filter(Boolean).join(' · ')),
    ...(Number.isFinite(selected.beforeAskMs) ? [line('Before sending', adviceDuration(selected.beforeAskMs))] : []),
    ...(Number.isFinite(selected.beforeAskMs) && selected.status === 'answered' ? [line('Draft to answer', adviceDuration(selected.beforeAskMs + (selected.firstAnswerMs ?? selected.elapsedMs)))] : []),
    line('Position', `${languageRoles()[selected.role] || t('Any role','Любая')} · ${localText(selected.side)}`), line(selected.kind === 'review' ? 'Source' : 'Patch sample', [selected.patch, localText(selected.sample)].filter(Boolean).join(' · ')),
    line('Allies', lineup(selected.allies)), line('Enemies', lineup(selected.enemies)), line('Bans', lineup(selected.bans)),
    line('Started by', selected.auto ? 'Automatic pick update' : 'Manual request'), line('Screenshot', selected.screenshot),
    line('Model', selected.model || 'Codex default'), line('Reasoning', selected.effort)].join('');
  return `${header}<div class="modal-content">${warning}${button('Back to requests', 'advice-history', { small: true })}<dl class="detail-list advice-details">${details}</dl><h3>Answer</h3><pre class="prompt-text advice-text" tabindex="0">${answerText(selected.answer || t('No answer recorded.','Ответ не записан.'))}</pre><h3>Prompt</h3><pre class="prompt-text advice-text" tabindex="0">${esc(selected.prompt)}</pre></div>`;
}
function opponentModal() {
  const records = snapshot.opponents || [];
  const window = (label, sample) => `<div class="opponent-window"><strong>${localText(label)} <span>· ${sample.matches} ${t('games','игр')}</span></strong>
    ${sample.heroes.filter(row => hero(row.heroId)).slice(0, 3).map(row =>
      `<span>${esc(heroName(row.heroId))} · ${row.games} ${t('picks','пиков')} · ${row.wins}${t('W','В')}</span>`).join('')}</div>`;
  return `${modalHeader('Opponent history', 'When available, game data fills these slots automatically. To set them yourself, paste up to five IDs or links in enemy slot order, one per line.')}
    <div class="modal-content opponent-modal"><p class="opponent-notice${modal.pasteError ? ' error' : ''}" role="status">${esc(modal.pasteError || modal.pasteMessage || 'Matchmaking hides profiles during picks. Use visible heroes for live advice.')}</p>${modal.profiles.map((entry, index) => {
      const row = records[index];
      const matchesInput = row?.accountId === entry.profile || (row?.accountId && entry.profile === modal.submittedProfiles?.[index]);
      const status = matchesInput
        ? ({ loading: 'Fetching OpenDota history…', empty: 'No public ranked All Pick matches found.', error: row.error,
          ready: row.confirmedHeroId ? `Confirmed pick: ${heroName(row.confirmedHeroId)}` : '' })[row.status]
        : '';
      return `<div class="opponent-editor"><div class="opponent-fields"><label><span class="field-label">Enemy slot ${index + 1}</span>
          <input type="text" data-opponent-profile="${index}" data-focus="opponent-${index}" value="${esc(entry.profile)}" maxlength="300" placeholder="Dota ID or profile link" /></label>
          <label><span class="field-label">Confirmed pick</span><select data-opponent-pick="${index}" data-focus="opponent-pick-${index}">
            <option value="">Auto from slot</option>${snapshot.state.enemies.map(id =>
              `<option value="${id}" ${id === entry.confirmedHeroId ? 'selected' : ''}>${esc(heroName(id))}</option>`).join('')}
          </select></label></div>
        ${matchesInput && row.status === 'ready' ? `<div class="opponent-windows">${window('Last 20', row.last20)}${window('Last 50', row.last50)}</div>` : ''}
        ${status ? `<p class="connection-note" role="status">${esc(status)}</p>` : ''}
      </div>`;
    }).join('')}</div>
    <div class="modal-footer"><span class="small">OpenDota reads public ranked All Pick matches.</span><div class="modal-footer-actions">
      ${button('Clear profiles', 'clear-opponents', { small: true })}
      ${button('Load histories', 'load-opponents', { primary: true, icon: 'refresh' })}
    </div></div>`;
}
function banChatModal() {
  const ids = modal.ids.filter(id => ![...snapshot.state.allies, ...snapshot.state.enemies, ...snapshot.state.banned].includes(id));
  const title = t('Import bans from chat','Баны из чата Dota');
  const note = t('Paste system messages. Only confirmed hero bans are added. Chat text stays on this PC.',
    'Вставьте системные сообщения. Добавятся только подтверждённые баны героев. Текст чата останется на этом ПК.');
  const stale = modal.draftKey !== snapshot.draftKey;
  return `${modalHeader(title,note)}<div class="modal-content ban-import">
    <textarea id="ban-messages" data-focus="ban-messages" maxlength="32768" autofocus aria-label="${title}"
      placeholder="${t('Axe has been Banned.', 'Запрещён герой: Axe.')}">${esc(modal.text)}</textarea>
    <p role="status">${stale ? t('New draft started. Reopen this window.','Начался новый драфт. Откройте окно заново.') :
      ids.length ? ids.map(heroLabel).join(' · ') : modal.text ? t('No new confirmed bans found.','Новых подтверждённых банов нет.') : ''}</p>
    </div><div class="modal-footer">${button(t('Cancel','Отмена'),'close-modal')}
    ${button(t('Add bans','Добавить баны') + ' · ' + ids.length, 'import-bans', {primary:true,disabled:!ids.length || stale})}</div>`;
}
function heroPickerModal() {
  const used = [...snapshot.state.allies, ...snapshot.state.enemies, ...snapshot.state.banned];
  const candidates = snapshot.heroes.filter(h => !used.includes(h.id) && (!pickerPoolOnly || snapshot.state.heroPool.includes(h.id))).sort((a, b) => a.localized_name.localeCompare(b.localized_name));
  const available = searchHeroes(candidates, heroSearch);
  const name = modal.lane === 'allies' ? 'Add an allied hero' : modal.lane === 'enemies' ? 'Add an enemy hero' : 'Add a banned hero';
  return `${modalHeader(name, 'Heroes already picked or banned are excluded.')}<div class="modal-tools"><label class="search-field">${icon('search')}<input type="search" id="hero-search" data-focus="hero-search" value="${esc(heroSearch)}" placeholder="Hero name or shortcut (DK, PL…)" aria-label="Search heroes to add" autofocus/></label><div class="modal-tabs"><button type="button" data-action="picker-filter" data-pool="false" class="${!pickerPoolOnly ? 'active' : ''}">All heroes</button><button type="button" data-action="picker-filter" data-pool="true" class="${pickerPoolOnly ? 'active' : ''}">My pool</button></div></div><div class="modal-content hero-picker-content"><div class="picker-list">${available.map(h => `<button type="button" class="picker-hero" data-action="pick-hero" data-id="${h.id}">${imageHtml(h, '')}<div><div class="picker-hero-name">${esc(h.localized_name)}</div><div class="picker-hero-roles">${esc((h.roles || []).slice(0, 3).join(' · '))}</div></div>${snapshot.state.heroPool.includes(h.id) ? '<span class="picker-pool-dot" title="In your hero pool"></span>' : ''}</button>`).join('')}</div>${available.length ? '' : '<div class="empty-state"><h3>No matching heroes</h3>Try another name or switch to all heroes.</div>'}</div><div class="modal-footer"><span class="small">${available.length} heroes available · green dots mark your pool</span>${button('Cancel', 'close-modal', { small: true })}</div>`;
}
function promptModal() {
  const screenshotNote = snapshot.state.includeScreenshot ? 'A screenshot of the visible Dota window goes with each ask.' : 'No screenshot included. Enable one in Connections.';
  const style = snapshot.state.briefStyle === 'full' ? 'full' : 'short';
  const styles = `<div class="modal-tabs prompt-style" role="group" aria-label="What ChatGPT gets">${[['short', 'Short brief'], ['full', 'Full evidence']].map(([value, label]) => `<button type="button" class="${style === value ? 'active' : ''}" data-action="brief-style" data-style="${value}" aria-pressed="${style === value}">${label}</button>`).join('')}</div>`;
  const about = snapshot.state.uiLocale === 'ru' ? (style === 'full' ? 'Все показатели по доступным героям. Подготовка ответа может занять больше времени.' : 'Составы, доступные герои и статистика лидеров. Приложение прочитает выбор из последней строки ответа.') : style === 'full' ? 'Every measured number for every hero you can pick. Long; free ChatGPT may answer more slowly.' : 'The draft, every hero you can pick, numbers for the strongest, and a fixed last line Draft Desk reads back.';
  return `${modalHeader('A better question. A better pick.', 'Review exactly what goes into your ChatGPT conversation.')}<div class="modal-content">${styles}<div class="prompt-intro">${icon('spark')}<span>${about} ${t('It goes to ChatGPT in the background through the Codex CLI; the answer appears in Draft Desk.', 'Запрос уходит в ChatGPT через Codex CLI. Ответ появится на доске.')}</span></div>${modal.loading ? '<div class="loading-placeholder"><span class="loading-indicator"></span>Building your draft prompt…</div>' : `<pre class="prompt-text" tabindex="0">${esc(modal.text)}</pre>`}</div><div class="modal-footer"><span class="small">${modal.loading ? '' : `${numberLabel(modal.text.length)} ${t('characters.', 'символов.')} `}${esc(t(screenshotNote, snapshot.state.includeScreenshot ? 'Прикладывается скриншот Dota.' : 'Без скриншота. Изменить можно в настройках.'))}</span><div class="modal-footer-actions">${button('Copy', 'copy-prompt', { icon: 'copy', small: true, disabled: modal.loading })}${button('Ask ChatGPT', 'open-chatgpt', { primary: true, icon: 'arrow', disabled: modal.loading })}</div></div>`;
}
const categoryOptions = [['1', 'Position 1 · Carry'], ['2', 'Position 2 · Mid'], ['3', 'Position 3 · Offlane'], ['4', 'Position 4 · Soft support'], ['5', 'Position 5 · Hard support'], ['pool', 'Pool, no position'], ['bans', 'Ban list (ban helper)'], ['ignore', 'Ignore (cosmetics…)']];
function layoutModal() {
  const layout = currentLayoutForImport();
  if (layout && !modal.layoutId) modal.layoutId = layout.id;
  const groups = layout?.groups || [];
  if (!modal.categoryRoles && layout) modal.categoryRoles = Object.fromEntries(groups.map(group => [group.name, group.defaultRole || 'pool']));
  const included = groups.filter(group => !['ignore', 'bans'].includes(modal.categoryRoles?.[group.name] || 'pool'));
  const count = groups.length ? new Set(included.flatMap(group => group.heroIds || [])).size : layout?.heroIds?.length || 0;
  return `${modalHeader('Bring your hero selection.', 'Choose a Dota layout, then tell the app what each category means.')}<div class="modal-content">${layout ? `<label><span class="field-label">Hero layout</span><select id="import-layout" data-focus="import-layout" class="modal-select">${snapshot.layouts.map(l => `<option value="${esc(l.id)}" ${l.id === layout.id ? 'selected' : ''}>${esc(l.name)} · ${l.heroIds?.length || 0} ${t('heroes','героев')}</option>`).join('')}</select></label><div class="category-list">${groups.map((group, index) => `<label class="category-row"><span>${esc(group.name)}</span><small>${group.heroIds?.length || 0}</small><select data-import-category="${index}" data-focus="import-category-${index}" aria-label="${esc(group.name)} category">${categoryOptions.map(([value, label]) => `<option value="${value}" ${(modal.categoryRoles?.[group.name] || 'pool') === value ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select></label>`).join('')}</div>${!groups.length ? '<p class="muted small">This layout has no named hero groups; all its heroes join your pool.</p>' : '<p class="muted small category-help">A position category becomes your pick list for that position. “Pool, no position” keeps heroes in your pool without tying them to a position. A ban list feeds the ban helper. Ban lists and ignored categories stay out of your pool. You can fine-tune single heroes later in Hero pool.</p>'}` : '<div class="empty-state"><h3>No hero layout found</h3>Rescan your Steam installation or choose your hero_grid_config.json file.</div>'}</div><div class="modal-footer"><span class="small">${layout ? `${count} unique heroes selected. This replaces your current pool.` : 'Your Steam files will only be read.'}</span><div class="modal-footer-actions">${button('Choose file', 'choose-file', { icon: 'file', small: true })}${button('Import selection', 'import-layout', { primary: true, icon: 'check', disabled: !layout || !count })}</div></div>`;
}
function captureModal() {
  return `${modalHeader('Your Dota window.', 'Only this game window is captured. No desktop or other apps are included.')}<div class="modal-content">${modal.loading ? '<div class="loading-placeholder"><span class="loading-indicator"></span>Looking for the visible Dota window…</div>' : `<img class="capture-preview" src="${esc(modal.dataUrl)}" alt="Preview of the captured Dota window"/>`}</div><div class="modal-footer"><span class="small">${modal.width ? `${modal.width} × ${modal.height} · game-window capture` : 'Dota must be running and visible.'}</span><div class="modal-footer-actions">${button('Copy image', 'copy-capture', { icon: 'copy', disabled: modal.loading })}${button('Done', 'close-modal', { primary: true })}</div></div>`;
}
function anchorsFromCalibration(calibration) {
  const result = {};
  for (const anchor of calibrationAnchors) {
    const slot = calibration?.slots?.find(item => item.team === anchor.team && Number(item.index) === anchor.index);
    if (slot && [slot.x, slot.y, slot.width, slot.height].every(Number.isFinite)) result[anchor.key] = { x: slot.x, y: slot.y, width: slot.width, height: slot.height };
  }
  return result;
}
function calibrationSlots(anchors = modal?.anchors || {}) {
  const slots = [];
  for (const team of ['radiant', 'dire']) {
    const first = anchors[`${team}-0`], last = anchors[`${team}-4`];
    if (!first || !last) continue;
    for (let index = 0; index < 5; index++) {
      const fraction = index / 4;
      const slot = { team, index };
      for (const key of ['x', 'y', 'width', 'height']) slot[key] = Number((first[key] + (last[key] - first[key]) * fraction).toFixed(6));
      slots.push(slot);
    }
  }
  return slots;
}
function visionCalibrationModal() {
  const completed = calibrationAnchors.filter(anchor => modal.anchors?.[anchor.key]).length;
  const selected = calibrationAnchors.find(anchor => anchor.key === modal.activeAnchor) || calibrationAnchors[0];
  const box = modal.anchors?.[selected.key];
  const suggested = !!modal.suggestedCalibration?.slots?.length;
  return `${modalHeader('Show the desk where to look.', 'Mark the first and last player portrait of each team. We’ll space the five slots between them.')}<div class="modal-content calibration-content">${modal.loading ? '<div class="loading-placeholder"><span class="loading-indicator"></span>Capturing the visible Dota window…</div>' : `<div class="calibration-instructions">${icon('info')}<span><strong>Use the top player portrait strip.</strong> Drag tightly around the portrait artwork only. Exclude names and the narrow player-colour bar immediately above the artwork; the app checks that adjacent bar separately for locked picks. Avoid the large hovered hero preview.</span></div><div class="calibration-steps" aria-label="Portraits to mark">${calibrationAnchors.map((anchor, index) => `<button type="button" class="calibration-step ${anchor.team}${selected.key === anchor.key ? ' active' : ''}${modal.anchors?.[anchor.key] ? ' complete' : ''}" data-action="vision-anchor" data-anchor="${anchor.key}" aria-pressed="${selected.key === anchor.key}"><span>${modal.anchors?.[anchor.key] ? icon('check') : index + 1}</span><strong>${esc(anchor.label)}</strong></button>`).join('')}</div><div class="calibration-frame"><canvas id="vision-calibration-canvas" width="${Number(modal.frame.width)}" height="${Number(modal.frame.height)}" tabindex="0" aria-label="Dota screenshot. Drag to mark ${esc(selected.label)}. Arrow keys nudge the selected box." aria-describedby="calibration-canvas-help"></canvas></div><div class="calibration-tools"><span id="calibration-canvas-help"><strong>${esc(selected.label)}</strong> · ${box ? 'Drag to redraw. Arrow keys nudge the box.' : 'Drag from one corner of its portrait to the opposite corner.'}</span><div>${suggested ? button('Use suggested slots', 'vision-use-suggested', { small: true }) : ''}${button('Clear boxes', 'vision-clear-boxes', { small: true })}${button('Refresh screenshot', 'vision-refresh-frame', { small: true, icon: 'refresh' })}</div></div><div class="calibration-coordinate-row"><span class="eyebrow">Selected box</span>${[['x', 'X'], ['y', 'Y'], ['width', 'Width'], ['height', 'Height']].map(([key, label]) => `<label>${label}<span><input type="number" min="0" max="100" step="0.05" data-calibration-field="${key}" data-focus="calibration-${key}" value="${box ? (box[key] * 100).toFixed(2) : ''}" ${!box ? 'disabled' : ''} aria-label="${label} as percentage of screenshot"/>%</span></label>`).join('')}<span class="calibration-frame-size">${Number(modal.frame.width)} × ${Number(modal.frame.height)}</span></div><label class="calibration-confirm"><input type="checkbox" id="vision-confirm-fixed" ${modal.confirmedFixed ? 'checked' : ''}/><span>These boxes cover the top draft portrait artwork, with the player-colour bar immediately above each box.<small>Grey previews, empty slots, and uncertain matches must not be treated as confirmed picks.</small></span></label>${modal.notice ? `<p class="calibration-notice">${esc(modal.notice)}</p>` : ''}`}</div><div class="modal-footer"><span class="small">${completed} / 4 portraits marked · ${calibrationSlots().length} slots mapped. Only coordinates are saved.</span><div class="modal-footer-actions">${button('Cancel', 'close-modal', { small: true })}${button('Save calibration', 'vision-save', { primary: true, icon: 'check', disabled: modal.loading || completed !== 4 || !modal.confirmedFixed })}</div></div>`;
}
async function loadVisionFrame({ keepAnchors = false } = {}) {
  const previous = modal?.type === 'vision' ? modal : null;
  showModal({ type: 'vision', loading: true, anchors: previous?.anchors || {}, activeAnchor: previous?.activeAnchor || 'radiant-0', confirmedFixed: false });
  try {
    const frame = await api.getVisionFrame();
    if (modal?.type !== 'vision') return;
    if (!frame?.dataUrl || !frame.width || !frame.height) throw new Error('Dota did not provide a screenshot. Keep its picking screen visible and try again.');
    const sameAspect = previous?.frame && Math.abs(previous.frame.width / previous.frame.height - frame.width / frame.height) < 0.015;
    const existing = frame.calibration || frame.suggestedCalibration;
    const anchors = keepAnchors && sameAspect ? previous.anchors : anchorsFromCalibration(existing);
    modal = { type: 'vision', loading: false, frame, anchors, activeAnchor: calibrationAnchors.find(anchor => !anchors[anchor.key])?.key || 'radiant-0', suggestedCalibration: frame.suggestedCalibration, layoutName: existing?.layoutName || 'Top draft portrait strip', confirmedFixed: false, notice: keepAnchors && previous?.frame && !sameAspect ? 'The window shape changed. Check and redraw the portrait boxes for this resolution.' : existing ? 'Suggested boxes are shown. Check all ten overlays against the top player portraits before saving.' : '' };
    calibrationImage = new Image();
    calibrationImage.onload = () => { if (modal?.type === 'vision' && modal.frame.dataUrl === frame.dataUrl) drawCalibration(); };
    calibrationImage.src = frame.dataUrl;
    renderModal();
  } catch (error) { closeModal(); toast(error.message || 'Could not capture Dota for calibration.', true); }
}
function drawCalibration() {
  const canvas = document.querySelector('#vision-calibration-canvas');
  if (!canvas || !calibrationImage?.complete || !calibrationImage.naturalWidth || modal?.type !== 'vision') return;
  const ctx = canvas.getContext('2d');
  const width = canvas.width, height = canvas.height;
  const scale = Math.max(1, width / 1100);
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(calibrationImage, 0, 0, width, height);
  const slots = calibrationSlots();
  function drawBox(box, team, label, active, dashed = false) {
    const color = team === 'radiant' ? '#b5e2a7' : '#f39d7e';
    const x = box.x * width, y = box.y * height, w = box.width * width, h = box.height * height;
    ctx.save();
    ctx.strokeStyle = active ? '#fff5d0' : color;
    ctx.fillStyle = team === 'radiant' ? '#b5e2a720' : '#f39d7e20';
    ctx.lineWidth = (active ? 2.5 : 1.5) * scale;
    ctx.setLineDash(dashed ? [4 * scale, 3 * scale] : []);
    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x, y, w, h);
    ctx.setLineDash([]);
    ctx.font = `600 ${11 * scale}px "Segoe UI", sans-serif`;
    const labelWidth = ctx.measureText(label).width + 10 * scale;
    const labelY = y >= 22 * scale ? y - 20 * scale : y;
    ctx.fillStyle = '#10170feb'; ctx.fillRect(x, labelY, labelWidth, 18 * scale);
    ctx.fillStyle = active ? '#fff5d0' : color; ctx.fillText(label, x + 5 * scale, labelY + 13 * scale);
    ctx.restore();
  }
  for (const slot of slots.filter(slot => slot.index > 0 && slot.index < 4)) drawBox(slot, slot.team, `${slot.team === 'radiant' ? 'R' : 'D'}${slot.index + 1}`, false, true);
  for (const anchor of calibrationAnchors) {
    const box = modal.anchors?.[anchor.key];
    if (box) drawBox(box, anchor.team, `${anchor.team === 'radiant' ? 'R' : 'D'}${anchor.index + 1}`, modal.activeAnchor === anchor.key);
  }
  if (calibrationPointer) {
    const selected = calibrationAnchors.find(anchor => anchor.key === modal.activeAnchor);
    drawBox(pointerRectangle(calibrationPointer), selected.team, 'DRAWING', true);
  }
}
function normalizedPointer(event, canvas) {
  const bounds = canvas.getBoundingClientRect();
  return { x: Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)), y: Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height)) };
}
function pointerRectangle(pointer) {
  return { x: Math.min(pointer.start.x, pointer.current.x), y: Math.min(pointer.start.y, pointer.current.y), width: Math.abs(pointer.start.x - pointer.current.x), height: Math.abs(pointer.start.y - pointer.current.y) };
}


const timingsView = createTimingsView({ api, render, update, esc, t, icon, button, toggle, imageHtml });
async function handleAction(event) {
  const timing = event.target.closest('[data-timing]');
  if (timing) return timingsView.action(timing.dataset.timing, timing.dataset.value);
  const target = event.target.closest('[data-action]');
  if (!target || target.disabled) return;
  const action = target.dataset.action;
  if (action === 'view') { if (target.dataset.view === 'connections') connectionGroup = 'all'; activeView = target.dataset.view; render(); window.scrollTo(0, 0); return; }
  if (action === 'connection-tab') { connectionGroup = target.dataset.group; render(); return; }
  if (action === 'toggle-timing') return update({ timingOverlay: !snapshot.state.timingOverlay });
  if (action === 'retry-timings') return timingsView.action('retry');
  if (action === 'timing-feed') {
    connectionGroup = 'game'; activeView = 'connections';
    render();
    app.querySelector('[data-action="install-gsi"]')?.closest('.connection-card')?.scrollIntoView({ block: 'center' });
    return;
  }
  if (action === 'language') { await update({ uiLocale: t('ru', 'en') }); return; }
  if (action === 'inspect') {
    const id = Number(target.dataset.id);
    inspectId = id && id !== snapshot.recommendations[0]?.heroId ? id : null;
    if (snapshot.prepared) await task('unpin', async () => applySnapshot(await api.prepareHero(null, snapshot.draftKey)));
    else render();
    return;
  }
  if (action === 'prepare' || action === 'unpin') {
    const id = action === 'prepare' ? Number(target.dataset.id) : null;
    const key = snapshot.draftKey;
    await task(action, async () => {
      const next = await api.prepareHero(id, key);
      applySnapshot(next);
      if (id && next.prepared?.heroId === id) toast(t('Copied ', 'Скопировано · ') + heroName(id));
    });
    return;
  }
  if (action === 'toggle-evidence') {
    expandedHero = target.getAttribute('aria-expanded') === 'true' ? 0 : Number(target.dataset.id);
    render();
    return;
  }
  if (action === 'copy-hero') {
    await task(action, async () => toast(t('Copied ', 'Скопировано · ') + await api.copyHero(Number(target.dataset.id))));
    return;
  }
  if (action === 'close-modal') { closeModal(); return; }
  if (action === 'vision-toggle') { await task(action, async () => applySnapshot(await api.setVisionEnabled(!visionInfo().enabled))); return; }
  if (action === 'vision-calibrate') { await loadVisionFrame(); return; }
  if (action === 'vision-refresh-frame') { await loadVisionFrame({ keepAnchors: true }); return; }
  if (action === 'vision-scan') { await task(action, async () => applySnapshot(await api.scanVisionOnce())); return; }
  if (action === 'vision-reset') { await task(action, async () => { applySnapshot(await api.resetVisionCalibration()); toast('Saved pick-slot calibration cleared.'); }); return; }
  if (action === 'vision-anchor' && modal?.type === 'vision') { modal.activeAnchor = target.dataset.anchor; renderModal(); return; }
  if (action === 'vision-clear-boxes' && modal?.type === 'vision') { modal.anchors = {}; modal.activeAnchor = 'radiant-0'; modal.confirmedFixed = false; modal.notice = ''; renderModal(); return; }
  if (action === 'vision-use-suggested' && modal?.type === 'vision') { modal.anchors = anchorsFromCalibration(modal.suggestedCalibration); modal.confirmedFixed = false; modal.notice = 'Check each overlay against the top player portraits before saving.'; renderModal(); return; }
  if (action === 'vision-save' && modal?.type === 'vision') {
    const slots = calibrationSlots();
    if (slots.length !== 10 || !modal.confirmedFixed) return;
    const calibration = { version: 1, aspectRatio: modal.frame.width / modal.frame.height, lockMode: 'visual-cues', layoutName: modal.layoutName, slots: slots.map(slot => ({ ...slot, confirmedOnly: false })) };
    await task(action, async () => { applySnapshot(await api.saveVisionCalibration(calibration)); closeModal(); toast('Pick slots calibrated. Enable screen recognition when the draft is visible.'); }); return;
  }
  if (action === 'ban-chat') { showModal({type:'ban-chat', ids:[], text:'', draftKey:snapshot.draftKey}); return; }
  if (action === 'import-bans' && modal?.type === 'ban-chat') {
    const editor = modal;
    await task(action, async () => {
      const next = await api.importBans(editor.ids, editor.draftKey);
      if (modal === editor) closeModal();
      applySnapshot(next);
    });
    return;
  }
  if (action === 'add-hero') { heroSearch = ''; pickerPoolOnly = false; showModal({ type: 'hero', lane: target.dataset.lane }); return; }
  if (action === 'picker-filter') { pickerPoolOnly = target.dataset.pool === 'true'; renderModal(); return; }
  if (action === 'pick-hero') {
    const lane = modal?.lane;
    const id = Number(target.dataset.id);
    if (!lane || [...snapshot.state.allies, ...snapshot.state.enemies, ...snapshot.state.banned].includes(id)) return;
    if (lane !== 'banned' && snapshot.state[lane].length >= 5) return;
    const ids = [...snapshot.state[lane], id];
    closeModal(); await update({ [lane]: ids }); return;
  }
  if (action === 'remove-hero') { await update({ [target.dataset.lane]: snapshot.state[target.dataset.lane].filter(id => id !== Number(target.dataset.id)) }); return; }
  if (action === 'clear-draft') {
    await task(action, async () => { await flushFields(); applySnapshot(await api.clearDraft()); toast('Draft cleared.'); });
    return;
  }
  if (action === 'open-opponents') {
    const profiles = Array.from({ length: 5 }, (_, slot) => ({
      profile: snapshot.opponents?.[slot]?.accountId || '',
      confirmedHeroId: snapshot.opponents?.[slot]?.assignedHeroId || null,
    }));
    showModal({ type: 'opponents', profiles });
    return;
  }
  if (action === 'open-profile') {
    await task(action, () => api.openProfile(target.dataset.account, target.dataset.site));
    return;
  }
  if (action === 'match-opponents' && modal?.type === 'advice') {
    const history = modal, id = modalRoot.querySelector('#review-match')?.value;
    if (!id) return;
    await task(action, async () => {
      const rows = await api.opponentCards(id, history.roster?.id === id);
      if (history === modal) history.roster = { id, rows };
    });
    return;
  }
  if ((action === 'load-opponents' || action === 'clear-opponents') && modal?.type === 'opponents') {
    const editor = modal;
    await task(action, async () => {
      editor.pasteError = editor.pasteMessage = '';
      if (action === 'clear-opponents') editor.profiles = Array.from({ length: 5 }, () => ({ profile: '', confirmedHeroId: null }));
      const submitted = editor.profiles.map(row => row.profile);
      try {
        const next = await api.setOpponentProfiles(editor.profiles);
        editor.submittedProfiles = submitted;
        applySnapshot(next);
      } catch (error) {
        editor.pasteError = error.message.replace(/^.*?Error: /, '');
      }
    });
    return;
  }
  if (action === 'set-role') { await update({ role: target.dataset.role }); return; }
  if (action === 'my-hero') {
    const id = target.dataset.id ? Number(target.dataset.id) : null;
    await task(action, async () => applySnapshot(await api.setMyHero(id)));
    return;
  }
  if (action === 'my-slot') {
    const slot = target.dataset.slot === '' ? null : Number(target.dataset.slot);
    await task(action, async () => applySnapshot(await api.setMySlot(slot)));
    return;
  }
  if (action === 'toggle-pool') {
    const id = Number(target.dataset.id);
    const ids = snapshot.state.heroPool.includes(id) ? snapshot.state.heroPool.filter(item => item !== id) : [...snapshot.state.heroPool, id];
    await update({ heroPool: ids }); return;
  }
  if (action === 'pool-filter') { poolFilter = target.dataset.filter; render(); return; }
  if (action === 'toggle-screenshot') { await update({ includeScreenshot: !snapshot.state.includeScreenshot }); return; }
  if (action === 'choose-model') {
    const picker = { type: 'models', loading: true };
    showModal(picker);
    try { picker.models = await api.listCodexModels(); }
    catch (error) { picker.error = error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); }
    finally { picker.loading = false; if (modal === picker) renderModal(); }
    return;
  }
  if ((action === 'select-model' || action === 'custom-model') && modal?.type === 'models') {
    const id = action === 'custom-model' ? String(modal.custom || '').trim() : target.dataset.model;
    if (action === 'custom-model' && !/^[\w.:-]{1,64}$/.test(id)) { toast('Enter a valid model ID.', true); return; }
    const row = modal.models?.find(model => id ? model.id === id : model.isDefault);
    const changes = { codexModel: id };
    if (row?.efforts.length) for (const [field] of reasoningFields) {
      if (!row.efforts.includes(snapshot.state[field])) changes[field] = row.defaultEffort;
    }
    closeModal();
    await update(changes);
    if (Object.keys(changes).length > 1) toast('Adjusted unsupported reasoning levels to the selected model’s default.');
    return;
  }
  if (action === 'advice-history') {
    const history = { type: 'advice', loading: true, matchId: target.dataset.match };
    showModal(history);
    try {
      Object.assign(history, await api.listAdvice());
      if (history.matchId && !history.matches.some(row => row.matchId === history.matchId)) {
        const wanted = snapshot.log?.recent?.find(row => row.matchId === history.matchId);
        if (wanted) history.matches.unshift({ matchId: wanted.matchId, heroId: wanted.myHero,
          startTime: Date.parse(wanted.at) / 1000, won: wanted.result === 'win' });
      }
    }
    catch (error) { history.error = error.message; }
    finally { history.loading = false; if (modal === history) renderModal(); }
    return;
  }
  if (action === 'analyze-match' && modal?.type === 'advice') {
    const matchId = modalRoot.querySelector('#review-match')?.value;
    if (!matchId) return;
    await task(action, async () => {
      const selected = await api.analyzeMatch(matchId);
      if (modal?.type === 'advice' && !modal.selected) modal.selected = selected;
      else toast('Match review saved in Advice history.');
    });
    return;
  }
  if (action === 'cancel-review') { await task(action, () => api.cancelReview()); return; }
  if (action === 'advice-entry' && modal?.type === 'advice') {
    const history = modal;
    await task(action, async () => {
      const selected = await api.getAdvice(target.dataset.id);
      if (!selected) throw new Error('This request is no longer in the local history.');
      if (modal === history) { history.selected = selected; renderModal(); }
    });
    return;
  }
  if (action === 'preview-prompt') {
    await flushFields();
    showModal({ type: 'prompt', loading: true });
    try {
      const result = await api.getPrompt();
      if (modal?.type === 'prompt') { modal.text = result.text; modal.loading = false; renderModal(); }
    } catch (error) { closeModal(); toast(error.message, true); }
    return;
  }
  if (action === 'copy-prompt') { await task(action, async () => { await flushFields(); await api.copyPrompt(); toast('Draft prompt copied to your clipboard.'); }); return; }
  if (action === 'brief-style') {
    await update({ briefStyle: target.dataset.style === 'full' ? 'full' : 'short' });
    if (modal?.type === 'prompt') {
      modal.loading = true; renderModal();
      try { const result = await api.getPrompt(); if (modal?.type === 'prompt') { modal.text = result.text; modal.loading = false; renderModal(); } }
      catch (error) { closeModal(); toast(error.message, true); }
    }
    return;
  }
  if (action === 'toggle-mini') { await task(action, async () => applySnapshot(await api.setMiniWindow(!snapshot.integration.miniOpen))); return; }
  if (action === 'toggle-auto-mini') { await update({ autoMini: snapshot.state.autoMini === false }); return; }
  if (action === 'toggle-ban-chat') { await update({ readBanChat: snapshot.state.readBanChat === false }); return; }
  if (action === 'toggle-auto-profiles') { await update({ autoProfiles: snapshot.state.autoProfiles === false }); return; }
  if (action === 'toggle-log') { logOpen = !logOpen; render(); return; }
  if (action === 'review-draft') { await task(action, async () => { const result = await api.reviewDraft(target.dataset.key || null); toast(result.message); }); return; }
  if (action === 'toggle-chat-text') { chatTextOpen = !chatTextOpen; render(); return; }
  if (action === 'open-chatgpt') {
    await task(action, async () => {
      await flushFields();
      await api.askChatGPT();
      closeModal();
    }); return;
  }
  if (action === 'chat-cancel') { await task(action, async () => applySnapshot(await api.stopChatGPT())); return; }
  if (action === 'codex-sign-in') { await task(action, async () => { applySnapshot(await api.codexSignIn()); toast('The ChatGPT sign-in page is opening in your browser.'); }); return; }
  if (action === 'codex-cancel-sign-in') { await task(action, async () => applySnapshot(await api.codexCancelSignIn())); return; }
  if (action === 'codex-open-sign-in') { await task(action, () => api.codexOpenSignIn()); return; }
  if (action === 'codex-sign-out') { await task(action, async () => { applySnapshot(await api.codexSignOut()); toast('Signed out of ChatGPT in Draft Desk.'); }); return; }
  if (action === 'codex-switch') { await task(action, async () => { applySnapshot(await api.codexSwitch()); toast('Signed out. Choose the other account on the ChatGPT page in your browser.'); }); return; }
  if (action === 'codex-refresh') { await task(action, async () => applySnapshot(await api.codexRefresh())); return; }
  if (action === 'toggle-auto-ask') { await update({ autoAsk: !snapshot.state.autoAsk }); return; }
  if (action === 'set-side') { await update({ side: target.dataset.side }); return; }
  if (action === 'rescan-layouts') { await task(action, async () => { applySnapshot(await api.rescanLayouts()); toast(`${snapshot.layouts.length} hero layouts found.`); }); return; }
  if (action === 'choose-import') { showModal({ type: 'layout' }); return; }
  if (action === 'choose-file') {
    await task(action, async () => {
      const result = await api.chooseLayoutFile();
      if (!result || result.canceled) return;
      applySnapshot(result);
      showModal({ type: 'layout', layoutId: snapshot.layouts?.at(-1)?.id });
    }); return;
  }
  if (action === 'import-layout') {
    const layout = currentLayoutForImport();
    if (!layout) return;
    await task(action, async () => { applySnapshot(await api.importLayout({ layoutId: layout.id, categoryRoles: modal.categoryRoles || {} })); closeModal(); toast(`${snapshot.state.heroPool.length} heroes imported into your pool.`); }); return;
  }
  if (action === 'insight-add') {
    const id = Number(target.dataset.id);
    const positions = target.dataset.positions ? target.dataset.positions.split(',') : [];
    await task(`insight-${id}`, async () => {
      applySnapshot(await api.setHeroRoles(id, positions));
      toast(positions.length ? `${heroName(id)} added to ${positions.map(position => positionNames[position]).join(' and ')}.` : `${heroName(id)} added to your pool.`);
    }); return;
  }
  if (action === 'insight-dismiss') { await task(action, async () => applySnapshot(await api.dismissInsight(target.dataset.key))); return; }
  if (action === 'hero-position') {
    const id = Number(target.dataset.id);
    const current = ['1', '2', '3', '4', '5'].filter(position => snapshot.state.rolePools?.[position]?.includes(id));
    const position = target.dataset.position;
    const next = current.includes(position) ? current.filter(item => item !== position) : [...current, position];
    await task(`position-${id}`, async () => applySnapshot(await api.setHeroRoles(id, next))); return;
  }
  if (action === 'install-gsi') { await task(action, async () => { applySnapshot(await api.installGsi()); toast('Game feed configured. Restart Dota to load the configuration.'); }); return; }
  if (action === 'open-dotabuff') { await task(action, () => api.openDotabuff()); return; }
  if (action === 'refresh-stats') {
    await task(action, async () => {
      applySnapshot(await api.refreshStats());
      const error = snapshot.stats.metaError || snapshot.stats.historyError || snapshot.stats.error;
      toast(error || 'Ranked data refreshed.', !!error);
    });
    return;
  }
  if (action === 'capture-dota') {
    showModal({ type: 'capture', loading: true });
    try { const capture = await api.captureDota(); if (modal?.type === 'capture') { modal = { type: 'capture', ...capture, loading: false }; renderModal(); } }
    catch (error) { closeModal(); toast(error.message || 'Could not capture Dota. Open the game and keep its window visible.', true); }
    return;
  }
  if (action === 'copy-capture') { await task(action, async () => { await api.copyCapture(); toast('Dota screenshot copied to your clipboard.'); }); }
}

document.addEventListener('click', handleAction);
document.addEventListener('click', event => { if (event.target.dataset.backdrop === 'true') closeModal(); });
// Only a paste into an opponent field supplies text. Loading histories stays explicit.
document.addEventListener('paste', event => {
  const field = event.target.dataset.opponentProfile;
  if (field === undefined || modal?.type !== 'opponents') return;
  const text = event.clipboardData?.getData('text/plain')?.trim();
  if (!text || !/[\r\n]/.test(text)) return;
  event.preventDefault();
  const start = Number(field);
  const values = text.split(/\r\n?|\n/).map(line => line.trim());
  modal.pasteMessage = modal.pasteError = '';
  if (start + values.length > 5) modal.pasteError = 'The list does not fit. Paste up to five profiles starting in slot 1.';
  else if (values.some(value => !value || value.length > 300 || /\s/.test(value))) modal.pasteError = 'Use one ID or profile link per line, with no blank lines.';
  else if (values.some((value, i) => i > 0 && modal.profiles[start + i].profile && modal.profiles[start + i].profile !== value)) {
    modal.pasteError = 'A later slot is already filled. Clear it before pasting a list.';
  } else {
    values.forEach((value, i) => { modal.profiles[start + i].profile = value; });
    modal.pasteMessage = `Filled slots ${start + 1}–${start + values.length}. Check the order, then choose Load histories.`;
  }
  renderModal();
  modalRoot.querySelector('.opponent-modal').scrollTop = 0;
});
document.addEventListener('input', event => {
  if (event.target.id === 'ban-messages' && modal?.type === 'ban-chat') {
    const editor = modal, text = event.target.value;
    editor.text = text;
    editor.ids = [];
    modalRoot.querySelector('[data-action="import-bans"]').disabled = true;
    api.parseBans(text).then(ids => {
      if (modal !== editor || editor.text !== text) return;
      editor.ids = ids;
      renderModal();
    }).catch(error => toast(error.message, true));
    return;
  }
  const slot = event.target.dataset.opponentProfile;
  if (slot !== undefined && modal?.type === 'opponents') {
    modal.profiles[slot].profile = event.target.value;
    modal.pasteError = modal.pasteMessage = '';
    const notice = modalRoot.querySelector('.opponent-notice');
    if (notice) notice.textContent = '';
  }
  if (event.target.dataset.stateField) {
    pendingFields[event.target.dataset.stateField] = event.target.value;
    clearTimeout(fieldTimer);
    fieldTimer = setTimeout(flushFields, 450);
  }
  if (event.target.id === 'hero-search') { heroSearch = event.target.value; renderModal(); }
  if (event.target.id === 'model-search' && modal?.type === 'models') {
    modal.search = event.target.value;
    const list = modalRoot.querySelector('.model-list');
    if (list) list.scrollTop = 0;
    renderModal();
  }
  if (event.target.id === 'model-custom' && modal?.type === 'models') modal.custom = event.target.value;
  if (event.target.id === 'pool-search') { poolSearch = event.target.value; render(); }
});
document.addEventListener('change', event => {
  const target = event.target;
  if (target.dataset.opponentPick !== undefined && modal?.type === 'opponents') {
    modal.profiles[target.dataset.opponentPick].confirmedHeroId = Number(target.value) || null;
  }
  if (target.dataset.stateField) { pendingFields[target.dataset.stateField] = target.value; flushFields(); }
  if (target.dataset.comfort) {
    // An empty value returns the hero to the comfort level from your ranked games.
    const { [target.dataset.comfort]: _old, ...comfort } = snapshot.state.comfort || {};
    update({ comfort: target.value ? { ...comfort, [target.dataset.comfort]: Number(target.value) } : comfort });
  }
  const reasoning = reasoningFields.find(([, id]) => id === target.id);
  if (target.id === 'review-match' && modal?.type === 'advice') { modal.matchId = target.value; renderModal(); }
  if (reasoning) update({ [reasoning[0]]: target.value });
  if (target.id === 'draft-mode') update({ matchType: target.value });
  if (target.id === 'draft-side') update({ side: target.value });
  if (target.id === 'timing-hero') timingsView.action('hero', target.value);
  if (target.id === 'timing-role') timingsView.action('role', target.value);
  if (target.id === 'tm-own') timingsView.action('own', target.value);
  if (target.id === 'vision-confirm-fixed' && modal?.type === 'vision') { modal.confirmedFixed = target.checked; renderModal(); }
  if (target.dataset.calibrationField && modal?.type === 'vision') {
    const box = modal.anchors[modal.activeAnchor];
    if (box) {
      box[target.dataset.calibrationField] = Math.max(0, Math.min(1, Number(target.value) / 100));
      box.x = Math.max(0, Math.min(0.995, box.x));
      box.y = Math.max(0, Math.min(0.995, box.y));
      box.width = Math.max(0.005, Math.min(box.width, 1 - box.x));
      box.height = Math.max(0.005, Math.min(box.height, 1 - box.y));
      modal.confirmedFixed = false;
      renderModal();
    }
  }
  if (target.id === 'import-layout') { modal.layoutId = target.value; modal.categoryRoles = null; renderModal(); }
  if (target.dataset.importCategory !== undefined && modal?.type === 'layout') {
    const group = currentLayoutForImport()?.groups?.[Number(target.dataset.importCategory)];
    if (group) { modal.categoryRoles = { ...modal.categoryRoles, [group.name]: target.value }; renderModal(); }
  }
});
document.addEventListener('pointerdown', event => {
  const canvas = event.target.closest('#vision-calibration-canvas');
  if (!canvas || modal?.type !== 'vision' || event.button !== 0) return;
  const start = normalizedPointer(event, canvas);
  calibrationPointer = { start, current: start, pointerId: event.pointerId };
  canvas.setPointerCapture(event.pointerId);
  canvas.focus({ preventScroll: true });
  event.preventDefault();
  drawCalibration();
});
document.addEventListener('pointermove', event => {
  if (!calibrationPointer || event.pointerId !== calibrationPointer.pointerId) return;
  const canvas = document.querySelector('#vision-calibration-canvas');
  if (!canvas) return;
  calibrationPointer.current = normalizedPointer(event, canvas);
  drawCalibration();
});
document.addEventListener('pointerup', event => {
  if (!calibrationPointer || event.pointerId !== calibrationPointer.pointerId || modal?.type !== 'vision') return;
  const box = pointerRectangle(calibrationPointer);
  calibrationPointer = null;
  if (box.width < 0.005 || box.height < 0.005) { drawCalibration(); return; }
  modal.anchors[modal.activeAnchor] = box;
  modal.confirmedFixed = false;
  modal.notice = '';
  modal.activeAnchor = calibrationAnchors.find(anchor => !modal.anchors[anchor.key])?.key || modal.activeAnchor;
  renderModal();
});
document.addEventListener('pointercancel', () => { if (calibrationPointer) { calibrationPointer = null; drawCalibration(); } });
document.addEventListener('error', event => {
  const target = event.target;
  if (target.tagName !== 'IMG') return;
  if (target.dataset.fallback) { const fallback = target.dataset.fallback; target.removeAttribute('data-fallback'); target.src = fallback; }
  else target.classList.add('img-failed');
}, true);
document.addEventListener('keydown', event => {
  if (modal?.type === 'hero' && event.target.id === 'hero-search' && event.key === 'Enter' && !event.isComposing) {
    const results = modalRoot.querySelectorAll('.picker-hero');
    if (results.length === 1) { event.preventDefault(); results[0].click(); }
    return;
  }
  if (event.target.id === 'vision-calibration-canvas' && modal?.type === 'vision' && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
    const box = modal.anchors[modal.activeAnchor];
    if (box) {
      const dx = (event.shiftKey ? 10 : 1) / modal.frame.width, dy = (event.shiftKey ? 10 : 1) / modal.frame.height;
      if (event.key === 'ArrowLeft') box.x = Math.max(0, box.x - dx);
      if (event.key === 'ArrowRight') box.x = Math.min(1 - box.width, box.x + dx);
      if (event.key === 'ArrowUp') box.y = Math.max(0, box.y - dy);
      if (event.key === 'ArrowDown') box.y = Math.min(1 - box.height, box.y + dy);
      modal.confirmedFixed = false;
      event.preventDefault();
      renderModal();
      document.querySelector('#vision-calibration-canvas')?.focus({ preventScroll: true });
    }
  }
  if (event.key === 'Escape' && modal) { closeModal(); return; }
  if (modal && event.key === 'Tab') {
    const items = [...modalRoot.querySelectorAll('button:not(:disabled), input, select, textarea, [tabindex="0"]')].filter(el => el.offsetParent !== null);
    const first = items[0], last = items.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  }
});

async function start() {
  try {
    if (!api) throw new Error('The desktop connection is unavailable. Open Draft Desk through the Electron application.');
    applySnapshot(await api.getSnapshot());
    api.onSnapshot(next => applySnapshot(next));
  } catch (error) {
    app.innerHTML = `<div class="boot-screen"><div class="brand-mark"><img src="./assets/app.svg" alt=""></div><h2>Couldn’t open your desk.</h2><p>${esc(error.message)}</p><button type="button" class="button" data-action="retry">Try again</button></div>`;
    document.querySelector('[data-action="retry"]')?.addEventListener('click', start, { once: true });
  }
}
start();
