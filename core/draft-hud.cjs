'use strict';

// Local, binary glyph templates from the draft HUD. Digits are normalized to
// 10x16. Roles include the icon and English label, never the player name.
const glyphs = require('../data/draft-hud.json');
function unpack({ w, h, bits }, width = w, height = h) {
  const stride = Math.ceil(width / 4);
  const mask = Array.from({ length: height }, (_, y) =>
    BigInt('0x' + bits.slice(y * stride, (y + 1) * stride)).toString(2).padStart(width, '0')).join('');
  return { w, h, mask: Uint8Array.from(mask, Number) };
}
const digits = glyphs.digits.map(item => unpack(item, 10, 16));
const roles = glyphs.roles.map(item => unpack(item));
const white = (f, x, y) => {
  if (x < 0 || x >= f.width || y < 0 || y >= (f.rows || f.height)) return false;
  const i = (y * f.width + x) * 4;
  return f.data[i + 3] > 127 && Math.min(f.data[i], f.data[i + 1], f.data[i + 2]) >= 165;
};
function ranges(a, b, test) {
  const out = [];
  let start = null;
  for (let i = a; i <= b; i++) {
    if (i < b && test(i)) start ??= i;
    else if (start !== null) { out.push([start, i]); start = null; }
  }
  return out;
}
function readClock(frame) {
  const scale = frame.height / 1080, mid = frame.width / 2;
  const top = Math.round(8 * scale), bottom = Math.round(62 * scale);
  const columns = ranges(Math.round(mid - 68 * scale), Math.round(mid + 68 * scale), x => {
    for (let y = top; y < bottom; y++) if (white(frame, x, y)) return true;
    return false;
  });
  if (columns.length !== 4) return null;
  function rows([a, b]) {
    return ranges(top, bottom, y => {
      for (let x = a; x < b; x++) if (white(frame, x, y)) return true;
      return false;
    });
  }
  const dots = rows(columns[1]);
  if (dots.length !== 2 || columns[1][1] - columns[1][0] > scale * 10 ||
      Math.abs(dots[1][0] - dots[0][0] - 22 * scale) > 4 * scale) return null;
  function digit(box) {
    const [x, right] = box, bands = rows(box);
    const y = bands[0][0], w = right - x, h = bands.at(-1)[1] - y;
    if (h < 35 * scale || h > 49 * scale || w < 10 * scale || w > 35 * scale) return null;
    const mask = [];
    for (let j = 0; j < 16; j++) for (let i = 0; i < 10; i++) {
      const x0 = Math.round(i * w / 10), y0 = Math.round(j * h / 16);
      const x1 = Math.max(x0 + 1, Math.round((i + 1) * w / 10)), y1 = Math.max(y0 + 1, Math.round((j + 1) * h / 16));
      let n = 0;
      for (let dy = y0; dy < y1; dy++) for (let dx = x0; dx < x1; dx++) if (white(frame, x + dx, y + dy)) n++;
      mask.push(Number(n >= (x1 - x0) * (y1 - y0) * 0.4));
    }
    const scores = digits.map((ref, id) => ({ id, error: Math.abs(w / h - ref.w / ref.h) * 70 +
      mask.reduce((sum, n, i) => sum + (n !== ref.mask[i]), 0) })).sort((a,b) => a.error - b.error);
    return scores[0].error <= 38 && scores[1].error - scores[0].error > 5 ? scores[0].id : null;
  }
  const [m, tens, units] = [columns[0], columns[2], columns[3]].map(digit);
  return [m, tens, units].includes(null) || m > 2 || tens > 5 ? null : m * 60 + tens * 10 + units;
}

// Search only the role line and require a coherent set of distinct labels.
// A single icon, a name, or the absence of labels cannot select a match mode.
function readRoles(frame, calibration) {
  const scale = frame.height / 1080;
  if (!calibration?.slots || scale < 0.55) return null;
  const line = Math.round(107 * scale), pad = Math.ceil(2 * scale);
  const matches = [];
  for (const slot of calibration.slots) {
    const centre = Math.round((slot.x + slot.width / 2) * frame.width);
    const radius = Math.round(55 * scale);
    let ink = 0;
    for (let y = line; y < line + 14 * scale; y++) for (let x = centre - radius; x < centre + radius; x++) if (white(frame,x,y)) ink++;
    if (ink < 80 * scale * scale || ink > 700 * scale * scale) continue;
    // Compare at the captured resolution. Trying fractional pixel offsets
    // keeps thin letters aligned after a downscale to 720p or 900p.
    const scores = roles.map((ref, index) => {
      let best = 0;
      const step = scale < .98 ? .5 : 1;
      const w = Math.round(ref.w * scale), h = Math.round(ref.h * scale);
      const left = Math.round(centre - w / 2);
      for (let dy = -pad; dy <= pad; dy += step) for (let dx = -Math.ceil(15 * scale); dx <= Math.ceil(15 * scale); dx += step) {
        let hits = 0, total = 0;
        for (let j = 0; j < h; j++) {
          const row = Math.min(ref.h - 1, Math.floor((j + .5 + dy - Math.floor(dy)) / scale)) * ref.w;
          const y = line + Math.floor(dy) + j;
          for (let i = 0; i < w; i++) {
            const col = Math.min(ref.w - 1, Math.floor((i + .5 + dx - Math.floor(dx)) / scale));
            const bit = ref.mask[row + col];
            const seen = Number(white(frame, left + Math.floor(dx) + i, y));
            hits += bit & seen;
            total += bit + seen;
          }
        }
        best = Math.max(best, 2 * hits / total);
      }
      return { role: String(index + 1), score: best };
    }).sort((a,b) => b.score - a.score);
    if (scores[0].score >= 0.68 && scores[0].score - scores[1].score >= 0.09)
      matches.push({ team: slot.team, index: slot.index, role: scores[0].role });
  }
  if (matches.length < 4 || new Set(matches.map(row => row.team)).size !== 1 ||
      new Set(matches.map(row => row.role)).size !== matches.length) return null;
  return { team: matches[0].team, roles: Object.fromEntries(matches.map(row => [row.index, row.role])) };
}

module.exports = { readClock, readRoles };
