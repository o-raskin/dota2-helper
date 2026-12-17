'use strict';
/**
 * Which Codex model gives a usable pick within the pick timer? Builds six draft
 * snapshots from public OpenDota ranked matches and asks each model about them.
 *
 *   benchmark-draft.cjs            build the cases (or reuse saved ones) and print the summary
 *   benchmark-draft.cjs --run      ask every model about every case not yet answered
 *   benchmark-draft.cjs --fresh    build new cases, dropping saved results
 *
 * Results are saved after each ask, so a run stopped by a usage limit continues where it
 * stopped. The reference ranks picks by the app's measured statistics on a separate, later
 * set of matches: it shows agreement with the numbers, not who would have won the game.
 */

const fs = require('node:fs/promises');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { createMatchTable, rankBand, RECORD_BYTES } = require('../core/match-table.cjs');
const { createMatchStore } = require('../electron/match-store.cjs');
const { buildMeta } = require('../electron/draft-stats.cjs');
const { createCodexCli } = require('../electron/codex-cli.cjs');
const { buildBrief, recommend } = require('../core/engine.cjs');
const { assignPositions } = require('../core/positions.cjs');
const { parseReply, reviewReply } = require('../core/reply.cjs');
const heroes = require('../data/heroes.json');

const index = new Map(heroes.map(hero => [hero.id, hero]));
const name = id => index.get(id)?.localized_name;
const configurations = ['gpt-6-luna', 'gpt-6.2-sol', 'gpt-6.2-astra'].map(model => ({ model, effort: 'low' }));
const scenarios = [
  { label: 'Early', revealed: 0, role: '4', side: 'radiant', seconds: 20 },
  { label: 'Early', revealed: 0, role: '5', side: 'dire', seconds: 12 },
  { label: 'Middle', revealed: 2, role: '3', side: 'dire', seconds: 12 },
  { label: 'Middle', revealed: 2, role: '3', side: 'radiant', seconds: 7 },
  { label: 'Late', revealed: 4, role: '3', side: 'radiant', seconds: 20 },
  { label: 'Late', revealed: 4, role: '2', side: 'dire', seconds: 7 },
];
const { AUTO_DELAY_MS: AUTO_DEBOUNCE_MS, CLICK_RESERVE_MS: PICK_RESERVE_MS } = require('../electron/live-draft.cjs');
// The stored cases are metadata, so recognition time must be supplied or estimated.
const recognitionMs = Number(process.argv.find(arg => arg.startsWith('--recognition-ms='))?.split('=')[1] ?? 1000);
if (!Number.isInteger(recognitionMs) || recognitionMs < 0 || recognitionMs > 60000) throw new Error('Invalid --recognition-ms');
const timer = { recognitionMs, automaticDebounceMs: AUTO_DEBOUNCE_MS, clickReserveMs: PICK_RESERVE_MS };
const inTime = (ms, seconds) => recognitionMs + ms + AUTO_DEBOUNCE_MS + PICK_RESERVE_MS <= seconds * 1000;
const OPEN_DOTA = 'https://api.opendota.com/api/matches/';

function splitMatches(store, band) {
  const rows = store.table().toBuffer();
  const matches = [];
  for (let offset = 0; offset < rows.length; offset += RECORD_BYTES) {
    if (band.medals.includes(Math.floor(rows[offset + 12] / 10))) {
      matches.push({ offset, id: rows.readDoubleLE(offset), time: rows.readUInt32LE(offset + 8) });
    }
  }
  matches.sort((a, b) => a.time - b.time || a.id - b.id);
  const firstReference = matches[Math.floor(matches.length * .60)]?.time;
  const firstCase = matches[Math.floor(matches.length * .90)]?.time;
  if (!firstReference || !firstCase || firstReference === firstCase) throw new Error('The rank band needs more patch matches.');
  const tableOf = entries => {
    const table = createMatchTable(entries.length);
    table.addBuffer(Buffer.concat(entries.map(row => rows.subarray(row.offset, row.offset + RECORD_BYTES))));
    return table;
  };
  return {
    briefTable: tableOf(matches.filter(row => row.time < firstReference)),
    referenceTable: tableOf(matches.filter(row => row.time >= firstReference && row.time < firstCase)),
    firstCase, candidates: matches.filter(row => row.time >= firstCase),
  };
}

function confirmedRounds(match, expectedRankedId) {
  if (match.match_id !== expectedRankedId || match.game_mode !== 22 || match.lobby_type !== 7) return null;
  const records = match.picks_bans;
  if (!Array.isArray(records)) return null;
  const locked = new Map(match.players?.map(row => [row.hero_id, row.player_slot < 5 ? 0 : 1]));
  const picks = records.filter(row => row.is_pick && locked.has(row.hero_id) && locked.get(row.hero_id) === row.team)
    .sort((a, b) => a.order - b.order);
  if (picks.length !== 10 || new Set(picks.map(row => row.hero_id)).size !== 10 || picks.some(row => !index.has(row.hero_id))) return null;
  for (const from of [0, 4]) if (picks.slice(from, from + 4).filter(row => row.team === 0).length !== 2) return null;
  // Exclude draft collisions and unknown heroes. The API sometimes reports only some bans.
  const bans = [...new Set(records.filter(row => row.is_pick === false && index.has(row.hero_id) && !locked.has(row.hero_id)).map(row => row.hero_id))];
  return { picks, bans };
}

async function collect(splits, state, stats, reference, patch, since) {
  const cases = [];
  const candidates = splits.candidates.slice().reverse();
  let tries = 0;
  for (let cursor = 0; cases.length < scenarios.length && tries < 30; cursor++) {
    const step = Math.max(1, Math.floor(candidates.length / 30));
    const source = candidates[cursor * step];
    if (!source) break;
    tries++;
    const response = await fetch(`${OPEN_DOTA}${source.id}`, { signal: AbortSignal.timeout(12000) }).catch(() => null);
    if (!response) continue;
    if (response.status === 429) throw new Error('OpenDota rate-limited the benchmark. Try again later.');
    if (!response.ok) continue;
    const match = await response.json();
    if (match.start_time !== source.time || match.start_time < since) continue;
    const round = confirmedRounds(match, source.id);
    if (!round) continue;
    const context = scenarios[cases.length];
    const side = context.side === 'radiant' ? 0 : 1;
    const visible = round.picks.slice(0, context.revealed * 2);
    const allies = visible.filter(row => row.team === side).map(row => row.hero_id);
    const enemies = visible.filter(row => row.team !== side).map(row => row.hero_id);
    const occupied = Object.values(assignPositions(index, allies)).some(row => row.position === context.role && row.basis !== 'leftover');
    if (occupied) continue;
    const draft = { ...state, allies, enemies, banned: round.bans, matchType: 'ranked', myHero: null,
      role: context.role, side: context.side, patch, notes: '', stats };
    const available = recommend(draft, heroes, 200);
    if (available.length < 3) continue;
    const expected = recommend({ ...draft, stats: { ...stats, meta: reference } }, heroes, 200);
    const prompt = `Dota 2 draft question from my draft helper. Answer from this message only: do not run commands, read files or search the web.\n${buildBrief(draft, heroes)}`;
    cases.push({ id: cases.length + 1, ...context, match: source.id, at: new Date(source.time * 1000).toISOString(),
      allies: allies.map(name), enemies: enemies.map(name), bans: round.bans.map(name),
      eligible: available.map(row => row.heroId), visibleTop: available.slice(0, 3).map(row => name(row.heroId)),
      reference: expected.map(row => ({ id: row.heroId, name: name(row.heroId), edge: row.edge })), prompt });
  }
  if (cases.length !== scenarios.length) throw new Error(`Only ${cases.length} complete, usable draft snapshots found.`);
  return cases;
}

async function measure(cli, scenario, configuration) {
  const started = performance.now();
  const { model, effort } = configuration;
  const setup = () => cli.status().slim ? 'slim' : 'full';
  try {
    const { text, usage } = await cli.ask({ prompt: scenario.prompt, model, effort });
    const ms = Math.round(performance.now() - started);
    const { pick, backups } = parseReply(text, heroes);
    const problems = reviewReply({ pick, backups }, { allowed: scenario.eligible });
    const valid = scenario.eligible.includes(pick?.heroId);
    const distinct = new Set([pick?.heroId, ...backups.map(row => row.heroId)]).size === backups.length + 1;
    const ranked = scenario.reference.findIndex(row => row.id === pick?.heroId);
    const usable = valid && problems.length === 0 && distinct && backups.length === 2;
    return { caseId: scenario.id, model, effort, setup: setup(), ms, pick: pick?.name ?? null, backups: backups.map(row => row.name),
      valid, usable, problems, referenceRank: ranked < 0 ? null : ranked + 1,
      referenceGap: ranked < 0 ? null : Math.round((scenario.reference[0].edge - scenario.reference[ranked].edge) * 10) / 10,
      inTime: usable && inTime(ms, scenario.seconds), text, usage };
  } catch (error) {
    return { caseId: scenario.id, model, effort, setup: setup(), ms: Math.round(performance.now() - started), error: error.message, inTime: false,
      ...(error.limit ? { limit: true, resetAt: error.resetAt || null } : {}) };
  }
}

const median = values => {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : null;
};
const share = (part, whole) => whole ? `${Math.round(part / whole * 100)}%` : '–';
/** Per model: usable answers, latency, answers in time, and agreement with the reference. */
function summarize(report) {
  const rows = [];
  const groups = new Map();
  for (const result of report.results) {
    const key = `${result.model} · ${result.effort} · ${result.setup || 'full'}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(result);
  }
  for (const [key, results] of groups) {
    const answered = results.filter(row => !row.error);
    if (!answered.length) continue;
    const usable = answered.filter(row => row.usable);
    rows.push({ configuration: key, asked: answered.length, usable: share(usable.length, answered.length),
      medianSeconds: Math.round(median(answered.map(row => row.ms)) / 100) / 10, inTime: share(answered.filter(row => row.inTime).length, answered.length),
      top1: share(usable.filter(row => row.referenceRank === 1).length, answered.length),
      top3: share(usable.filter(row => row.referenceRank && row.referenceRank <= 3).length, answered.length) });
  }
  // Draft Desk's own first suggestion from the same evidence the models saw: instant, no model.
  const appRanks = report.cases.map(scenario => scenario.reference.findIndex(row => row.id === scenario.eligible[0]) + 1);
  rows.push({ configuration: 'Draft Desk shortlist #1 (no model)', asked: report.cases.length, usable: '100%', medianSeconds: 0, inTime: share(report.cases.filter(c => recognitionMs + PICK_RESERVE_MS <= c.seconds * 1000).length, report.cases.length),
    top1: share(appRanks.filter(rank => rank === 1).length, appRanks.length), top3: share(appRanks.filter(rank => rank && rank <= 3).length, appRanks.length) });
  return rows;
}

async function main() {
  const profile = path.join(process.env.APPDATA || '', 'Draft Desk');
  const output = path.resolve('artifacts', 'draft-benchmark');
  await fs.mkdir(output, { recursive: true });
  const file = path.join(output, 'results.json');
  const save = report => fs.writeFile(file, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  let report = null;
  if (!process.argv.includes('--fresh')) {
    try { report = JSON.parse(await fs.readFile(file, 'utf8')); } catch {}
  }
  if (Array.isArray(report?.cases) && report.cases.length && Array.isArray(report.results)) {
    console.log(`Reusing ${report.cases.length} saved ${report.patch} cases and ${report.results.filter(row => !row.error).length} answers from ${file}.`);
  } else {
    const settings = JSON.parse(await fs.readFile(path.join(profile, 'settings.json'), 'utf8'));
    const store = createMatchStore({ file: path.join(profile, 'match-store.bin') });
    if (!store.load()) throw new Error('Refresh the Draft Desk patch sample first.');
    const tier = settings.stats.player.rankTier;
    const band = rankBand(tier);
    if (!band) throw new Error('Draft Desk needs a cached public rank.');
    const patch = store.patch();
    const splits = splitMatches(store, band);
    const briefMeta = buildMeta(splits.briefTable, { patch, rankTier: tier });
    const referenceMeta = buildMeta(splits.referenceTable, { patch, rankTier: tier });
    const stats = { player: { rankTier: tier }, meta: briefMeta, patch,
      heroTotals: { heroes: (settings.stats.heroTotals?.heroes || []).filter(row => row.lastPlayed > 0 && row.lastPlayed < splits.firstCase)
        .map(({ heroId, games, wins, lastPlayed }) => ({ heroId, games, wins, lastPlayed })) } };
    const cases = await collect(splits, settings.state, stats, referenceMeta, patch.name, patch.since);
    report = { patch: patch.name, band: band.label, sources: { matches: OPEN_DOTA, briefMatches: briefMeta.matches,
      referenceMatches: referenceMeta.matches, briefThrough: new Date(briefMeta.newest * 1000).toISOString(),
      referenceThrough: new Date(referenceMeta.newest * 1000).toISOString() },
      timer, cases, results: [] };
    await save(report);
    console.log(`Collected ${cases.length} ${patch.name} cases, ${briefMeta.matches} brief matches, ${referenceMeta.matches} independent reference matches.`);
  }
  report.timer = timer;
  for (const row of report.results) {
    const scenario = report.cases.find(c => c.id === row.caseId);
    row.inTime = Boolean(scenario && row.usable && inTime(row.ms, scenario.seconds));
  }
  console.log('Timing assumptions (ms)', timer);
  if (process.argv.includes('--run')) {
    const cli = createCodexCli({ home: path.join(profile, 'codex'), workDir: path.join(profile, 'codex-work'), askTimeoutMs: 28000 });
    try {
      const account = await cli.refresh();
      if (!account.signedIn || account.method !== 'chatgpt') throw new Error('Sign into the Draft Desk ChatGPT account first.');
      const models = await cli.listModels();
      for (const configuration of configurations) if (!models.some(model => model.id === configuration.model && model.efforts.includes(configuration.effort))) {
        throw new Error(`${configuration.model} at ${configuration.effort} is not available on this account.`);
      }
      const wanted = cli.status().slim ? 'slim' : 'full';
      const same = (row, scenario, configuration) => row.caseId === scenario.id && row.model === configuration.model && row.effort === configuration.effort;
      run: for (const scenario of report.cases) for (let index = 0; index < configurations.length; index++) {
        const configuration = configurations[(index + scenario.id - 1) % configurations.length];
        if (report.results.some(row => same(row, scenario, configuration) && !row.error && (row.setup || 'full') === wanted)) continue;
        const result = await measure(cli, scenario, configuration);
        // A later attempt replaces an earlier failed one for the same case and model.
        report.results = [...report.results.filter(row => !(same(row, scenario, configuration) && row.error)), result];
        await save(report);
        console.log(JSON.stringify({ caseId: result.caseId, model: result.model, setup: result.setup, ms: result.ms, inTime: result.inTime,
          pick: result.pick, referenceRank: result.referenceRank, error: result.error }));
        if (result.limit) {
          console.log(`Usage limit reached${result.resetAt ? `; it resets at ${new Date(result.resetAt).toLocaleString()}` : ''}. Run with --run again to continue.`);
          break run;
        }
      }
    } finally { cli.close(); }
  }
  report.summary = summarize(report);
  await save(report);
  console.table(report.summary);
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
