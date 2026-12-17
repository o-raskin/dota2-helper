'use strict';

// Dota's standard picking strip uses these ten player colours. The bar is
// above a locked portrait, below an empty/preselected card. Match geometry and
// the complete ordered palette before treating this as a Dota draft screen.
const PALETTE = [[45,125,255],[103,255,195],[183,0,186],[245,245,0],[250,111,0],
  [255,134,196],[158,176,69],[102,220,248],[0,134,33],[168,104,0]];
// With Windows HDR on, the native video stream clips and shifts the player
// colours. The two cyan slots then have identical RGB values, so compare
// colours within their own half and require the complete ordered strip.
// How far the colours move depends on the HDR setup: in one draft magenta sat
// 40-47 and dark green ~58 away from these values, hence the wide radius.
const BRIGHT_CAPTURE_PALETTE = [[31,227,253],[0,255,252],[254,2,252],[253,255,2],[254,184,0],
  [255,245,255],[254,255,135],[0,255,252],[9,249,73],[253,202,2]];
const BRIGHT_RADIUS = 80;
const normalized = PALETTE.map(rgb => rgb.map(v => v / Math.max(...rgb)));
function colourAt(frame, x, y, brightCapture = false) {
  const offset = (y * frame.width + x) * 4;
  if (frame.data[offset + 3] < 128) return -1;
  const r = frame.data[offset + (frame.pixelFormat === 'rgba' ? 0 : 2)], g = frame.data[offset + 1], b = frame.data[offset + (frame.pixelFormat === 'rgba' ? 2 : 0)];
  if (brightCapture) {
    const start = x < frame.width / 2 ? 0 : 5;
    let best = -1, distance = BRIGHT_RADIUS ** 2;
    for (let id = start; id < start + 5; id++) {
      const [pr, pg, pb] = BRIGHT_CAPTURE_PALETTE[id];
      const next = (r-pr)**2 + (g-pg)**2 + (b-pb)**2;
      if (next < distance) { distance = next; best = id; }
    }
    // Radiant players 1 and 2 can come out nearer each other's cyan than their
    // own: one class, told apart by position (detectOrderedBars).
    return best === 1 ? 0 : best;
  }
  const maximum = Math.max(r, g, b), minimum = Math.min(r, g, b);
  if (maximum < 65 || maximum - minimum < 48) return -1;
  const vector = [r / maximum, g / maximum, b / maximum];
  let best = -1, distance = Infinity, second = Infinity;
  for (let id = 0; id < normalized.length; id++) {
    const d = normalized[id].reduce((sum, v, i) => sum + (v - vector[i]) ** 2, 0);
    if (d < distance) { second = distance; distance = d; best = id; } else second = Math.min(second, d);
  }
  return distance < 0.023 && second - distance > 0.002 ? best : -1;
}
function valid(frame) { return frame && frame.width >= 320 && frame.height >= 240 && Number.isInteger(frame.rows ?? frame.height) && (frame.rows ?? frame.height) >= Math.ceil(frame.height * 0.15) && frame.data?.length >= frame.width * (frame.rows ?? frame.height) * 4; }
function median(values) { const sorted = [...values].sort((a,b)=>a-b); return sorted[Math.floor(sorted.length/2)]; }

function findBars(frame, brightCapture = false) {
  const candidates = Array.from({ length: 10 }, () => []);
  const minWidth = Math.max(16, frame.height * 0.032), maxWidth = frame.height * 0.2;
  const maxY = Math.min(frame.height, Math.ceil(frame.height * 0.15));
  for (let y = 0; y < maxY; y++) {
    let label = -1, left = 0;
    for (let x = 0; x <= frame.width + 1; x += 2) {
      const next = x < frame.width ? colourAt(frame, x, y, brightCapture) : -1;
      if (next === label) continue;
      const width = x - left;
      if (label >= 0 && width >= minWidth && width <= maxWidth) {
        const existing = candidates[label].findLast(band => band.bottom === y - 1 && Math.abs(band.x - left) < 6 && Math.abs(band.width - width) < 10);
        if (existing) { existing.bottom = y; existing.width = Math.max(existing.width, width); }
        else candidates[label].push({ x: left, y, bottom: y, width });
      }
      label = next; left = x;
    }
  }
  return candidates.map(bands => bands.filter(bar => bar.bottom < maxY - 1 && bar.width / (bar.bottom - bar.y + 1) > 7 && bar.bottom - bar.y < frame.height * 0.018)
    .sort((a,b) => b.width - a.width || a.y - b.y).slice(0,12));
}

function detectDraftLayout(frame) {
  const fail = reason => ({ detected: false, reason, calibration: null, lockedSlots: [] });
  if (!valid(frame)) return fail('No readable Dota window pixels.');
  const standard = detectOrderedBars(frame, false, fail);
  return standard.detected ? standard : detectOrderedBars(frame, true, fail);
}

function detectOrderedBars(frame, brightCapture, fail) {
  const candidates = findBars(frame, brightCapture);
  // Clipped video: Radiant players 1 and 2 share the cyan class (see colourAt).
  if (brightCapture) candidates[1] = candidates[0];
  if (candidates.some(bars => !bars.length)) return fail('The full ten-player draft strip is not visible.');
  let choice = null;
  // Candidate rows may contain a mix of locked bars at the top and preview
  // bars at the bottom. Their vertical separation is one portrait height.
  for (const reference of new Set(candidates.flat())) {
    const nominalHeight = reference.width * 0.67;
    for (const top of [reference.y, reference.bottom - nominalHeight]) {
      if (top < -6 || top > frame.height * (brightCapture ? 0.02 : 0.07)) continue;
      const pools = candidates.map(options => {
        const near = options.map(bar => {
          const topDistance = Math.abs(bar.y - top);
          const bottomDistance = Math.abs(bar.bottom - (top + nominalHeight));
          return { ...bar, locked: topDistance < bottomDistance, distance: Math.min(topDistance, bottomDistance) };
        }).filter(bar => bar.distance < Math.max(5, frame.height * 0.009));
        let pool = near.filter(bar => Math.abs(bar.width / reference.width - 1) < (brightCapture ? 0.52 : 0.22));
        // Dota draws some badges (an orange "i") over a card's colour bar. Only when a
        // colour has no full bar, accept a shortened one and restore it below.
        if (!pool.length && !brightCapture) pool = near.filter(bar => bar.width >= reference.width * 0.5 && bar.width < reference.width).map(bar => ({ ...bar, covered: true }));
        return pool.sort((a,b)=>a.distance-b.distance || b.width-a.width);
      });
      if (pools.some(pool=>!pool.length)) continue;
      // Clipped video: try any two of the shared cyan bars, left one first. The
      // spacing checks below keep only a pair that fits the strip.
      const shared = pools[0].slice(0, 6), rest = pools.slice(2).map(pool => pool[0]);
      const assignments = brightCapture ? shared.flatMap(a => shared.filter(b => b.x > a.x).map(b => [a, b, ...rest]))
        : [pools.map(pool => pool[0])];
      for (const found of assignments) {
        const bars = uncover(found);
        if (!bars) continue;
        const centres = bars.map(bar=>bar.x + bar.width/2);
        if (centres.some((x,i)=>i && x <= centres[i-1])) continue;
        const steps = centres.slice(1).map((x,i)=>x-centres[i]);
        const inner = steps.filter((_value,i)=>i!==4), step = median(inner);
        const width = brightCapture ? step / 1.15 : median(bars.map(bar=>bar.width));
        if (brightCapture && (width < frame.height * 0.065 || bars.some(bar => bar.width < width * 0.42 || bar.width > width * 1.18)
          || bars.filter(bar => bar.width > width * 0.75).length < 4)) continue;
        if (step < width * 0.9 || step > width * 1.5 || inner.some(value=>Math.abs(value / step-1) > 0.12)
          || steps[4] < step * 1.25 || steps[4] > step * 6) continue;
        const cost = bars.reduce((sum,bar)=>sum+bar.distance+(bar.covered ? 2 : 0),0) + Math.max(0,top)*0.02
          + (brightCapture ? Math.abs(reference.width - width) * 0.2 : 0);
        if (!choice || cost < choice.cost) choice = { bars, top: Math.max(0,top), width, nominalHeight: width * 0.67, cost };
      }
    }
  }
  if (!choice) return fail('Player colours do not form a coherent draft layout.');
  const { bars, top, width, nominalHeight } = choice;
  const slots = bars.map((bar, id) => {
    // A trapezoid's top is shifted toward screen centre; recover the artwork
    // centre consistently whether the colour bar is above or below it.
    const direction = id < 5 ? 1 : -1;
    const centre = bar.x + bar.width/2 + direction * (bar.locked ? 3 : -3) * width / 96;
    const artworkWidth = width * 0.94;
    // The video conversion washes out the boundary rows of the top bar.
    // Compensate for its inset edges when locating the adjacent artwork.
    const y = top + Math.max(4, nominalHeight * 0.085) - (brightCapture ? width * 0.019 : 0);
    return { team: id < 5 ? 'radiant' : 'dire', index: id % 5,
      x: Math.max(0,(centre-artworkWidth/2+(brightCapture ? width * 0.019 : 0))/frame.width), y: y/frame.height,
      width: artworkWidth/frame.width, height: (nominalHeight-Math.max(4,nominalHeight*0.085))/frame.height, confirmedOnly: false };
  });
  return { detected: true, reason: 'Ten ordered player-colour bars locate the Dota draft strip.',
    brightCapture,
    calibration: { version: 1, aspectRatio: frame.width/frame.height, lockMode: 'visual-cues', layoutName: 'Automatic Dota player strip', slots },
    lockedSlots: bars.flatMap((bar,id)=>bar.locked ? [{ team: id<5 ? 'radiant' : 'dire', index: id%5 }] : []),
    bars: bars.map((bar,id)=>({team:id<5?'radiant':'dire',index:id%5,...bar})) };
}

/**
 * A badge hides one end of a shortened bar; the other end is exact. Restore the
 * full width from whichever end fits the even spacing of the team's full bars.
 * Without two full bars in that team there is nothing to fit: no layout.
 */
function uncover(bars) {
  if (!bars.some(bar => bar.covered)) return bars;
  const width = median(bars.filter(bar => !bar.covered).map(bar => bar.width));
  const result = bars.map(bar => ({ ...bar }));
  for (const start of [0, 5]) {
    const full = result.slice(start, start + 5).flatMap((bar, k) => bar.covered ? [] : [{ k, centre: bar.x + bar.width / 2 }]);
    if (result.slice(start, start + 5).some(bar => bar.covered) && full.length < 2) return null;
    if (full.length === 5) continue;
    const mk = full.reduce((sum, item) => sum + item.k, 0) / full.length, mc = full.reduce((sum, item) => sum + item.centre, 0) / full.length;
    const slope = full.reduce((sum, item) => sum + (item.k - mk) * (item.centre - mc), 0) / full.reduce((sum, item) => sum + (item.k - mk) ** 2, 0);
    for (let k = 0; k < 5; k++) {
      const bar = result[start + k];
      if (!bar.covered) continue;
      const expected = mc + slope * (k - mk);
      const leftExact = bar.x + width / 2, rightExact = bar.x + bar.width - width / 2;
      const centre = Math.abs(leftExact - expected) <= Math.abs(rightExact - expected) ? leftExact : rightExact;
      Object.assign(bar, { x: Math.round(centre - width / 2), width });
    }
  }
  return result;
}

function detectLockedSlots(frame, calibration, brightCapture = false) {
  if (!valid(frame) || !Array.isArray(calibration?.slots)) return [];
  const result = [];
  for (const slot of calibration.slots) {
    const id = (slot.team === 'dire' ? 5 : 0) + slot.index;
    const left = Math.max(0,Math.ceil((slot.x+slot.width*0.15)*frame.width));
    const right = Math.min(frame.width,Math.floor((slot.x+slot.width*0.85)*frame.width));
    const top = Math.max(0,Math.floor((slot.y-slot.height*0.25)*frame.height));
    const bottom = Math.min(frame.height,Math.ceil((slot.y+slot.height*0.025)*frame.height));
    for (let y = top; y < bottom; y++) {
      let good = 0, total = 0;
      for (let x = left; x < right; x += 2) { total++; if (colourAt(frame,x,y,brightCapture) === (brightCapture && id === 1 ? 0 : id)) good++; }
      if (total > 8 && good/total > 0.82) { result.push({team:slot.team,index:slot.index}); break; }
    }
  }
  return result;
}

/** Verify a manually drawn draft layout without imposing automatic row spacing.
 * Geometry alone is insufficient: every physical slot must have its own thin
 * player-colour strip immediately above (locked) or below (preview) the artwork.
 * This verifies visibility only; portrait identity still comes from vision.cjs.
 */
function detectCalibratedDraft(frame, calibration) {
  const normal = verifyCalibration(frame, calibration, false);
  if (normal.detected) return normal;
  const bright = verifyCalibration(frame, calibration, true);
  return bright.detected ? { ...bright, brightCapture: true } : normal;
}
function verifyCalibration(frame, calibration, brightCapture) {
  const fail = reason => ({ detected: false, lockedSlots: [], reason });
  if (!valid(frame) || !Number.isInteger(frame.width) || !Number.isInteger(frame.height)) return fail('No readable Dota window pixels.');
  if (!calibration || calibration.version !== 1 || !Number.isFinite(calibration.aspectRatio)
    || calibration.aspectRatio <= 0 || Math.abs((frame.width / frame.height) / calibration.aspectRatio - 1) > 0.04) {
    return fail('The saved calibration does not match this window aspect ratio.');
  }
  if (!Array.isArray(calibration.slots) || calibration.slots.length !== 10) return fail('A complete calibration needs all ten player portraits.');
  const keys = new Set(), slots = [];
  for (const slot of calibration.slots) {
    if (!slot || !['radiant', 'dire'].includes(slot.team) || !Number.isInteger(slot.index) || slot.index < 0 || slot.index > 4) {
      return fail('Each calibrated slot needs a valid team and player index.');
    }
    const key = `${slot.team}:${slot.index}`;
    if (keys.has(key)) return fail('The calibration repeats a physical player slot.');
    keys.add(key);
    if (![slot.x, slot.y, slot.width, slot.height].every(value => typeof value === 'number' && Number.isFinite(value))
      || slot.x < 0 || slot.y < 0 || slot.width <= 0 || slot.height <= 0
      || slot.x + slot.width > 1.000001 || slot.y + slot.height > 0.150001) {
      return fail('Calibrated artwork must stay inside the top fifteen percent of the Dota window.');
    }
    const box = { ...slot, x: slot.x * frame.width, y: slot.y * frame.height,
      width: slot.width * frame.width, height: slot.height * frame.height };
    if (box.width < Math.max(12, frame.height * 0.018) || box.width > frame.height * 0.22
      || box.height < Math.max(10, frame.height * 0.015) || box.height > frame.height * 0.12) {
      return fail('A calibrated region is not a plausible top-strip portrait size.');
    }
    slots.push(box);
  }
  for (let i = 0; i < slots.length; i++) for (let j = i + 1; j < slots.length; j++) {
    const a = slots[i], b = slots[j];
    const overlap = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x))
      * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
    if (overlap > Math.min(a.width * a.height, b.width * b.height) * 0.15) return fail('Calibrated artwork regions overlap.');
  }
  const bars = findBars(frame, brightCapture);
  if (brightCapture) bars[1] = bars[0];
  const lockedSlots = [];
  for (const slot of slots) {
    const paletteId = (slot.team === 'dire' ? 5 : 0) + slot.index;
    const candidates = bars[paletteId].filter(bar => {
      const thickness = bar.bottom - bar.y + 1;
      const centreDistance = Math.abs((bar.x + bar.width / 2) - (slot.x + slot.width / 2));
      return bar.width >= slot.width * 0.65 && bar.width <= slot.width * 1.55
        // The top-area scan must see a band's complete lower edge. A large
        // colour block truncated by that scan is not a verified thin strip.
        && bar.bottom < Math.ceil(frame.height * 0.15) - 1
        && thickness <= Math.max(4, slot.height * 0.2)
        && centreDistance <= Math.max(5, slot.width * 0.22);
    });
    const top = candidates.filter(bar => {
      const gap = slot.y - (bar.bottom + 1);
      return gap >= -slot.height * 0.1 && gap <= Math.max(5, slot.height * 0.3);
    });
    const bottom = candidates.filter(bar => {
      const gap = bar.y - (slot.y + slot.height);
      return gap >= -slot.height * 0.2 && gap <= Math.max(5, slot.height * 0.22);
    });
    if (!top.length && !bottom.length) return fail(`The expected colour strip is missing beside ${slot.team} player ${slot.index + 1}.`);
    if (top.length && bottom.length) return fail(`The locked/preview state is ambiguous for ${slot.team} player ${slot.index + 1}.`);
    if (top.length) lockedSlots.push({ team: slot.team, index: slot.index });
  }
  return { detected: true, lockedSlots, reason: 'All ten expected player-colour strips align with the calibrated artwork regions.' };
}
module.exports = { PALETTE, detectDraftLayout, detectLockedSlots, detectCalibratedDraft };
