// The always-on-top mini window. It never takes focus from Dota: Alt+1…5 set your position.
import { loadFonts, heroFocus, rationale, releaseMessage } from './presentation.js';
import { mountEmbers } from './phoenix.js';
const api = window.draftDesk;
void loadFonts(api);
const t = (en, ru) => snapshot?.state.uiLocale === 'ru' ? ru : en;
const root = document.getElementById('mini');
let snapshot = null;
let pending = '';
let whyOpen = false;
let copyMessage = '', copyTimer;

const esc = (value = '') => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hero = id => snapshot?.heroes?.find(h => Number(h.id) === Number(id));
const heroName = id => hero(id)?.localized_name || `Hero ${id}`;
function portrait(id) {
  const h = hero(id);
  if (!h) return '<span class="portrait empty"></span>';
  let remote = h.img || '';
  if (remote.startsWith('/')) remote = `https://cdn.cloudflare.steamstatic.com${remote}`;
  return `<img class="portrait" src="./assets/heroes/${Number(h.id)}.png" data-fallback="${esc(remote)}" alt=""/>`;
}
const POSITIONS = [['any', 'Any'], ['1', '1'], ['2', '2'], ['3', '3'], ['4', '4'], ['5', '5']];
const MODES = { ranked: 'Ranked', unranked: 'Unranked', turbo: 'Turbo', bots: 'Vs bots' };
const SIDES = { unknown: 'Side?', radiant: 'Radiant', dire: 'Dire' };
// The assistant that answers: the one that wrote the answer shown, or the one chosen in Settings.
const aiName = (provider = snapshot?.state?.aiProvider) => provider === 'claude' ? 'Claude' : 'ChatGPT';

function pickBlock() {
  const { chat, plan, recommendations = [], state } = snapshot;
  if (plan) {
    const lane = plan.opponents?.length ? `${t('vs','против')} ${plan.opponents.map(row => heroName(row.heroId) + (row.sure ? '' : '?')).join(', ')}` : '';
    const advice = chat?.kind === 'plan' && chat.reply?.plan ? `<p class="advice">${esc(chat.reply.plan)}</p>` : '';
    return `<div class="label">${t('Your lane','Ваша линия')}</div>
      <div class="lead">${portrait(plan.heroId)}<div><div class="name">${esc(heroName(plan.heroId))}</div>
      <div class="sub">${esc([t(plan.lane, {'Off lane':'Офлейн','Mid lane':'Мид','Safe lane':'Лёгкая'}[plan.lane] || plan.lane), lane].filter(Boolean).join(' · ') || t('Locked in','Пик подтверждён'))}</div></div></div>
      ${plan.partner ? `<p class="pick-why">${t('With','Вместе с')} ${esc(heroName(plan.partner.heroId))}</p>` : ''}${advice}`;
  }
  if (state.allies.length >= 5) return `<div class="label">${t('Your team is complete','Команда собрана')}</div><p class="note">${t('Mark your hero on the board for a lane plan.', 'Отметьте своего героя на доске для плана игры.')}</p>`;
  if (!recommendations.length) return `<div class="label">${t('Your shortlist','Ваш пул')}</div><p class="note">${state.heroPool.length ? t('No hero left for this position.', 'На этой позиции нет свободных героев.') : t('Add heroes to your pool on the board.', 'Добавьте героев в пул на доске.')}</p>`;
  const { first, rest, held, ai } = heroFocus(snapshot);
  const poolOnly = !ai && snapshot.unrankedPool;
  const id = first.heroId;
  const info = rationale(snapshot, first, heroName);
  const label = held ? t('Pinned','Закреплено') : ai ? t(`${aiName(chat?.provider)}’s pick`,`Выбор ${aiName(chat?.provider)}`) : poolOnly ? t('Available heroes','Доступны') : t('Local shortlist','Локальный расчёт');
  const note = first.hoveredBy ? t('Teammate hovering','Навёлся союзник') : held ? info.stat : info.summary || t('In your pool','В вашем пуле');
  const copy = key => `type="button" data-action="copy" data-id="${key}" title="${t('Copy','Скопировать')} ${esc(heroName(key))}"`;
  const why = held ? t('Paste the name in Dota and confirm the pick.', 'Вставьте имя в поиск Dota и подтвердите пик.') : info.why;
  const facts = [
    info.measured !== why && info.measured,
    info.risk && t('Risk · ', 'Риск · ') + info.risk,
    ai && !snapshot.unrankedPool && snapshot.localLeader && snapshot.localLeader !== id && t('Local leader · ','По статистике · ') + heroName(snapshot.localLeader)
  ].filter(Boolean);
  const more = facts.length || why.length > 82;
  return `<div class="pick-line"><span class="label">${label}</span>
    ${more ? `<button class="why-toggle" data-action="why" type="button" aria-expanded="${whyOpen}">${whyOpen ? t('Less','Свернуть') : t('Why?','Почему?')}</button>` : ''}<span>${state.allies.length+state.enemies.length}/10</span></div>
    <button class="lead" ${copy(id)}>${portrait(id)}<span><span class="name">${esc(heroName(id))}</span><span class="sub">${esc(note)}</span></span></button>
    <div class="pick-why${whyOpen && more ? ' full' : ''}" title="${esc(why)}">${esc(why)}</div>
    ${whyOpen && more ? facts.map(text => `<p class="why-stat">${esc(text)}</p>`).join('') : ''}
    <div class="backups">${rest.map(row => `<button class="alternative" ${copy(row.heroId)}>${portrait(row.heroId)}<span>${esc(heroName(row.heroId))}</span></button>`).join('')}</div>`;
}
function choiceControl() {
  const { first, held } = heroFocus(snapshot);
  if (snapshot.plan || !first || snapshot.state.allies.length >= 5) return '';
  const name = esc(heroName(first.heroId));
  return held ? `<button type="button" class="unpin" data-action="unpin">${t('Unpin','Открепить')} ${name}</button>` :
    `<button type="button" class="pick-green" data-action="prepare" data-id="${first.heroId}" title="${t('Copy name and pin. Confirm in Dota.', 'Закрепить и скопировать имя. Подтвердите в Dota.')}">${t('Pick','Пикнуть')} ${name}</button>`;
}
function statusLine() {
  if (copyMessage) return copyMessage;
  if (snapshot.released) return releaseMessage(snapshot,heroName);
  if (snapshot.prepared) return t('Pinned · confirm in Dota','Герой закреплён · подтвердите в Dota');
  const { chat, integration = {}, state } = snapshot;
  const status = integration.ai || {};
  const name = aiName(chat?.provider);
  if (snapshot.live?.tooLate && (!chat?.reply || chat.stale)) return t('Time is short · click a hero to copy','Мало времени · нажмите на имя');
  if (chat?.reply?.problems?.some(row => row.problem === 'taken' && row.heroId === chat.reply.pick?.heroId)) return t('Previous pick taken · local shortlist','Героя забрали · локальный расчёт');
  if (!snapshot.plan && chat?.refreshing) return t(`Updating with ${aiName()}…`,`Обновляем совет ${aiName()}…`);
  if (chat?.reply && chat.refreshing) return t('Updating · showing the last answer.','Обновляем · показан прошлый ответ');
  if (chat?.limit) return chat.limit.known ? `${t(`${aiName()} usage limit · resets at`,`Лимит ${aiName()} · до`)} ${new Date(chat.limit.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : t(`${aiName()} usage limit · try again later`,`Лимит ${aiName()} · попробуйте позже`);
  if (chat?.error) return chat.error;
  if (chat?.cancelled) return t(status.message || 'Draft changed. Ask again.', 'Запрос остановлен');
  if (chat?.stale) return snapshot.plan ? t('Previous plan','Прошлый план') : t('Draft changed · local shortlist','Драфт изменился · локальный расчёт');
  if (chat?.kind === 'pick' && chat.reply?.done && !snapshot.recommendations[0]?.advice) return t(`No valid ${name} pick · local shortlist`, `Нет доступного пика ${name} · локальный расчёт`);
  if (chat?.working) return t(status.message || `Asking ${name}…`,`Запрашиваем совет ${name}…`);
  if (chat?.reply?.done) return snapshot.plan ? t('Full plan on the board','Полный план на доске') : t('Click a hero to copy its name','Нажмите на имя, чтобы скопировать');
  if (account()?.checked && !readyToAsk()) return t(`Connect ${aiName()} in Settings.`,`Подключите ${aiName()} в настройках`);
  if (snapshot.state.uiLocale === 'ru') return `Союзники ${state.allies.length}/5 · Соперники ${state.enemies.length}/5`;
  const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const open = count(5 - state.enemies.length, 'enemy pick', 'enemy picks');
  if (!state.allies.length && !state.enemies.length) return `No picks yet · ${open} open`;
  return `${count(state.allies.length, 'ally', 'allies')} · ${count(state.enemies.length, 'enemy', 'enemies')} · ${open} open`;
}
// The chosen assistant's sign-in. ChatGPT needs a ChatGPT account, not an API key.
const account = () => snapshot?.state?.aiProvider === 'claude' ? snapshot.claude : snapshot?.codex;
function readyToAsk() {
  const info = account();
  return Boolean(info?.signedIn && (snapshot.state.aiProvider === 'claude' || info.method === 'chatgpt') && info.login.status !== 'waiting');
}
let previousContent = '';
function render() {
  if (!snapshot) return;
  const scroll = root.querySelector('.pick')?.scrollTop || 0;
  const previousHero = root.dataset.hero;
  root.dataset.hero = String(snapshot.plan?.heroId || snapshot.prepared?.heroId || snapshot.recommendations[0]?.heroId || '');
  if (previousHero !== root.dataset.hero) whyOpen = false;
  document.documentElement.lang = snapshot.state.uiLocale;
  const { state, chat, integration = {} } = snapshot;
  const asking = !!chat?.working;
  const live = snapshot.live || {};
  const conflict = (live.detectedMode && state.matchType !== live.detectedMode) || (live.detectedRole && state.role !== live.detectedRole);
  const source = conflict ? `Dota · Ranked${live.detectedRole ? ' · Pos ' + live.detectedRole : ''}`
    : !integration.vision?.enabled ? t('Screen off','Экран выкл.') : live.autoMode ? t('Auto · Ranked','Авто · Рейтинг') : t('Screen on','Экран вкл.');
  root.setAttribute('aria-busy', 'false');
  const html = `<header class="bar"><img class="phoenix" alt="" src="./assets/app.svg"><span class="pinned" title="Always on top" aria-label="Always on top"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M8 3h8l-1 8 4 4H5l4-4zM12 15v7"/></svg>${t('On top','Поверх')}</span><button type="button" class="side ${esc(state.side)}" data-action="side" title="${t('Your side (click to change)','Нажмите, чтобы сменить сторону')}">${state.side === 'unknown' ? t('Side?', 'Сторона?') : SIDES[state.side]}</button><button type="button" class="close" data-action="close" title="${t('Hide the mini window','Скрыть мини-окно')}${integration.miniHotkey ? ' · Ctrl + Shift + F8' : ''}" aria-label="${t('Hide the mini window','Скрыть мини-окно')}">×</button></header>
  <div class="context"><button data-action="mode" type="button" title="${t('Change match type','Сменить режим')}">${esc(t(MODES[state.matchType],{ranked:'Рейтинг',unranked:'Обычный',turbo:'Турбо',bots:'С ботами'}[state.matchType]))} ↻</button><span class="${conflict ? 'warn' : ''}">${esc(source)}</span><strong></strong></div>
  <div class="positions" role="group" aria-label="Your position">${POSITIONS.map(([value, label]) => `<button type="button" class="${state.role === value ? 'on' : ''}" data-action="role" data-role="${value}" aria-pressed="${state.role === value}" title="${value === 'any' ? 'Any position (Alt+0)' : `Position ${value} (Alt+${value})`}">${value === 'any' ? t('Any','Все') : label}</button>`).join('')}</div>
  <section class="pick">${pickBlock()}</section>
  <footer class="foot"><p class="status${chat?.stale || chat?.cancelled ? ' stale' : ''}" role="status">${esc(statusLine())}</p><div class="actions">${choiceControl()}<button type="button" class="ask" data-action="ask" ${pending === 'ask' || (!asking && !readyToAsk()) ? 'disabled' : ''}>${asking ? t('Stop','Стоп') : snapshot.plan ? t('Ask for a game plan','Запросить план игры') : esc(aiName())}</button></div>${Number.isInteger(integration.miniShortcuts) && integration.miniShortcuts < 6 ? `<p class="hint">${t('Alt shortcuts are taken by another app.', 'Часть сочетаний Alt занята другим приложением.')}</p>` : ''}</footer>`;
  if (html !== previousContent) {
    root.innerHTML = html;
    mountEmbers(root.querySelector('.bar'));
    previousContent = html;
    if (scroll && previousHero === root.dataset.hero) root.querySelector('.pick').scrollTop = scroll;
  }
  const clock = root.querySelector('.context strong');
  clock.classList.toggle('urgent', live.tooLate || live.seconds <= 5);
  clock.textContent = Number.isInteger(live.seconds) ? Math.floor(live.seconds / 60) + ':' + String(live.seconds % 60).padStart(2,'0') : '';
}
async function act(action, run) {
  if (pending) return;
  pending = action; render();
  try { const next = await run(); if (next?.heroes) snapshot = next; }
  catch (error) {
    pending = ''; render();
    previousContent = '';
    root.querySelector('.status')?.replaceChildren(document.createTextNode(error?.message || 'Something went wrong.'));
    return;
  }
  pending = ''; render();
}
function showCopied(name) {
  copyMessage = t('Copied ','Скопировано · ') + name;
  clearTimeout(copyTimer);
  copyTimer = setTimeout(() => { copyMessage = ''; render(); }, 1700);
}
root.addEventListener('click', event => {
  const target = event.target.closest('[data-action]');
  if (!target || !snapshot) return;
  const action = target.dataset.action;
  if (action === 'why') { whyOpen = !whyOpen; render(); root.querySelector('.pick').scrollTop = 0; return; }
  if (action === 'prepare' || action === 'unpin') {
    const key = snapshot.draftKey;
    copyMessage = '';
    act(action, async () => {
      const id = action === 'unpin' ? null : Number(target.dataset.id);
      const next = await api.prepareHero(id, key);
      if (id && next.prepared?.heroId === id) showCopied(heroName(id));
      return next;
    });
    return;
  }
  if (action === 'copy') {
    act(action, async () => {
      showCopied(await api.copyHero(Number(target.dataset.id)));
    });
    return;
  }
  if (action === 'mode') {
    const modes = Object.keys(MODES);
    act(action, () => api.updateState({ matchType: modes[(modes.indexOf(snapshot.state.matchType) + 1) % modes.length] }));
  }
  if (action === 'role') act(action, () => api.updateState({ role: target.dataset.role }));
  if (action === 'side') act(action, () => api.updateState({ side: snapshot.state.side === 'radiant' ? 'dire' : 'radiant' }));
  if (action === 'ask') act(action, () => snapshot.chat?.working ? api.stopAI() : api.askAI());
  if (action === 'close') act(action, () => api.setMiniWindow(false));
});
document.addEventListener('error', event => {
  const target = event.target;
  if (!(target instanceof HTMLImageElement)) return;
  if (target.dataset.fallback) { const fallback = target.dataset.fallback; target.removeAttribute('data-fallback'); target.src = fallback; }
  else target.classList.add('failed');
}, true);
api.onSnapshot(next => { snapshot = next; render(); });
api.getSnapshot().then(next => { snapshot = next; render(); }).catch(() => {});
