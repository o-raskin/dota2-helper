const esc = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Before the horn Dota counts down: -0:45.
export const clock = seconds => (seconds < 0 ? '-' : '') + Math.floor(Math.abs(seconds) / 60) + ':' + String(Math.abs(seconds) % 60).padStart(2, '0');
export const rate = item => Math.round(item.count * 100 / item.logs) + '%';
export const itemImage = src => src ? `<img src="${esc(src)}" alt="">` : '<span class="timing-gem" aria-hidden="true">◆</span>';

export function whyBuy(step, t) {
  if (step.reason === 'history') return t(`Next in ${step.votes} of ${step.games} games`, `Следом в ${step.votes} из ${step.games} игр`);
  const reasons = {
    detect: t('Reveal invisibility', 'Раскрыть невидимость'),
    silence: t('Dispel silence', 'Снять безмолвие'),
    accuracy: t('Pierce evasion', 'Пробить уклонение'),
    purge: t('Dispel protection', 'Снять защиту'),
    healing: t('Reduce healing', 'Снизить лечение'),
    hex: t('Prevent a hex burst', 'Пережить хекс'),
    magic: t('Reduce magic burst', 'Снизить магический урон'),
    pierce: t('Stun through BKB', 'Оглушить сквозь БКБ')
  };
  return `${step.against} · ${reasons[step.reason]}`;
}

export function partName(step, t) {
  if (step.key === step.next) return t('Buy outright','Целиком');
  if (step.next === 'recipe_' + step.key) return t('Recipe','Рецепт');
  return step.part;
}

function nextPurchase(plan, t, live) {
  const [first, ...after] = plan;
  const funds = first && (first.need == null ? '' : first.need ? t(` · need ${first.need}`, ` · ещё ${first.need}`) : t(' · ready',' · хватает'));
  return `<div class="tc-buy">
    ${first ? `<div class="tc-next">${itemImage(first.icon)}
       <div><b>${esc(first.name)}</b><small><span>${esc(partName(first, t))}</span> · ${first.price}${funds}</small></div>
       <strong>${first.reason !== 'history' ? t('Counter','Ответ') : first.median ? clock(first.median) : ''}</strong></div>
       <div class="tc-reason">${esc(whyBuy(first,t))}</div>` : `<div class="tc-end">${t('No supported next purchase', 'Мало данных для следующей покупки')}</div>`}
    <div class="tc-after">${after.length ? `<small>${t('Then','Далее')}</small>${after.map(step => itemImage(step.icon)).join(' › ')}` : ''}
      <small>${live ? t('Enemy','Враги') + ' · Ctrl ⇧ F10' : t('Preview','Пример')}</small></div>
  </div>`;
}

/** Starting items, most common first. Items already in the inventory are dimmed and ticked. */
export function startItems(start, t, { names = true } = {}) {
  return `<div class="tc-start-items">${start.items.map(item => `<span class="${item.owned ? 'owned' : ''}" title="${esc(item.name)}${item.count > 1 ? ' ×' + item.count : ''}${item.games ? ' · ' + item.games.toLocaleString() + t(' games', ' игр') : ''}">
      ${itemImage(item.icon)}${names ? `<small>${esc(item.name)}</small>` : ''}${item.count > 1 ? `<b>×${item.count}</b>` : ''}</span>`).join('')}</div>`;
}

function startList(start, t) {
  return `<div class="tc-start">
    <header><b>${t('Starting items','Стартовая закупка')}</b><small>${start.source === 'stratz' ? 'STRATZ · ' + esc(start.label) : t('League games','Турниры')}</small></header>
    ${startItems(start, t, { names: false })}
    <small class="tc-start-names">${start.items.map(item => esc(item.name) + (item.count > 1 ? ' ×' + item.count : '')).join(' · ')}</small>
  </div>`;
}

function threatPicker({ options, enemies, locale }) {
  const labels = { invis_sword:'Shadow', silver_edge:'Silver', glimmer_cape:'Glimmer', orchid:'Orchid',
    bloodthorn:'Thorn', butterfly:'Butterfly', ghost:'Ghost', ethereal_blade:'Ethereal', aeon_disk:'Aeon',
    wind_waker:'Wind', heart:'Heart', satanic:'Satanic', sheepstick:'Hex', dagon:'Dagon', black_king_bar:'BKB' };
  return `<div class="tc-picker">
    <header>${locale === 'ru' ? 'Видел у врагов' : 'Seen on enemies'} · ${enemies.length}<button data-key="close">×</button></header>
    <div>${options.map(item => `<button data-key="${item.key}" title="${esc(item.name)}" aria-label="${esc(item.name)}" aria-pressed="${enemies.includes(item.key)}">
      ${itemImage(item.icon)}<span>${esc(labels[item.key] || item.name)}</span></button>`).join('')}</div>
    <small>${locale === 'ru' ? 'Повторный клик снимает отметку' : 'Click again to unmark'} · Ctrl ⇧ F10</small>
  </div>`;
}

export function timingCard({ heroId, name, patch, locale, scope, point, sample, item, plan, start }) {
  const ru = locale === 'ru';
  const t = (en, ruText) => ru ? ruText : en;
  const keys = ['lh', 'gpm', 'xpm'];
  const role = scope === 'any' ? t('All roles','Все роли') : t('Pos.','Поз.') + ' ' + scope;
  const time = sample ? (sample.paused ? 'Ⅱ ' : '') + clock(sample.seconds) : t('Preview','Пример');
  return `<section class="timing-card${plan || start ? ' with-plan' : ''}">
    <div class="tc-head">
      <img src="./assets/heroes/${Number(heroId)}.png" alt="">
      <div><b>${esc(name)}</b><small>${role}${point ? ' · ' + t('League','Турниры') + ' × ' + point.count : ''} · ${esc(patch)}</small></div>
      <strong>${time}</strong>
    </div>
    <div class="tc-grid">
      <span></span><span>${t('Last hits','Добивания')}</span><span>GPM</span><span>XPM</span>
      <small>${sample ? t('Now','Сейчас') : t('Mid 50%','50% игр')}</small>
      ${keys.map(k => sample ? `<b>${sample[k] ?? '—'}</b>` : `<small>${point[k].low}–${point[k].high}</small>`).join('')}
      ${point ? `<strong>${t('By','К')} ${point.minute}:00</strong>${keys.map(k => `<strong>${point[k].median}</strong>`).join('')}`
        : `<small class="tc-sparse">${t('Too few games at this minute', 'Мало игр для сравнения к этой минуте')}</small>`}
    </div>
    ${start ? startList(start, t) : plan ? nextPurchase(plan, t, !!sample) : `<div class="tc-item">${item
      ? `${itemImage(item.icon)}<b>${esc(item.name)}</b><small>${sample ? t('Stats','Стат.') : rate(item)}</small><strong>${clock(item.median)}</strong>`
      : `<small>${t('No common purchase for this interval','Нет частой покупки в этом интервале')}</small>`}</div>`}
  </section>`;
}

if (window.onTimingCard) {
  let session, previous;
  window.onTimingCard(card => {
    document.documentElement.lang = card.locale;
    session = card.session;
    const html = card.options ? threatPicker(card) : timingCard(card);
    if (html !== previous) document.body.innerHTML = previous = html;
  });
  document.addEventListener('click', event => {
    const key = event.target.closest('[data-key]')?.dataset.key;
    if (key) window.timingThreat(key, session);
  });
}
