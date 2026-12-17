'use strict';

const LANES = ['allies', 'enemies', 'banned'];
const SOURCES = ['gsi', 'vision', 'chat'];
const LIMITS = { allies: 5, enemies: 5, banned: 200 };

function ids(values) {
  return [...new Set((Array.isArray(values) ? values : []).filter(id => Number.isInteger(id) && id > 0 && id <= 10000))];
}
function emptyLanes() { return Object.fromEntries(LANES.map(lane => [lane, []])); }
function emptyOwnership() { return Object.fromEntries(LANES.map(lane => [lane, new Set()])); }
function clean(state) {
  const result = { ...(state && typeof state === 'object' ? state : {}) };
  const used = new Set();
  for (const lane of LANES) {
    result[lane] = ids(state?.[lane]).filter(id => !used.has(id)).slice(0, LIMITS[lane]);
    for (const id of result[lane]) used.add(id);
  }
  return result;
}

/** In-memory source ownership for draft entries. No I/O or persisted identity.
 * Manual entries outrank GSI, which outranks visual recognition, across all
 * three buckets. Saved state excludes every automatically supplied entry.
 */
function createDraftProvenance() {
  // Keep both observations even when only one is visible on the merged board.
  // A partial GSI update must not destroy a still-confirmed screen pick.
  const observed = Object.fromEntries(SOURCES.map(source => [source, emptyLanes()]));
  const owned = Object.fromEntries(SOURCES.map(source => [source, emptyOwnership()]));
  // Suppression records the feed whose automatic entry the user removed.
  // The other feed must not reintroduce it while that session is still live.
  const suppressed = new Map();

  function checkSource(source, optional = false) {
    if (optional && source === undefined) return;
    if (!SOURCES.includes(source)) throw new TypeError('Unknown draft source.');
  }
  function forget(id) {
    for (const source of SOURCES) for (const lane of LANES) {
      owned[source][lane].delete(id);
      observed[source][lane] = observed[source][lane].filter(value => value !== id);
    }
  }
  function prune(state) {
    for (const source of SOURCES) for (const lane of LANES) {
      const present = new Set(state[lane]);
      for (const id of owned[source][lane]) if (!present.has(id)) owned[source][lane].delete(id);
    }
  }
  function resetSuppression(source) {
    checkSource(source, true);
    if (source === undefined) { suppressed.clear(); return; }
    for (const [id, origins] of suppressed) {
      origins.delete(source);
      if (!origins.size) suppressed.delete(id);
    }
  }
  function manualUpdate(previous, next) {
    const before = clean(previous), after = clean(next);
    prune(before);
    const added = new Set();
    const remaining = new Set(LANES.flatMap(lane => after[lane]));
    for (const lane of LANES) for (const id of after[lane]) if (!before[lane].includes(id)) added.add(id);
    // Moving an automatically detected hero to another bucket is an explicit
    // manual correction; remove its automatic ownership before removal checks.
    for (const id of added) { forget(id); suppressed.delete(id); }
    for (const lane of LANES) for (const id of before[lane]) {
      if (after[lane].includes(id) || added.has(id)) continue;
      const origins = SOURCES.some(source => owned[source][lane].has(id))
        ? SOURCES.filter(source => LANES.some(key => observed[source][key].includes(id))) : [];
      if (!remaining.has(id) && origins.length) {
        if (!suppressed.has(id)) suppressed.set(id, new Set());
        for (const source of origins) suppressed.get(id).add(source);
      }
      forget(id);
    }
    prune(after);
    return after;
  }

  function apply(state, observation = {}, source) {
    checkSource(source);
    if (source === 'chat') observation = { banned: observation.banned };
    const manual = persisted(state);
    for (const lane of LANES) {
      if (!Array.isArray(observation?.[lane])) continue;
      const values = ids(observation[lane]);
      // GSI often exposes only one populated bucket. An omitted or empty
      // bucket is no evidence that earlier picks disappeared. Vision can
      // explicitly retract its own previous entries with an empty bucket.
      if (source === 'vision' || values.length) observed[source][lane] = values.slice(0, LIMITS[lane]);
    }
    return merge(manual, state?.myHero);
  }
  function merge(manual, myHero) {
    const result = { ...manual, ...emptyLanes() };
    const used = new Set();
    for (const lane of LANES) for (const id of manual[lane]) {
      if (used.has(id) || result[lane].length >= LIMITS[lane]) continue;
      result[lane].push(id); used.add(id);
    }
    for (const origin of SOURCES) for (const lane of LANES) owned[origin][lane].clear();
    for (const origin of SOURCES) for (const lane of LANES) for (const id of observed[origin][lane]) {
      if (used.has(id) || suppressed.has(id) || result[lane].length >= LIMITS[lane]) continue;
      result[lane].push(id);
      used.add(id);
      owned[origin][lane].add(id);
    }
    if (myHero && result.allies.includes(myHero)) result.myHero = myHero;
    return result;
  }

  function clear(state, source) {
    checkSource(source, true);
    const manual = persisted(state);
    const sources = source === undefined ? SOURCES : [source];
    for (const origin of sources) observed[origin] = emptyLanes();
    resetSuppression(source);
    return merge(manual, state?.myHero);
  }

  function persisted(state) {
    const current = clean(state);
    const result = { ...current };
    for (const lane of LANES) result[lane] = current[lane].filter(id => !SOURCES.some(source => owned[source][lane].has(id)));
    if (result.myHero && !result.allies.includes(result.myHero)) result.myHero = null;
    return result;
  }

  return { manualUpdate, apply, clear, persisted, resetSuppression };
}

module.exports = { createDraftProvenance };
