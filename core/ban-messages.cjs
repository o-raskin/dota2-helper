'use strict';

// Only complete system announcements count. Do not look for substrings: players
// can type hero names, suggestions and full fake announcements after their nick.
function parseBanMessages(text, heroes, { ocr = false } = {}) {
  if (typeof text !== 'string' || text.length > 32768) return [];
  const normalize = s => s.normalize('NFKC').trim().toLowerCase().replace(/[’‘]/g, "'")
    .replace(/[‐‑–—]/g, '-').replace(/\s+/g, ' ');
  const names = new Map(heroes.map(hero => [normalize(hero.localized_name), hero.id]));
  // Russian Windows OCR can read the Latin name "Axe" as Cyrillic "Ахе".
  const lookalikes = { а:'a', в:'b', е:'e', к:'k', м:'m', н:'h', о:'o', р:'p', с:'c', т:'t', у:'y', х:'x' };
  const result = new Set();
  for (const line of text.split(/[\r\n]+/)) {
    if (line.length > 300) continue;
    const value = normalize(line).replace(/\s*[.!]$/, '').trim();
    const name = /^(.+?) (?:has been|was|is) banned$/.exec(value)?.[1]
      // On a clipped top line Windows OCR drops the ascenders of h, b
      // and d. Allow only these substitutions in the announcement suffix.
      || (ocr && /^(.+?) [hn]as [bd]een banne[dao]$/.exec(value)?.[1])
      || /^запрещ[её]н герой\s*:\s*(.+)$/.exec(value)?.[1]
      || (ocr && /^запрещ[её]н герой[.\-]?\s+(.+)$/.exec(value)?.[1])
      || /^герой (.+?) запрещ[её]н$/.exec(value)?.[1];
    const latin = name?.replace(/[авекмнорстух]/g, letter => lookalikes[letter]);
    if (latin && names.has(latin)) result.add(names.get(latin));
  }
  return [...result];
}

// A second independent frame must agree. Keep confirmed IDs as messages
// scroll off the screen. Never carry chat text or recognition state to disk.
function createBanTracker() {
  let last = new Set(), at = -Infinity;
  const confirmed = new Set();
  return {
    read(ids, time) {
      if (!Number.isFinite(time) || time <= at) return null;
      const size = confirmed.size;
      if (time - at < 5000) for (const id of ids) if (last.has(id)) confirmed.add(id);
      last = new Set(ids);
      at = time;
      return confirmed.size > size ? [...confirmed] : null;
    }
  };
}

module.exports = { parseBanMessages, createBanTracker };
