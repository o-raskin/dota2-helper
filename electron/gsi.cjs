const http = require('node:http');
const crypto = require('node:crypto');

// Some updates only include a subset of the slots. A different valid ID in
// the same field replaces that pick. Missing fields carry no new evidence.
function parseGsiDraft(payload, knownIds, slots = new Map(), heroes = [], fallbackSide) {
  const draft = payload?.draft ?? (slots.size ? {} : null);
  const myTeam = payload?.player?.team_name || payload?.player?.team || fallbackSide;
  const ownKey = ['radiant', 'team2', 2, '2'].includes(myTeam) ? 'team2' : ['dire', 'team3', 3, '3'].includes(myTeam) ? 'team3' : null;
  if (!draft || typeof draft !== 'object' || myTeam === 'spectator') return null;
  for (const [key, team] of Object.entries(draft)) {
    if (!['team2', 'team3'].includes(key) || !team || typeof team !== 'object') continue;
    for (const [field, value] of Object.entries(team)) {
      const match = /^(ban\d{1,2})_class$/.exec(field);
      if (!match && !/^(pick|ban)\d{1,2}_id$/.test(field)) continue;
      let id = Number(value);
      if (match) {
        if (knownIds.has(Number(team[match[1] + '_id'])) || typeof value !== 'string') continue;
        const internal = value.replace(/^npc_dota_hero_/, '');
        id = heroes.find(h => h.name === 'npc_dota_hero_' + internal)?.id;
      }
      if (!knownIds.has(id)) continue;
      slots.set(key + '.' + field.replace(/_class$/, '_id'), { team: key, ban: field.startsWith('ban'), id });
    }
  }
  const result = { allies: [], enemies: [], banned: [] };
  for (const { team, ban, id } of slots.values()) {
    if (!ban && !ownKey) continue;
    const bucket = ban ? 'banned' : team === ownKey ? 'allies' : 'enemies';
    if (!result[bucket].includes(id)) result[bucket].push(id);
  }
  return result.allies.length || result.enemies.length || result.banned.length ? result : null;
}

/**
 * Your own hero and team slot from the game feed. The hero section carries a
 * real hero ID once you have picked (-1 or 0 before). Slot fields are optional:
 * older clients omit them.
 */
function parseGsiPlayer(payload, knownIds) {
  const heroId = Number(payload?.hero?.id);
  const player = payload?.player || {};
  const team = ['radiant', 'dire'].includes(player.team_name) ? player.team_name : null;
  let slot = null;
  const teamSlot = Number(player.team_slot);
  const playerSlot = Number(player.player_slot);
  if (Number.isInteger(teamSlot) && teamSlot >= 0 && teamSlot <= 4) slot = teamSlot;
  else if (Number.isInteger(playerSlot)) {
    if (playerSlot >= 0 && playerSlot <= 4) slot = team === 'dire' ? null : playerSlot;
    else if (playerSlot >= 5 && playerSlot <= 9 && team !== 'radiant') slot = playerSlot - 5;
    else if (playerSlot >= 128 && playerSlot <= 132 && team !== 'radiant') slot = playerSlot - 128;
  }
  return { heroId: knownIds.has(heroId) ? heroId : null, slot };
}

function startGsiServer({ port = 49732, token, onPayload, onError }) {
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST' || req.url !== '/gsi') { res.writeHead(404); res.end(); return; }
    if (req.headers.origin) { res.writeHead(403); res.end(); return; }
    let chunks = [], size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > 256 * 1024) { res.writeHead(413); res.end(); req.destroy(); } else chunks.push(chunk);
    });
    req.on('end', () => {
      if (size > 256 * 1024) return;
      let payload;
      try { payload = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { res.writeHead(400); res.end(); return; }
      const actual = Buffer.from(String(payload?.auth?.token || ''));
      const expected = Buffer.from(token);
      if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) { res.writeHead(403); res.end(); return; }
      try { onPayload(payload); res.writeHead(200); res.end('{}'); } catch { res.writeHead(400); res.end(); }
    });
    req.on('error', () => {});
  });
  server.requestTimeout = 5000;
  server.headersTimeout = 5000;
  server.on('error', error => onError?.(error));
  server.listen(port, '127.0.0.1');
  return server;
}

module.exports = { parseGsiDraft, parseGsiPlayer, startGsiServer };
