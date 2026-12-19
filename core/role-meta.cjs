'use strict';
const rounded = value => Math.round(value * 10) / 10;
const valid = sample => Number.isInteger(sample?.games) && sample.games >= 300 &&
  Number.isFinite(sample.rate) && sample.rate >= 0 && sample.rate <= 100;
const measure = sample => ({ games: sample.games, rate: rounded(sample.rate) });

// Preserve the rank baseline. Estimate the effect of switching roles from
// within-source differences, never from comparing two different populations.
function signals(meta, heroId, role, baseline) {
  if (!meta) return null;
  const extra = {};
  let shift = 0;
  const byRole = meta.position?.rows?.[heroId];
  if (valid(byRole?.[role])) {
    const sample = byRole[role];
    const rows = Object.values(byRole).filter(valid);
    const total = rows.reduce((n, x) => n + x.games, 0);
    const overall = rows.reduce((n, x) => n + x.rate * x.games, 0) / total;
    const confidence = sample.games / (sample.games + 1200);
    shift += confidence * Math.max(-5, Math.min(5, sample.rate - overall));
    extra.position = { ...measure(sample), role, share: rounded(100 * sample.games / total), source: meta.position.label || null };
  }
  const high = meta.high?.rows?.[heroId]?.[role];
  if (valid(high)) {
    extra.high = { ...measure(high), role, days: meta.high.days };
    shift += Math.max(-0.35, Math.min(0.35, (high.rate - 50) * 0.05)) * high.games / (high.games + 1500);
  }
  const trend = meta.trends?.[heroId];
  for (const key of ['three', 'seven']) {
    const sample = trend?.[key];
    if (sample?.games >= 20) extra[key] = { games: sample.games, rate: rounded(100 * sample.wins / sample.games),
      picked: rounded(100 * sample.presence) };
  }
  if (extra.three && extra.seven) {
    const { three, previous } = trend;
    if (previous?.games >= 20 && meta.windows.previous >= 500 && meta.windows.three >= 500)
      extra.pickChange = rounded((three.presence - previous.presence) * 100);
    // The three-day sample already contributes to the patch rate. Limit its
    // additional influence and avoid treating the nested 7-day rate as independent.
    shift += Math.max(-1, Math.min(1, (extra.three.rate - baseline * 100) * 0.2 * three.games / (three.games + 400)));
  }
  return Object.keys(extra).length ? { ...extra, shift: rounded(shift) } : null;
}
function trendBrief(extra) {
  if (!extra) return '';
  const point = sample => sample.rate + '%/' + sample.games;
  const parts = [];
  if (extra.position) parts.push('pos' + extra.position.role + ' ' + point(extra.position));
  if (extra.high) parts.push('Imm pos' + extra.high.role + ' ' + point(extra.high));
  if (extra.three || extra.seven) parts.push(['three','seven'].filter(k => extra[k]).map(k => (k === 'three' ? '3d ' : '7d ') + point(extra[k])).join(' '));
  if (extra.pickChange != null) parts.push('pick Δ ' + (extra.pickChange > 0 ? '+' : '') + extra.pickChange + 'pp');
  return parts.join(', ');
}
module.exports = { signals, trendBrief };
