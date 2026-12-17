// Renderer-only presentation shared by the board and the non-focusable window.
export async function loadFonts(api) {
  if (!api?.getDotaFonts) return;
  try {
    const fonts = await api.getDotaFonts();
    await Promise.allSettled(fonts.map(async ({ family, weight, bytes }) => {
      const face = new FontFace('DD' + family, bytes, { weight: String(weight) });
      document.fonts.add(await face.load());
    }));
  } catch { /* The UI also runs without Dota or when Steam is offline. */ }
}

export function heroFocus(snapshot, inspected) {
  const rows = snapshot.recommendations || [];
  const first = snapshot.prepared || rows.find(row => row.heroId === inspected) || rows[0];
  const rest = rows.filter(row => row.heroId !== first?.heroId).slice(0, 2);
  return { first, rest, leader: rows[0], held: Boolean(snapshot.prepared), ai: first?.advice === 'pick' };
}

function firstReason(text, name) {
  // Suppress machine-readable output as well as backup instructions. The full
  // answer is available separately. Never reuse this text for another hero.
  const lines = String(text || '').replace(/[*#_`]/g, '').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim().replace(/^[-•]\s*/, '').replace(/\s+(?:PICK|PLAN|BACKUPS)\s*:.*$/i, '');
    if (/^(?:PICK|PLAN|BACKUPS)\s*:/i.test(line) || !line || line.length <= 5) continue;
    if (/^(?:alternatives?|backups?|запасные|альтернативы|замены)(?=\s|:|$)/iu.test(line)) break;
    const heading = line.replace(/^(?:best pick|pick|лучший пик|выбор|пик)\s*[:—-]?\s*/iu, '').replace(/[.:!]+$/, '');
    if (heading.toLowerCase() === name.toLowerCase()) continue;
    const sentence = line.split(/(?<=[.!?])\s+(?=[A-ZА-ЯЁ])/u)[0];
    return sentence.length > 150 ? sentence.slice(0,147).replace(/\s+\S*$/, '') + '…' : sentence;
  }
  return '';
}

export function rationale(snapshot, row, name) {
  const ru = snapshot.state.uiLocale === 'ru';
  const t = (en, rus) => ru ? rus : en;
  const e = row.evidence || {};
  const ai = row.advice === 'pick' && !snapshot.chat?.stale;
  const poolOnly = snapshot.unrankedPool && !ai;
  const pairs = snapshot.state.matchType === 'bots' ? [] : [
    ...(e.vs || []).map(r => ({ ...r, word: t('vs', 'против') })),
    ...(e.with || []).map(r => ({ ...r, word: t('with', 'вместе с') }))
  ].sort((a, b) => b.delta - a.delta);
  const best = pairs.find(p => p.delta > 0);
  const worst = pairs.findLast(p => p.delta <= -0.3);
  const percent = x => String(x).replace('.', ru ? ',' : '.') + '%';
  const point = p => (p.delta > 0 ? '+' : '') + p.delta.toFixed(1).replace('.', ru ? ',' : '.') + t(' pp ', ' п. п. ') + p.word + ' ' + name(p.heroId);
  const rate = e.signals?.position || e.hero;
  const stat = rate ? (e.signals?.position ? t('Pos ', 'Поз. ') + snapshot.state.role : t('Patch', 'Патч')) + ' · ' + percent(rate.rate) : '';
  const record = e.personal ? t('You ', 'Вы ') + e.personal.wins + '–' + (e.personal.games - e.personal.wins) : '';
  const meta = rate?.games ? stat + ' · ' + rate.games.toLocaleString(ru ? 'ru-RU' : 'en-US') + t(' games', ' игр') : '';
  const stamp = best ? point(best) : meta || record;
  const measured = best ? stamp + ' · ' + best.games.toLocaleString(ru ? 'ru-RU' : 'en-US') + t(' games', ' игр') : stamp;
  const reason = ai ? firstReason(snapshot.chat?.reply?.text, name(row.heroId)) : '';
  const why = reason || measured || (poolOnly ? t('In your pool · no statistics yet', 'Из вашего пула · статистики пока нет')
    : t('Available for this draft', 'Доступен для текущего драфта'));
  const risk = row.hoveredBy ? t('A teammate is hovering this hero.', 'Союзник навёлся на этого героя.')
    : row.fits === false ? t('Outside the recommended position.', 'Необычная позиция для героя.')
    : worst ? point(worst) : '';
  const summary = [stat, record].filter(text => text && !why.startsWith(text)).join(' · ');
  return { why, stamp, measured, stat, record, risk, reason, summary };
}

export function releaseMessage(s, name) {
  if (!s.released) return '';
  const ru = s.state.uiLocale === 'ru';
  const notes = ru ? { banned: 'в бане', enemy: 'у соперника', ally: 'в вашей команде. Это вы?', changed: 'выбор сброшен' }
    : { banned: 'banned', enemy: 'taken by the enemy', ally: 'on your team. Is this you?', changed: 'selection cleared' };
  return name(s.released.id) + ' · ' + notes[s.released.reason];
}
