import { timingCard, clock, rate, itemImage, whyBuy, partName, startItems } from './timing-card.js';

const metrics = ['lh', 'gpm', 'xpm'];

export function createTimingsView({ api, render, update, esc, t, icon, button, toggle, imageHtml }) {
  let selected = null, role = null, minute = 15, metric = 'lh', request, report, retry;
  let bag = [], threats = [], active, planKey, plan, planError;
  // STRATZ purchases for the player's rank bracket: one request per hero, position and bracket.
  let rankKey = null, rankReport = null, locale = 'en';
  const statNames = () => ({ lh: t('Last hits', 'Добивания'), gpm: 'GPM', xpm: 'XPM' });
  // When saved data was fetched: 19 Dec, 03:02.
  const when = at => new Date(at).toLocaleString(locale === 'ru' ? 'ru-RU' : 'en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  // The checkpoint ahead of the game clock, as on the overlay: 1:00 until 0:59, 2:00 from 1:00.
  const target = seconds => seconds < 0 ? report.step : (Math.floor(seconds / (report.step * 60)) + 1) * report.step;
  const startStrip = (items, note) => `<div class="tm-start"><b>${t('Start','Старт')}</b>${startItems({ items }, t)}<small>${note}</small></div>`;

  function load(id, patch) {
    const key = [id, patch?.name, patch?.since].join('/');
    if (request?.key === key) return;
    clearTimeout(retry);
    bag = []; threats = []; plan = null; planKey = null;
    const job = request = { key };
    report = null;
    if (!patch) return;
    api.getTimings(id).catch(() => ({ error: 'network' })).then(result => {
      if (request !== job) return;
      report = result;
      if (result.retryAt > Date.now()) retry = setTimeout(() => { request = null; render(); }, result.retryAt - Date.now() + 50);
      render();
    });
  }

  function action(name, value) {
    if (name === 'metric') metric = value;
    if (name === 'minute') minute = Number(value);
    if (name === 'hero') { selected = Number(value) || null; role = null; }
    if (name === 'role') role = value;
    if (name === 'retry') request = null;
    if (name === 'rank-retry') rankKey = null;
    if (name === 'side') return update({ timingSide: value });
    if (name === 'own' && value && bag.length < 15) bag.push(value);
    if (name === 'remove') bag.splice(Number(value), 1);
    if (name === 'bought' && plan?.length && plan[0].keep.length < 15) bag = [...plan[0].keep, plan[0].key];
    if (name === 'reset') { bag = []; threats = []; }
    if (name === 'threat') {
      if (active?.inventory) return api.markEnemyItem(value, active.session);
      threats = threats.includes(value) ? threats.filter(k => k !== value) : [...threats, value];
    }
    render();
  }

  function shopping(hero, scope, point, position) {
    if (!report?.shop) return report?.groups ? `<p class="tm-no-shop">${t('Waiting for current recipes.','Ждём актуальные рецепты предметов.')}</p>` : '';
    const { shop, icons } = report;
    const live = Array.isArray(active?.inventory);
    const inventory = live ? active.inventory : bag;
    const enemies = live ? active.enemies : threats;
    const seconds = live ? active.seconds : (point?.minute || minute) * 60;
    const input = { heroId: hero.id, role: scope, position, inventory, enemies, seconds, gold: live ? active.gold : null };
    const key = JSON.stringify(input);
    if (key !== planKey) {
      planKey = key;
      if (!live) plan = null;
      planError = false;
      api.itemPlan(input).then(value => {
        if (key === planKey) { plan = value; render(); }
      }).catch(() => { if (key === planKey) { plan = null; planError = true; render(); } });
    }
    const slots = inventory.map((k, i) => {
      const name = shop[k]?.name || k.replaceAll('_',' ');
      return `<button title="${esc(name)}" aria-label="${esc(name)}" ${live ? 'disabled' : `data-timing="remove" data-value="${i}"` }>${icons[k] ? itemImage(icons[k]) : esc(name)}</button>`;
    }).join('');
    const options = live ? '' : Object.keys(shop).sort((a,b) => shop[a].name.localeCompare(shop[b].name))
      .map(k => `<option value="${k}">${esc(shop[k].name)}</option>`).join('');
    const first = plan?.[0];
    const funding = first?.need == null ? '' : first.need ? t(` · need ${first.need}`, ` · ещё ${first.need} золота`) : t(' · affordable',' · хватает золота');
    const status = live ? 'GSI' : t('Preview','Пример');
    return `<section class="tm-shop">
      <header><h2>${t('Purchase plan','План покупок')}</h2><span>${status} · ${clock(seconds)}${live && active.gold != null ? ' · ' + active.gold + t(' gold',' золота') : ''}</span></header>
      <div class="tm-chain">${plan?.map((step,i) => `<div title="${esc(whyBuy(step,t))}">
        ${itemImage(step.icon)}<div><b>${esc(step.name)}</b>
          <small>${step.reason === 'history' ? (step.median ? clock(step.median) + ' · ' : '') + step.votes + '/' + step.games : t('Counter','Ответ') + ' · ' + esc(step.against)}</small></div>
        </div>`).join('') || `<span>${planError ? t('Could not load purchases','Не удалось загрузить покупки') : plan ? t('Too few similar builds for another step.','Для следующего шага мало похожих сборок.') : t('Checking builds…','Сверяем сборки…')}</span>`}</div>
      ${first ? `<div class="tm-buy-line"><div><b>${esc(first.next === first.key ? first.name : partName(first,t))} · ${first.price}${funding}</b>
        <span>${esc(whyBuy(first,t))}${first.next !== first.key ? t(' · to finish ',' · до сборки ') + first.cost : ''}</span></div>
        ${live ? '' : `<button class="button small-button" data-timing="bought" ${first.keep.length >= 15 ? 'disabled' : ''}>${t('Mark complete','Собрано')} ✓</button>`}</div>` : ''}
      <div class="tm-stock"><b>${t('Owned','У меня')}</b>${slots}
        ${live ? (slots ? '' : '—') : `<select id="tm-own" aria-label="${t('Add owned item','Добавить свой предмет')}" ${inventory.length >= 15 ? 'disabled' : ''}>
          <option value="">+ ${t('Item or part','Предмет или часть')}</option>${options}</select>
          <button data-timing="reset">${t('Reset preview','Сбросить пример')}</button>`}</div>
      <div class="tm-stock tm-threats"><b>${t('Enemy','У врагов')}</b>${report.threats.map(k => `<button data-timing="threat" data-value="${k}" title="${esc(shop[k].name)}"
          aria-label="${esc(shop[k].name)}" aria-pressed="${enemies.includes(k)}">${icons[k] ? itemImage(icons[k]) : esc(shop[k].name)}</button>`).join('')}</div>
      <p>${active && !live ? t('Inventory missing. Manual items affect the preview only.', 'Инвентарь не получен. Свои предметы вручную можно добавить только для примера.') :
        t('Mark items you saw on enemies. Click again to remove.', 'Отметь замеченные предметы врагов. Повторный клик снимает отметку.')}
        ${enemies.length ? '<b>' + enemies.map(k => esc(shop[k]?.name)).join(' · ') + '</b>' : ''}</p>
    </section>`;
  }

  function graph(group, point) {
    const names = statNames();
    const points = group.points;
    const max = Math.max(1, ...points.map(p => p[metric].high));
    const xy = (p, i, field) => [((i + .5) * 720 / points.length).toFixed(1), (126 - 110 * p[metric][field] / max).toFixed(1)];
    const path = field => points.map((p, i) => xy(p, i, field).join(','));
    const band = [...path('high'), ...path('low').reverse()].join(' ');
    const [x, y] = xy(point, points.indexOf(point), 'median');
    // A label every 5 minutes, every 10 in long samples. Rows of purchases pick any minute.
    const every = points.at(-1).minute > 60 ? 10 : 5;
    const ticks = points.filter(p => p.minute % every === 0);
    return `<div class="tm-stats">${metrics.map(key => `
      <button data-timing="metric" data-value="${key}" aria-pressed="${metric === key}" data-focus="tm-${key}">
        <span>${names[key]}</span>
        <b>${point[key].median}</b>
        <small>${point[key].low}–${point[key].high}</small>
      </button>`).join('')}</div>
      <div class="tm-graph">
        <svg viewBox="0 0 720 132" preserveAspectRatio="none" aria-hidden="true">
          <path stroke="#ffffff17" d="M0 16H720 M0 53H720 M0 90H720 M0 126H720"/>
          <polygon points="${band}" fill="#76cce333" stroke="none"/>
          <polyline points="${path('median').join(' ')}" stroke="#8de4ed" stroke-width="2.5"/>
          <path stroke="#b8f2fd99" stroke-dasharray="3 5" d="M${x} 0V132"/>
          ${ticks.map(p => { const [cx, cy] = xy(p, points.indexOf(p), 'median'); return `<circle cx="${cx}" cy="${cy}" r="3.3" fill="#aceaf6" stroke="#132e42"/>`; }).join('')}
          <circle cx="${x}" cy="${y}" r="7" stroke="#c0fcff" fill="#427a85" stroke-width="2.5"/>
        </svg>
        <div class="tm-ticks">${points.map(p => !ticks.includes(p) ? '<span></span>' : `<span><button data-timing="minute" data-value="${p.minute}" data-focus="tm-m-${p.minute}"
          aria-pressed="${p === point}" title="${p.minute}:00 · ${names[metric]} · ${p[metric].median} · n = ${p.count}">
          <b>${p[metric].median}</b>${p.minute}:00</button></span>`).join('')}</div>
      </div>
      <div class="tm-caption"><span>${t('Median and middle 50% of games','Медиана и диапазон от 25-го до 75-го процентиля')}</span>
        <span>${t('Games at','Игр к')} ${point.minute}:00 · ${point.count}</span></div>`;
  }

  function purchases(group, point) {
    const rows = group.items.filter(item => item.median <= group.points.at(-1).minute * 60);
    return `<section class="panel tm-purchases">
      <header><h2>${t('Frequent purchases', 'Частые покупки')}</h2><span>${t('First purchase in each game','Первая покупка в матче')}</span></header>
      ${group.start?.items.length ? startStrip(group.start.items.map(item => ({ ...item, icon: report.icons[item.key] })), t(`Before the horn, in half of ${group.start.games} games or more`, `До горна, хотя бы в половине из ${group.start.games} игр`)) : ''}
      ${!rows.length ? `<p>${t('Not enough repeated purchases for this hero.', 'По этому герою мало повторяющихся покупок.')}</p>` :
      `<div class="tm-items">
        <div class="tm-row"><span>${t('Item','Предмет')}</span><span>${t('Median','Медиана')}</span><span>${t('Middle 50%','50% покупок')}</span><span>${t('Pick rate','Частота')}</span></div>
        ${rows.map(item => {
          const mark = group.points.find(p => p.minute * 60 >= item.median);
          return `<button class="tm-row" data-timing="minute" data-value="${mark.minute}" data-focus="tm-i-${item.key}"
            aria-pressed="${mark === point}" title="${t('Show','Показать')} ${mark.minute}:00">
            <span>${itemImage(report.icons[item.key])}${esc(item.name)}</span>
            <b>${clock(item.median)}</b><span>${clock(item.low)}–${clock(item.high)}</span>
            <span><small>${item.count} / ${item.logs}</small>${rate(item)}</span>
          </button>`;
        }).join('')}
      </div>`}
    </section>`;
  }

  function loadRank(hero, scope, info) {
    const key = [hero.id, scope, info?.connected ? info.active : ''].join('/');
    if (rankKey === key) return;
    rankKey = key;
    rankReport = null;
    if (!info?.connected || !info.active) return;
    api.stratzItems(hero.id, scope).catch(() => ({ error: 'network' })).then(result => {
      if (rankKey !== key) return;
      rankReport = result;
      render();
    });
  }

  function rankPurchases(hero, scope, info) {
    loadRank(hero, scope, info);
    const where = scope === 'any' ? t('all positions', 'все позиции') : t('position ', 'позиция ') + scope;
    const head = `<header><h2>${t('At your rank', 'На вашем ранге')}</h2><span>STRATZ${info?.active ? ' · ' + esc(info.label) + ' · ' + where : ''}</span></header>`;
    const note = (text, retryable = false) => `<section class="panel tm-purchases tm-rank">${head}<p>${text}</p>
      ${retryable ? `<p><button class="button small-button" data-timing="rank-retry">${t('Retry', 'Повторить')}</button></p>` : ''}</section>`;
    if (!info?.connected) return note(t('Connect STRATZ in Settings to see what players in your rank bracket buy on this hero.',
      'Подключите STRATZ в настройках, чтобы видеть, что покупают на этом герое игроки вашего ранга.'));
    if (!info.active) return note(t('Choose a rank bracket in Settings, on the STRATZ card.', 'Выберите ранг в настройках, на карточке STRATZ.'));
    if (!rankReport) return note(t('Loading purchases from STRATZ…', 'Загружаем покупки из STRATZ…'));
    if (rankReport.error) return note(({
      limit: t('STRATZ request limit reached. Try again in a minute.', 'Достигнут лимит запросов STRATZ. Повторите через минуту.'),
      token: t('STRATZ rejected the token. Connect it again in Settings.', 'STRATZ не принял токен. Подключите его снова в настройках.'),
      network: t('STRATZ is unavailable. Try again in a minute.', 'STRATZ недоступен. Повторите через минуту.'),
    })[rankReport.error] || (rankReport.message ? esc(rankReport.message) : t('STRATZ returned no purchases for this hero.', 'STRATZ не вернул покупки по этому герою.')),
      rankReport.error !== 'token');
    if (!rankReport.items.length) return note(t('STRATZ has too few games on this hero and position.', 'У STRATZ мало игр на этом герое и позиции.'));
    const start = rankReport.start?.items.length ? startStrip(rankReport.start.items.map(item => ({ ...item, icon: rankReport.icons?.[item.key] })),
      t('Before the horn, in games of your bracket', 'До горна, в играх вашего ранга')) : '';
    return `<section class="panel tm-purchases tm-rank">${head}${start}
      <div class="tm-items">
        <div class="tm-row"><span>${t('Item','Предмет')}</span><span>${t('Median','Медиана')}</span><span>${t('Middle 50%','50% покупок')}</span><span>${t('Games · win rate','Игр · винрейт')}</span></div>
        <ol class="tm-rank-items">${rankReport.items.map(item => `<li class="tm-row" data-key="${esc(item.key)}">
          <span>${itemImage(rankReport.icons?.[item.key])}${esc(item.name)}</span>
          <b>${clock(item.median)}</b><span>${clock(item.low)}–${clock(item.high)}</span>
          <span><small>${item.games.toLocaleString()}</small>${item.rate}%</span></li>`).join('')}</ol>
      </div>
      <p class="tm-rank-note">${rankReport.at ? t('STRATZ data of ', 'Данные STRATZ от ') + when(rankReport.at) + (rankReport.stale ? t(' (STRATZ did not answer, saved copy)', ' (STRATZ не ответил, сохранённая копия)') : '') + '. ' : ''}${t('First purchase of each item in recent games of your bracket, from the same item list as Frequent purchases. Win rate counts games that bought the item, so late items look stronger.',
        'Первая покупка каждого предмета в недавних играх вашего ранга, по тому же списку предметов, что и «Частые покупки». Винрейт считается по играм, где предмет купили, поэтому у поздних предметов он выше.')}</p>
    </section>`;
  }

  function controls(snapshot, preview) {
    const { state, integration, timings } = snapshot;
    const gsi = integration.gsi || {};
    const side = state.timingSide || 'right';
    const configured = gsi.configured && gsi.launchOptionSet !== false && gsi.listening && !gsi.error;
    const status = !state.timingOverlay ? t('Off','Выключено') :
      timings.hidden ? t('Hidden until next match','Скрыто до следующего матча') :
      state.matchType === 'turbo' ? t('Unavailable in Turbo','Недоступно в Турбо') :
      ({ live: t('Live','В матче'), loading: t('Loading games…','Загрузка матчей…'), sparse: t('Too few games at this minute','Мало игр к этой минуте'),
        network: t('OpenDota unavailable','OpenDota недоступна'), patch: t('Waiting for patch','Ждём данные патча') })[timings.status]
      || (configured ? t('Waiting for a match','Ожидание матча') : t('Set up GSI','Настрой GSI'));
    return `<aside>
      <section class="panel tm-controls">
        ${toggle(t('In-game overlay','Поверх игры'), status, state.timingOverlay, 'toggle-timing')}
        <div class="tm-preview">${preview || `<div>${icon('clock')}${t('Preview needs a sample','Для примера нужны матчи')}</div>`}</div>
        <div class="tm-place">${t('Screen edge','Край экрана')}
          <div>${['left','right'].map((s,i) => `<button data-timing="side" data-value="${s}" aria-pressed="${side === s}">${i ? t('Right','Справа') : t('Left','Слева')}</button>`).join('')}</div>
        </div>
        <p>${t('Preview any hero here. In game, the overlay follows your own hero and draft position. Clicks pass through to Dota.', 'Здесь можно посмотреть любого героя. В игре панель покажет твоего героя и позицию из драфта. Клики проходят в Dota.')}</p>
        <div class="tm-key">${t('Show or hide','Показать или скрыть')}<kbd>Ctrl + Shift + F9</kbd></div>
        <div class="tm-key">${t('Mark enemy items','Предметы врагов')}<kbd>Ctrl + Shift + F10</kbd></div>
        ${state.timingOverlay && integration.itemHotkey === false ? `<p>${t('Shortcut unavailable. Mark items here.', 'Клавиши заняты. Отмечай предметы здесь.')}</p>` : ''}
        ${state.timingOverlay && integration.timingHotkey === false ? `<p>${t('Shortcut unavailable. Use the switch above.', 'Клавиши заняты. Используй переключатель выше.')}</p>` : ''}
        <button class="tm-feed" data-action="timing-feed">${icon('signal')}${configured ? t('GSI configured','GSI настроен') : t('Set up Dota game feed','Настроить подключение Dota')}${icon('arrow')}</button>
        ${gsi.configured && gsi.itemsEnabled === false ? button(t('Enable inventory in GSI','Включить инвентарь GSI'), 'install-gsi', { small:true }) : ''}
        ${gsi.upgraded ? `<p>${t('Restart Dota to receive items.', 'Перезапусти Dota для получения предметов.')}</p>` : ''}
        ${configured ? '' : `<p>${t('Enable the feed, add -gamestateintegration in Steam and restart Dota.', 'Включи GSI, добавь -gamestateintegration в параметры запуска Steam и перезапусти Dota.')}</p>`}
      </section>
      <section class="panel tm-help"><h2>${t('Reading the numbers','Как читать цифры')}</h2>
        <p>${t('The preview shows the middle 50% of games. In a match this row shows your current last hits, gold and XP per minute.', 'В эти диапазоны попадает половина результатов. В матче на их месте появятся твои добивания, золото и опыт в минуту.')}</p>
        <p>${t('Positions are estimated from the lane and last hits at 10:00. With fewer than 8 games on your position, the overlay uses all roles and labels them.', 'Позицию оцениваем по линии и добиваниям на 10:00. Если для позиции меньше 8 игр, на панели появляется пометка «Все роли» и общий расчёт.')}</p>
        <p>${t('The fraction shows how many builds took this step next. Counters are situational rules, separate from match statistics.', 'Дробь показывает, в скольких играх этот предмет был следующим среди подходящих. Ответ на предмет врага подбирается по отдельному правилу.')}</p>
      </section></aside>`;
  }

  function view(snapshot) {
    const { heroes, state, timings = {} } = snapshot;
    locale = state.uiLocale;
    const current = timings.heroId || state.myHero;
    const hero = heroes.find(h => h.id === (selected || current || 97)) || heroes[0];
    load(hero.id, timings.patch);
    const groups = report?.groups;
    const scope = role || (groups?.[state.role]?.points.length ? state.role : 'any');
    const group = groups?.[scope];
    const point = group?.points.find(p => p.minute >= minute) || group?.points.at(-1);
    active = hero.id === timings.heroId ? timings : null;
    const planner = shopping(hero, scope, point, role || state.role);
    // A purchase usual in the five minutes before the chosen minute.
    const item = group?.items.filter(it => it.median <= point?.minute * 60 && it.median > (point.minute - 5) * 60)
      .sort((a, b) => b.count - a.count)[0];
    const sample = active?.inventory ? active : undefined;
    const benchmark = sample ? group?.points.find(p => p.minute === target(sample.seconds)) : point;
    const preview = (benchmark || (sample && plan)) && timingCard({ heroId: hero.id, name: hero.localized_name, patch: report.patch,
      scope, locale: state.uiLocale, point: benchmark, sample, plan, item: item && { ...item, icon: report.icons[item.key] } });
    const positions = ['any','1','2','3','4','5'];
    const roleLabels = t(['All roles','Carry','Mid','Offlane','Soft support','Hard support'],
      ['Все роли','Керри','Мид','Офлейн','Поддержка','Полная поддержка']);
    const empty = !timings.patch ? t('Waiting for Valve to confirm the current patch.', 'Ждём подтверждения патча от Valve.') :
      !report ? t('Loading league games…','Загружаем турнирные матчи…') :
      report.error ? t('OpenDota is unavailable. Try again in a minute.', 'Нет ответа от OpenDota. Повтори через минуту.') :
      t(`Only ${group.count} games. Need at least ${report.minimum} at a checkpoint.`, `Найдено игр — ${group.count}. Для расчёта на одной отметке нужно хотя бы ${report.minimum}.`);
    return `<div class="tm-page">
      <div class="tm-main">
        <section class="panel tm-summary">
          <div class="tm-hero">${imageHtml(hero, 'tm-portrait')}
            <div>
              <span class="tm-source">OpenDota · ${t('League matches','Турнирные матчи')} ${timings.patch ? '· ' + esc(timings.patch.name) : ''}${report?.at ? ' · ' + when(report.at) : ''}${report?.stale ? ' · ' + t('OpenDota did not answer, saved copy', 'OpenDota не ответила, сохранённая копия') : ''}</span>
              <div class="tm-choice">
                <select id="timing-hero" data-focus="timing-hero" aria-label="${t('Hero','Герой')}">
                  ${[...heroes].sort((a,b) => a.localized_name.localeCompare(b.localized_name)).map(h =>
                    `<option value="${h.id}" ${hero.id === h.id ? 'selected' : ''}>${esc(h.localized_name)}</option>`).join('')}
                </select>
                <select id="timing-role" data-focus="timing-role" aria-label="${t('Position','Позиция')}" ${groups ? '' : 'disabled'}>
                  ${positions.map((value,i) => `<option value="${value}" ${scope === value ? 'selected' : ''}>${i ? i + ' · ' : ''}${roleLabels[i]}${groups ? ' (' + groups[value].count + ')' : ''}</option>`).join('')}
                </select>
              </div>
            </div>
            ${selected && current && hero.id !== current ? `<button class="button small-button" data-timing="hero" data-value="">${t('My hero','Мой герой')}</button>` : ''}
          </div>
          ${planner}
          ${point ? `<header><h2>${t('By','К')} ${point.minute}:00</h2><span>${t('Select a metric and a minute','Выбери показатель и минуту')}</span></header>${graph(group, point)}` :
            `<div class="tm-empty"><p>${empty}</p>
              ${report?.error ? button(t('Retry','Повторить'), 'retry-timings', { icon:'refresh', disabled: report.retryAt > Date.now() }) : ''}
              ${!timings.patch && !snapshot.stats?.loadingMeta ? button(t('Check patch','Проверить патч'), 'refresh-stats', { icon:'refresh' }) : ''}
              ${scope !== 'any' && groups?.any.points.length ? `<button class="button" data-timing="role" data-value="any">${roleLabels[0]}</button>` : ''}
            </div>`}
        </section>
        ${point ? purchases(group, point) : ''}
        ${rankPurchases(hero, role || (/^[1-5]$/.test(state.role) ? state.role : 'any'), snapshot.stratz)}
      </div>${controls(snapshot, preview)}
    </div>`;
  }
  return { view, action };
}
