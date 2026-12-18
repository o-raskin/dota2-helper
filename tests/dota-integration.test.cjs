'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { parseHeroLayout, parseKeyValues, locateDotaInstall, discoverHeroLayouts, installGsiConfig, getGsiConfigStatus, MAX_FILE_BYTES } = require('../electron/dota-integration.cjs');

async function withSteamTree(callback) {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'dota-helper-integration-'));
  try {
    const steamPath = path.join(temporary, 'Steam');
    const libraryPath = path.join(temporary, 'Games Library');
    const installPath = path.join(libraryPath, 'steamapps', 'common', 'dota 2 beta');
    const accountPath = path.join(steamPath, 'userdata', '12345');
    await fs.mkdir(path.join(steamPath, 'steamapps'), { recursive: true });
    await fs.mkdir(path.join(installPath, 'game', 'dota', 'cfg'), { recursive: true });
    await fs.mkdir(path.join(accountPath, '570', 'remote', 'cfg'), { recursive: true });
    const escapedLibrary = libraryPath.replace(/\\/g, '\\\\');
    await fs.writeFile(path.join(steamPath, 'steamapps', 'libraryfolders.vdf'), `"libraryfolders" { "0" { "path" "${escapedLibrary}" } }`);
    await fs.writeFile(path.join(libraryPath, 'steamapps', 'appmanifest_570.acf'), '"AppState" { "appid" "570" "installdir" "dota 2 beta" }');
    await callback({ temporary, steamPath, libraryPath, installPath, accountPath, discoverSystem: false });
  } finally { await fs.rm(temporary, { recursive: true, force: true }); }
}

test('parses Dota named grids and preserves category membership', async () => {
  const fixture = await fs.readFile(path.join(__dirname, 'fixtures', 'hero_grid_config.json'), 'utf8');
  const layouts = parseHeroLayout(fixture, { sourcePath: '/grid.json' });
  assert.equal(layouts.length, 2);
  assert.equal(layouts[0].name, 'My pool');
  assert.deepEqual(layouts[0].heroIds, [5, 26, 30, 11, 39, 93]);
  assert.deepEqual(layouts[0].groups[0], { name: 'SUPPORT', heroIds: [5, 26, 30] });
  assert.equal(layouts[0].sourcePath, '/grid.json');
  assert.notEqual(layouts[0].id, layouts[1].id);
});

test('accepts a BOM and a single exported layout; rejects malformed and oversized JSON', () => {
  assert.deepEqual(parseHeroLayout('\uFEFF{"name":"Pool","heroIds":[5,"26",0,-1,null,"bad",1.2]}')[0].heroIds, [5, 26]);
  assert.throws(() => parseHeroLayout('{'), /Invalid hero layout JSON/);
  assert.throws(() => parseHeroLayout('{"unrelated":true}'), /No hero layouts/);
  assert.throws(() => parseHeroLayout(' '.repeat(MAX_FILE_BYTES + 1)), /2 MB/);
});

test('reads Steam KeyValues without prototype pollution', () => {
  const parsed = parseKeyValues('"root" { // comment\n "path" "D:\\\\Steam" "__proto__" { "polluted" "yes" } }');
  assert.equal(parsed.root.path, 'D:\\Steam');
  assert.equal({}.polluted, undefined);
  assert.equal(Object.getPrototypeOf(parsed.root), null);
});

test('locates a Dota install in a second Steam library', async () => {
  await withSteamTree(async options => {
    const installation = await locateDotaInstall({ steamPath: options.steamPath, discoverSystem: false });
    assert.equal(installation.installPath, options.installPath);
    assert.equal(installation.libraryPath, options.libraryPath);
    assert.equal(installation.userdataPath, path.join(options.steamPath, 'userdata'));
  });
});

test('discovers local grids and marks the active default from Dota convars', async () => {
  await withSteamTree(async options => {
    const fixture = await fs.readFile(path.join(__dirname, 'fixtures', 'hero_grid_config.json'), 'utf8');
    const gridPath = path.join(options.accountPath, '570', 'remote', 'cfg', 'hero_grid_config.json');
    await fs.writeFile(gridPath, fixture);
    await fs.writeFile(path.join(options.accountPath, '570', 'remote', 'user_convars.vcfg'), '"config" { "convars" { "hero_grid_selected_config" "1:My pool" } }');
    const result = await discoverHeroLayouts(options);
    assert.equal(result.layouts.length, 2);
    assert.equal(result.layouts[0].selected, true);
    assert.equal(result.layouts[1].selected, false);
    assert.equal(result.selectedLayoutId, result.layouts[0].id);
    assert.equal(result.errors.length, 0);
    assert.equal(result.candidates.length, 1);
  });
});

test('reports an invalid imported file without losing other grids', async () => {
  await withSteamTree(async options => {
    const invalidPath = path.join(options.temporary, 'invalid.json');
    const validPath = path.join(options.temporary, 'valid.json');
    await fs.writeFile(invalidPath, '{');
    await fs.writeFile(validPath, '{"name":"Portable","heroIds":[1,2]}');
    const result = await discoverHeroLayouts({ ...options, files: [invalidPath, validPath] });
    assert.equal(result.layouts[0].name, 'Portable');
    assert.equal(result.errors.length, 1);
    assert.equal(result.errors[0].path, invalidPath);
  });
});

test('a missing install is an ordinary empty result', async () => {
  assert.equal(await locateDotaInstall({ steamPaths: [], discoverSystem: false }), null);
  const result = await discoverHeroLayouts({ discoverSystem: false });
  assert.deepEqual(result.layouts, []);
  assert.equal(result.installation, null);
});

test('explicit GSI setup creates a localhost-only config and is idempotent', async () => {
  await withSteamTree(async options => {
    const installation = await locateDotaInstall(options);
    const token = 'test_abcdefghijklmnop0123456789';
    assert.equal((await getGsiConfigStatus(installation)).configured, false);
    const result = await installGsiConfig(installation, { port: 39182, token });
    assert.equal(result.created, true);
    assert.match(result.path, /gamestate_integration[\\/]gamestate_integration_draftdesk\.cfg$/);
    const config = await fs.readFile(result.path, 'utf8');
    assert.match(config, /http:\/\/127\.0\.0\.1:39182\/gsi"/);
    assert.match(config, /"token" "test_abcdefghijklmnop0123456789"/);
    assert.match(config, /"draft" "1"/);
    assert.match(config, /"items" "1"/);
    const status = await getGsiConfigStatus(installation, { port: 39182, token });
    assert.equal(status.configured, true);
    assert.equal(status.itemsEnabled, true);
    assert.equal(status.tokenMatches, true);
    assert.equal(status.portMatches, true);
    assert.equal(status.token, undefined);
    assert.equal((await installGsiConfig(installation, { port: 39182, token })).created, false);
    await assert.rejects(installGsiConfig(installation, { port: 39182, token: 'different_abcdefghijklmnop' }), /left unchanged/);
    assert.equal(await fs.readFile(result.path, 'utf8'), config);
  });
});

test('inventory setup only upgrades an exact legacy template with matching credentials', async () => {
  await withSteamTree(async options => {
    const installation = await locateDotaInstall(options);
    const auth = { port: 39182, token: 'test_abcdefghijklmnop0123456789' };
    const result = await installGsiConfig(installation, auth);
    const config = await fs.readFile(result.path, 'utf8');
    const legacy = config.replace('        "items" "1"\n', '');
    await fs.writeFile(result.path, legacy);
    assert.equal((await getGsiConfigStatus(installation, auth)).itemsEnabled, false);
    await assert.rejects(installGsiConfig(installation, { ...auth, port: 39183 }), /left unchanged/);
    assert.equal(await fs.readFile(result.path, 'utf8'), legacy);
    const upgrade = await installGsiConfig(installation, auth);
    assert.equal(upgrade.upgraded, true);
    assert.equal(upgrade.itemsEnabled, true);
    assert.equal(await fs.readFile(result.path, 'utf8'), config);
    const custom = legacy.replace('15.0', '18.0');
    await fs.writeFile(result.path, custom);
    await assert.rejects(installGsiConfig(installation, auth), /left unchanged/);
    assert.equal(await fs.readFile(result.path, 'utf8'), custom);
  });
});

test('GSI installer refuses unrelated existing files and invalid parameters', async () => {
  await withSteamTree(async options => {
    const installation = await locateDotaInstall(options);
    const target = path.join(installation.gamePath, 'cfg', 'gamestate_integration', 'gamestate_integration_draftdesk.cfg');
    await fs.mkdir(path.dirname(target));
    await fs.writeFile(target, 'user-owned configuration');
    await assert.rejects(installGsiConfig(installation, { port: 39182, token: 'valid_abcdefghijklmnop' }), /left unchanged/);
    assert.equal(await fs.readFile(target, 'utf8'), 'user-owned configuration');
    await assert.rejects(installGsiConfig(installation, { port: 80, token: 'valid_abcdefghijklmnop' }), /port/);
    await assert.rejects(installGsiConfig(installation, { port: 39182, token: 'bad"token' }), /token/);
    await assert.rejects(installGsiConfig({ ...installation, gamePath: options.temporary }, { port: 39182, token: 'valid_abcdefghijklmnop' }), /Invalid Dota/);
  });
});

test('reads whether Steam starts Dota with the game feed launch option', async () => {
  const { gsiLaunchOptionSet } = require('../electron/dota-integration.cjs');
  const os = require('node:os');
  const fsSync = require('node:fs');
  const root = fsSync.mkdtempSync(path.join(os.tmpdir(), 'draftdesk-userdata-'));
  const write = (id, options) => {
    fsSync.mkdirSync(path.join(root, id, 'config'), { recursive: true });
    const app = options === null ? '' : `\n\t\t\t\t\t"570"\n\t\t\t\t\t{\n\t\t\t\t\t\t"LastPlayed"\t\t"1796990000"\n\t\t\t\t\t\t"LaunchOptions"\t\t"${options}"\n\t\t\t\t\t}`;
    fsSync.writeFileSync(path.join(root, id, 'config', 'localconfig.vdf'),
      `"UserLocalConfigStore"\n{\n\t"Software"\n\t{\n\t\t"Valve"\n\t\t{\n\t\t\t"Steam"\n\t\t\t{\n\t\t\t\t"apps"\n\t\t\t\t{${app}\n\t\t\t\t}\n\t\t\t}\n\t\t}\n\t}\n}\n`);
  };
  try {
    const installation = { userdataPath: root };
    write('111', '-novid -gamestateintegration -high');
    write('222', '-novid');
    assert.equal(await gsiLaunchOptionSet(installation, ['111']), true);
    assert.equal(await gsiLaunchOptionSet(installation, ['222']), false);
    assert.equal(await gsiLaunchOptionSet(installation, []), true, 'without an account, any profile with it counts');
    write('111', '-gamestateintegrationx');
    assert.equal(await gsiLaunchOptionSet(installation, ['111']), false, 'only the exact option counts');
    write('111', null);
    assert.equal(await gsiLaunchOptionSet(installation, ['111']), false, 'no Dota launch options at all');
    assert.equal(await gsiLaunchOptionSet({ userdataPath: path.join(root, 'missing') }), null);
    assert.equal(await gsiLaunchOptionSet(null), null);
  } finally { fsSync.rmSync(root, { recursive: true, force: true }); }
});
