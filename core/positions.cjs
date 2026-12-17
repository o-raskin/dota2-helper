'use strict';

/*
 * Handwritten position guide (hero ID sets) and broad OpenDota role tags.
 * Used to suggest which position group a hero belongs to and to sort
 * off-position heroes last when no personal group exists. It never adds
 * points to the stats ranking.
 */
const ROLE_NAMES = Object.freeze({
  any: 'Any position', '1': 'Carry · position 1', '2': 'Mid · position 2',
  '3': 'Offlane · position 3', '4': 'Soft support · position 4', '5': 'Hard support · position 5',
});
const SHORT_ROLE_NAMES = Object.freeze({ '1': 'Carry', '2': 'Mid', '3': 'Offlane', '4': 'Soft support', '5': 'Hard support' });
const POSITIONS = Object.freeze(['1', '2', '3', '4', '5']);
const POSITION_HEROES = {
  '1': new Set([1,4,6,8,10,12,18,32,35,41,42,44,48,54,56,59,63,67,70,72,73,80,81,89,93,94,95,109,114,138,145]),
  '2': new Set([4,10,11,13,15,17,19,21,22,23,25,34,35,36,39,43,45,46,47,49,52,59,61,65,74,76,82,92,98,106,113,120,126,137]),
  '3': new Set([2,7,14,15,16,19,23,28,29,33,36,38,40,42,43,49,51,55,57,60,61,65,69,71,77,78,80,85,92,96,97,98,99,102,104,108,110,120,129,135,137]),
  '4': new Set([3,5,7,9,14,19,20,21,26,27,30,31,37,40,45,50,51,53,58,62,64,65,66,68,71,75,79,83,84,85,86,87,88,90,91,100,101,103,105,107,110,111,112,119,121,123,128,131,136,138,155]),
  '5': new Set([3,5,20,26,27,30,31,37,40,45,50,57,58,64,66,68,75,79,83,84,85,87,90,91,102,103,110,111,112,119,121,128,131,155]),
};

function broadFit(hero, position) {
  const roles = new Set(hero?.roles || []);
  return position === '1' ? roles.has('Carry')
    : position === '2' ? roles.has('Nuker') && !roles.has('Support')
      : position === '3' ? roles.has('Durable') || roles.has('Initiator')
        : roles.has('Support');
}

function roleAssessment(hero, position) {
  if (position === 'any') return { fits: true, guide: false, text: 'Any position — select your role for a tighter recommendation.' };
  if (POSITION_HEROES[position]?.has(Number(hero?.id))) {
    return { fits: true, guide: true, text: `Fits ${ROLE_NAMES[position].toLowerCase()} in the local position guide.` };
  }
  return broadFit(hero, position)
    ? { fits: true, guide: false, text: `Possible ${ROLE_NAMES[position].toLowerCase()} by broad hero tags; confirm lane and build.` }
    : { fits: false, guide: false, text: `Unusual for ${ROLE_NAMES[position].toLowerCase()}; check that your team can cover the lane.` };
}

/** Positions the guide lists for a hero; broad tags only when the guide has none. */
function likelyPositions(hero) {
  const guided = POSITIONS.filter(position => POSITION_HEROES[position].has(Number(hero?.id)));
  return guided.length ? guided : POSITIONS.filter(position => broadFit(hero, position));
}

/**
 * Distinct positions for one team's heroes that agree best with the guide
 * (2 points), then broad tags (1 point). `fixed` maps hero IDs to positions
 * that are already known, such as your own. Returns { heroId: { position, basis } }.
 */
function assignPositions(index, ids, fixed = {}) {
  const team = [...new Set(ids)].slice(0, 5);
  const known = Object.fromEntries(Object.entries(fixed).filter(([id, position]) => team.includes(Number(id)) && POSITIONS.includes(position)));
  const free = POSITIONS.filter(position => !Object.values(known).includes(position));
  const open = team.filter(id => !known[id]).slice(0, free.length);
  const score = (id, position) => POSITION_HEROES[position].has(id) ? 2 : broadFit(index.get(id), position) ? 1 : 0;
  let best = [], bestScore = -1;
  const used = new Set(), current = [];
  (function walk(i, total) {
    if (i === open.length) { if (total > bestScore) { bestScore = total; best = current.slice(); } return; }
    for (const position of free) {
      if (used.has(position)) continue;
      used.add(position); current.push(position);
      walk(i + 1, total + score(open[i], position));
      used.delete(position); current.pop();
    }
  })(0, 0);
  const result = {};
  for (const [id, position] of Object.entries(known)) result[id] = { position, basis: 'known' };
  open.forEach((id, i) => {
    const points = score(id, best[i]);
    result[id] = { position: best[i], basis: points === 2 ? 'guide' : points === 1 ? 'tags' : 'leftover' };
  });
  return result;
}

const LANES = Object.freeze({
  '1': { lane: 'Safe lane', partner: '5', opponents: ['3', '4'] },
  '5': { lane: 'Safe lane', partner: '1', opponents: ['3', '4'] },
  '2': { lane: 'Mid lane', partner: null, opponents: ['2'] },
  '3': { lane: 'Off lane', partner: '4', opponents: ['1', '5'] },
  '4': { lane: 'Off lane', partner: '3', opponents: ['1', '5'] },
});

module.exports = { ROLE_NAMES, SHORT_ROLE_NAMES, POSITIONS, POSITION_HEROES, LANES, roleAssessment, likelyPositions, assignPositions };
