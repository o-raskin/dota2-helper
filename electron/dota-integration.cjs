'use strict';

// Read-only discovery of Steam's local hero-grid configuration. No process,
// memory, network, Steam credentials, or game configuration is changed here.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_LAYOUTS = 64;
const MAX_GROUPS = 128;
const MAX_HERO_IDS = 4096;
const MAX_ACCOUNTS = 64;
const MAX_CANDIDATES = 128;

function unique(values) { return [...new Set(values)]; }
function stableId(sourcePath, index, name) {
  return crypto.createHash('sha256').update(`${sourcePath || ''}\0${index}\0${name}`).digest('hex').slice(0, 20);
}
function heroIds(values) {
  if (!Array.isArray(values)) return [];
  if (values.length > MAX_HERO_IDS) throw new Error('Hero layout contains too many hero IDs.');
  return unique(values.map(Number).filter(id => Number.isInteger(id) && id > 0 && id <= 10000));
}
function label(value, fallback) {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 200) : fallback;
}

/** Parse the real Dota hero_grid_config.json, or an exported single layout.
 * Returns an array because Dota stores several named grids in the same file.
 * IDs are Valve hero IDs, never positions in the grid.
 */
function parseHeroLayout(text, options = {}) {
  if (typeof text !== 'string') throw new TypeError('Hero layout must be JSON text.');
  if (Buffer.byteLength(text, 'utf8') > MAX_FILE_BYTES) throw new Error('Hero layout exceeds the 2 MB size limit.');
  let data;
  try { data = JSON.parse(text.replace(/^\uFEFF/, '')); }
  catch { throw new Error('Invalid hero layout JSON. Choose Dota\'s hero_grid_config.json file.'); }
  if (!data || typeof data !== 'object') throw new Error('Hero layout JSON must contain an object or array.');
  let configs;
  if (Array.isArray(data)) configs = data;
  else if (Array.isArray(data.configs)) configs = data.configs;
  else if (Array.isArray(data.layouts)) configs = data.layouts;
  else if (Array.isArray(data.categories) || Array.isArray(data.groups) || Array.isArray(data.heroIds) || Array.isArray(data.hero_ids)) configs = [data];
  else throw new Error('No hero layouts found. Expected configs with categories and hero_ids.');
  if (configs.length > MAX_LAYOUTS) throw new Error('Hero layout file contains too many layouts.');
  return configs.map((config, index) => {
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Each hero layout must be an object.');
    const name = label(config.config_name ?? config.name, `Hero layout ${index + 1}`);
    const rawGroups = config.categories ?? config.groups ?? [];
    if (!Array.isArray(rawGroups) || rawGroups.length > MAX_GROUPS) throw new Error('Invalid or oversized hero layout categories.');
    const groups = rawGroups.map((group, groupIndex) => {
      if (!group || typeof group !== 'object') throw new Error('Each hero category must be an object.');
      return {
        name: label(group.category_name ?? group.name, `Group ${groupIndex + 1}`),
        heroIds: heroIds(group.hero_ids ?? group.heroIds ?? []),
      };
    });
    const ids = unique([...heroIds(config.hero_ids ?? config.heroIds ?? []), ...groups.flatMap(group => group.heroIds)]);
    const result = { id: stableId(options.sourcePath, index, name), name, heroIds: ids, groups };
    if (options.sourcePath) result.sourcePath = options.sourcePath;
    return result;
  });
}

// A small bounded Valve KeyValues reader. This is sufficient for Steam's
// libraryfolders.vdf, appmanifest_570.acf, and Dota's saved convars.
function parseKeyValues(text) {
  if (typeof text !== 'string' || text.length > MAX_FILE_BYTES) throw new Error('Invalid or oversized Valve configuration.');
  const tokens = [];
  const matcher = /\/\/[^\r\n]*|"((?:\\.|[^"\\])*)"|([{}])|([^\s{}"]+)/g;
  let match;
  while ((match = matcher.exec(text))) {
    if (match[0].startsWith('//')) continue;
    if (match[1] !== undefined) tokens.push(match[1].replace(/\\([\\"])/g, '$1'));
    else tokens.push(match[2] || match[3]);
    if (tokens.length > 200000) throw new Error('Valve configuration is too complex.');
  }
  let offset = 0;
  function block(depth) {
    if (depth > 32) throw new Error('Valve configuration is too deeply nested.');
    const output = Object.create(null);
    while (offset < tokens.length) {
      const key = tokens[offset++];
      if (key === '}') return output;
      if (key === '{' || offset >= tokens.length) throw new Error('Invalid Valve configuration.');
      const value = tokens[offset++];
      output[key] = value === '{' ? block(depth + 1) : value;
    }
    return output;
  }
  return block(0);
}

async function readBounded(filePath, maxBytes = MAX_FILE_BYTES) {
  const stat = await fs.stat(filePath);
  if (!stat.isFile() || stat.size > maxBytes) throw new Error(`Configuration is not a file or exceeds ${Math.round(maxBytes / 1024)} KB.`);
  const handle = await fs.open(filePath, 'r');
  try {
    // Reading at most limit + 1 protects against a file growing after stat().
    const buffer = Buffer.alloc(maxBytes + 1);
    let bytesRead = 0;
    while (bytesRead < buffer.length) {
      const chunk = await handle.read(buffer, bytesRead, buffer.length - bytesRead, bytesRead);
      if (chunk.bytesRead === 0) break;
      bytesRead += chunk.bytesRead;
    }
    if (bytesRead > maxBytes) throw new Error('Configuration exceeds the file size limit.');
    return { text: buffer.toString('utf8', 0, bytesRead), stat };
  } finally { await handle.close(); }
}
async function directoryExists(directory) {
  try { return (await fs.stat(directory)).isDirectory(); } catch { return false; }
}
async function readKeyValues(filePath) {
  try { return parseKeyValues((await readBounded(filePath)).text); } catch { return null; }
}

async function steamRoots(options = {}) {
  const roots = [...(options.steamPaths || []), options.steamPath].filter(Boolean);
  if (options.discoverSystem !== false) {
    if (process.platform === 'win32') {
      try {
        const { stdout } = await execFileAsync('reg.exe', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'], { windowsHide: true, timeout: 3000, maxBuffer: 65536 });
        const match = stdout.match(/SteamPath\s+REG_\w+\s+(.+)/i);
        if (match) roots.push(match[1].trim());
      } catch { /* Steam can also be found through its usual directory. */ }
      if (process.env['ProgramFiles(x86)']) roots.push(path.join(process.env['ProgramFiles(x86)'], 'Steam'));
      if (process.env.ProgramFiles) roots.push(path.join(process.env.ProgramFiles, 'Steam'));
    } else if (process.platform === 'darwin') roots.push(path.join(os.homedir(), 'Library', 'Application Support', 'Steam'));
    else roots.push(path.join(os.homedir(), '.steam', 'steam'), path.join(os.homedir(), '.local', 'share', 'Steam'));
  }
  return unique(roots.filter(value => typeof value === 'string').map(value => path.resolve(value)));
}

/** Locate Dota via local Steam manifests. No launch or account access occurs.
 * For tests or a portable Steam install pass {steamPath, discoverSystem:false}.
 * A user-provided {installPath} can point directly to "dota 2 beta".
 */
async function locateDotaInstall(options = {}) {
  const roots = await steamRoots(options);
  if (options.installPath) {
    const installPath = path.resolve(options.installPath);
    const gamePath = path.join(installPath, 'game', 'dota');
    if (await directoryExists(gamePath)) {
      const steamPath = roots[0] || null;
      return { steamPath, libraryPath: null, installPath, gamePath, manifestPath: null, userdataPath: options.userdataPath || (steamPath ? path.join(steamPath, 'userdata') : null) };
    }
  }
  for (const steamPath of roots) {
    const libraries = [steamPath];
    const config = await readKeyValues(path.join(steamPath, 'steamapps', 'libraryfolders.vdf'));
    for (const library of Object.values(config?.libraryfolders || config?.LibraryFolders || {})) {
      if (typeof library === 'object' && typeof library.path === 'string') libraries.push(library.path);
      else if (typeof library === 'string' && /[/\\]/.test(library)) libraries.push(library);
    }
    for (const libraryPath of unique(libraries.map(value => path.resolve(value))).slice(0, 64)) {
      const manifestPath = path.join(libraryPath, 'steamapps', 'appmanifest_570.acf');
      const manifest = await readKeyValues(manifestPath);
      const installDirectory = manifest?.AppState?.installdir;
      if (typeof installDirectory !== 'string' || !installDirectory || /[/\\]/.test(installDirectory) || installDirectory === '..') continue;
      const installPath = path.join(libraryPath, 'steamapps', 'common', installDirectory);
      const gamePath = path.join(installPath, 'game', 'dota');
      if (await directoryExists(gamePath)) return { steamPath, libraryPath, installPath, gamePath, manifestPath, userdataPath: options.userdataPath || path.join(steamPath, 'userdata') };
    }
  }
  return null;
}

async function selectedGridName(accountPath) {
  const convars = [
    path.join(accountPath, '570', 'remote', 'user_convars.vcfg'),
    path.join(accountPath, '570', 'local', 'cfg', 'user_convars_0_slot0.vcfg'),
    path.join(accountPath, '570', 'remote', 'cfg', 'config.cfg'),
  ];
  for (const configPath of convars) {
    try {
      const { text } = await readBounded(configPath);
      const match = text.match(/"?hero_grid_selected_config"?\s+"([^"\r\n]*)"/);
      if (match) return match[1].replace(/^\d+:/, '');
    } catch { /* An account need not have every config variant. */ }
  }
  return null;
}

/** Discover only known local Dota layout files, with explicit scan/file bounds.
 * {files:[...]} additionally imports files chosen through the app's file dialog.
 * All successful grids are returned; selectedLayoutId follows Dota's convar.
 */
async function discoverHeroLayouts(options = {}) {
  const installation = await locateDotaInstall(options);
  const roots = await steamRoots(options);
  const userdataPaths = unique([options.userdataPath, installation?.userdataPath, ...roots.map(root => path.join(root, 'userdata'))].filter(Boolean));
  const candidates = [];
  const errors = [];
  const seen = new Set();
  async function addCandidate(filePath, accountId = null, selectedName = null) {
    const absolutePath = path.resolve(filePath);
    if (seen.has(absolutePath) || candidates.length >= MAX_CANDIDATES) return;
    seen.add(absolutePath);
    try {
      const stat = await fs.stat(absolutePath);
      if (!stat.isFile()) return;
      candidates.push({ path: absolutePath, accountId, selectedName, size: stat.size, modifiedAt: stat.mtime.toISOString() });
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') errors.push({ path: absolutePath, message: 'Cannot read this hero layout file.' });
    }
  }
  for (const userdataPath of userdataPaths.slice(0, 8)) {
    let accounts;
    try { accounts = await fs.readdir(userdataPath, { withFileTypes: true }); } catch { continue; }
    for (const account of accounts.filter(item => item.isDirectory() && /^\d+$/.test(item.name)).slice(0, MAX_ACCOUNTS)) {
      const accountPath = path.join(userdataPath, account.name);
      const selectedName = await selectedGridName(accountPath);
      await addCandidate(path.join(accountPath, '570', 'remote', 'cfg', 'hero_grid_config.json'), account.name, selectedName);
      await addCandidate(path.join(accountPath, '570', 'local', 'cfg', 'hero_grid_config.json'), account.name, selectedName);
    }
  }
  if (installation) await addCandidate(path.join(installation.gamePath, 'cfg', 'hero_grid_config.json'));
  for (const filePath of (options.files || []).slice(0, MAX_CANDIDATES)) if (typeof filePath === 'string') await addCandidate(filePath);
  const layouts = [];
  for (const candidate of candidates) {
    try {
      const { text } = await readBounded(candidate.path);
      const parsed = parseHeroLayout(text, { sourcePath: candidate.path });
      for (const layout of parsed) layouts.push({ ...layout, selected: layout.name === candidate.selectedName, accountId: candidate.accountId });
    } catch (error) { errors.push({ path: candidate.path, message: error.message }); }
  }
  return { installation, layouts, candidates, errors, selectedLayoutId: layouts.find(layout => layout.selected)?.id || null };
}

const GSI_FILE = 'gamestate_integration_draftdesk.cfg';
const GSI_OWNER = '// Created by DraftDesk. Local Dota Game State Integration only.';
const GSI_LAUNCH_OPTION = '-gamestateintegration';

function gsiPath(installation) {
  if (!installation || typeof installation.installPath !== 'string' || typeof installation.gamePath !== 'string') throw new Error('Locate a valid Dota 2 installation first.');
  const expected = path.resolve(installation.installPath, 'game', 'dota');
  if (path.resolve(installation.gamePath) !== expected) throw new Error('Invalid Dota game directory.');
  return path.join(expected, 'cfg', 'gamestate_integration', GSI_FILE);
}
function gsiDetails(text) {
  if (!text.startsWith(GSI_OWNER)) return null;
  const root = parseKeyValues(text).DraftDesk;
  if (!root || typeof root !== 'object') return null;
  const address = typeof root.uri === 'string' ? root.uri.match(/^http:\/\/127\.0\.0\.1:(\d+)\/gsi$/) : null;
  const port = address ? Number(address[1]) : NaN;
  const token = root.auth?.token;
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || typeof token !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(token)) return null;
  return { port, token, itemsEnabled: root.data?.items === '1' };
}

/** Detect this app's config only. The auth secret is deliberately not returned. */
async function getGsiConfigStatus(installation, expected = {}) {
  if (!installation) return { configured: false, path: null, launchOption: GSI_LAUNCH_OPTION };
  const filePath = gsiPath(installation);
  try {
    const { text } = await readBounded(filePath, 16 * 1024);
    const details = gsiDetails(text);
    if (!details) return { configured: false, exists: true, path: filePath, launchOption: GSI_LAUNCH_OPTION, reason: 'An existing file is not a valid DraftDesk configuration.' };
    const status = { configured: true, exists: true, path: filePath, launchOption: GSI_LAUNCH_OPTION, port: details.port, itemsEnabled: details.itemsEnabled };
    if (expected.token !== undefined) status.tokenMatches = details.token === expected.token;
    if (expected.port !== undefined) status.portMatches = details.port === expected.port;
    return status;
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return { configured: false, exists: false, path: filePath, launchOption: GSI_LAUNCH_OPTION };
    return { configured: false, exists: true, path: filePath, launchOption: GSI_LAUNCH_OPTION, reason: 'Cannot read the existing GSI configuration.' };
  }
}

/** Explicit setup only. Only our exact legacy template with the same credentials
 * can be upgraded. Never change a custom file or Steam launch options. */
async function installGsiConfig(installation, { port, token } = {}) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('GSI port must be an integer between 1024 and 65535.');
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(token)) throw new Error('GSI token must contain 16–128 letters, numbers, underscores, or hyphens.');
  const filePath = gsiPath(installation);
  const gameDirectory = await fs.realpath(installation.gamePath);
  if (!(await fs.stat(gameDirectory)).isDirectory()) throw new Error('Dota game directory does not exist.');
  const targetDirectory = path.dirname(filePath);
  // Reject an existing cfg junction which points outside the Dota directory.
  const cfgDirectory = path.dirname(targetDirectory);
  if (!(await directoryExists(cfgDirectory))) throw new Error('Dota cfg directory does not exist.');
  const cfgRealPath = await fs.realpath(cfgDirectory);
  if (!cfgRealPath.startsWith(gameDirectory + path.sep)) throw new Error('Dota cfg directory points outside the game directory.');
  await fs.mkdir(targetDirectory, { recursive: true });
  const targetRealPath = await fs.realpath(targetDirectory);
  if (!targetRealPath.startsWith(gameDirectory + path.sep)) throw new Error('GSI directory points outside the Dota game directory.');
  const configuration = `${GSI_OWNER}\n"DraftDesk"\n{\n    "uri" "http://127.0.0.1:${port}/gsi"\n    "timeout" "5.0"\n    "buffer" "0.1"\n    "throttle" "0.25"\n    "heartbeat" "15.0"\n    "auth"\n    {\n        "token" "${token}"\n    }\n    "data"\n    {\n        "provider" "1"\n        "map" "1"\n        "player" "1"\n        "hero" "1"\n        "items" "1"\n        "draft" "1"\n    }\n}\n`;
  try {
    await fs.writeFile(filePath, configuration, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    return { configured: true, path: filePath, launchOption: GSI_LAUNCH_OPTION, created: true, itemsEnabled: true };
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const status = await getGsiConfigStatus(installation, { port, token });
    if (status.configured && status.tokenMatches && status.portMatches) {
      if (status.itemsEnabled) return { ...status, created: false };
      const legacy = configuration.replace('        "items" "1"\n', '');
      if ((await fs.lstat(filePath)).isFile() && await fs.readFile(filePath, 'utf8') === legacy) {
        const temp = filePath + '.' + crypto.randomUUID() + '.tmp';
        await fs.writeFile(temp, configuration, { flag: 'wx', mode: 0o600 });
        try {
          if (await fs.readFile(filePath, 'utf8') !== legacy) throw new Error('Game feed changed during setup.');
          await fs.rename(temp, filePath);
        } finally { await fs.unlink(temp).catch(() => {}); }
        return { ...status, itemsEnabled: true, created: false, upgraded: true };
      }
    }
    throw new Error('A different GSI configuration already exists at the DraftDesk path. It was left unchanged.');
  }
}

const keyOf = (object, key) => object && typeof object === 'object'
  ? Object.entries(object).find(([name]) => name.toLowerCase() === key.toLowerCase())?.[1] : undefined;
/**
 * Does Steam start Dota with -gamestateintegration? Without it Dota sends no game
 * feed, even with the config installed. Read-only: Steam keeps launch options in
 * userdata/<account>/config/localconfig.vdf (written when Steam saves its settings).
 * True if any checked profile has it, false if none does, null when unknown.
 */
async function gsiLaunchOptionSet(installation, accountIds = []) {
  const root = installation?.userdataPath;
  if (typeof root !== 'string' || !root) return null;
  let ids;
  try { ids = (await fs.readdir(root)).filter(name => /^\d{1,10}$/.test(name)); } catch { return null; }
  const wanted = accountIds.filter(Boolean).map(String).filter(id => ids.includes(id));
  let known = false;
  for (const id of wanted.length ? wanted : ids) {
    try {
      const { text } = await readBounded(path.join(root, id, 'config', 'localconfig.vdf'), 32 * 1024 * 1024);
      const store = parseKeyValues(text);
      const steam = keyOf(keyOf(keyOf(keyOf(store, 'UserLocalConfigStore'), 'Software'), 'Valve'), 'Steam');
      known = known || Boolean(steam);
      const options = keyOf(keyOf(keyOf(steam, 'apps'), '570'), 'LaunchOptions');
      if (typeof options === 'string' && /(^|\s)-gamestateintegration(?=\s|$)/i.test(options)) return true;
    } catch {}
  }
  return known ? false : null;
}

module.exports = { locateDotaInstall, discoverHeroLayouts, parseHeroLayout, parseKeyValues, installGsiConfig, getGsiConfigStatus, gsiLaunchOptionSet, MAX_FILE_BYTES };
