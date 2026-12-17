'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCodexCli, findCodex, readAccount, shortError, isAuthError, isLimitError, limitResetAt } = require('../electron/codex-cli.cjs');

const FAKE = path.join(__dirname, 'fixtures', 'fake-codex.cjs');
const locate = () => ({ command: process.execPath, prefix: [FAKE], env: { ELECTRON_RUN_AS_NODE: '1' }, source: 'test' });
const wait = async (check, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const value = await check(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 40)); }
  throw new Error('timed out');
};
function setup(t, extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'draftdesk-codex-'));
  const home = path.join(root, 'codex'), workDir = path.join(root, 'work');
  const cli = createCodexCli({ home, workDir, locate, env: { ...process.env, OPENAI_API_KEY: 'sk-should-not-pass' }, ...extra });
  t.after(async () => {
    cli.close();
    await new Promise(resolve => setTimeout(resolve, 200));
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const put = (name, value) => { fs.mkdirSync(home, { recursive: true }); fs.writeFileSync(path.join(home, name), value); };
  const log = () => { try { return fs.readFileSync(path.join(home, 'exec-log.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)); } catch { return []; } };
  return { cli, home, workDir, put, log };
}

test('a fresh Draft Desk profile is not signed in, and the CLI version is read', async t => {
  const { cli } = setup(t);
  const status = await cli.refresh();
  assert.equal(status.available, true);
  assert.equal(status.signedIn, false);
  assert.equal(status.version, '0.0.0-fake');
  assert.equal(status.source, 'test');
});

test('sign in waits for the browser, then reads the account email and plan locally', async t => {
  const { cli, put } = setup(t);
  await cli.signIn();
  const waiting = await wait(() => cli.status().login.url && cli.status());
  assert.equal(waiting.login.status, 'waiting');
  assert.match(waiting.login.url, /^https:\/\/auth\.openai\.com\/oauth\/authorize\?/);
  put('login-approve', 'player@example.test');
  const done = await wait(() => cli.status().signedIn && cli.status());
  assert.equal(done.email, 'player@example.test');
  assert.equal(done.plan, 'plus');
  assert.equal(done.login.status, 'idle');
  const out = await cli.signOut();
  assert.equal(out.signedIn, false);
});

test('cancelling a sign-in stops the login process', async t => {
  const { cli } = setup(t);
  await cli.signIn();
  await wait(() => cli.status().login.url);
  cli.cancelSignIn();
  assert.equal(cli.status().login.status, 'idle');
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal((await cli.refresh()).signedIn, false);
});

test('reads the signed-in Codex model catalog across pages and omits hidden and unsupported options', async t => {
  const { cli, put, log } = setup(t);
  await assert.rejects(cli.listModels(), /Sign in with ChatGPT/);
  put('auth.json', JSON.stringify({ tokens: {} }));
  await cli.refresh();
  assert.deepEqual(await cli.listModels(), [
    { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', isDefault: true, efforts: ['low', 'high'], defaultEffort: 'low' },
    { id: 'gpt-6-luna', name: 'GPT-6 Luna', isDefault: false, efforts: ['medium'], defaultEffort: 'medium' },
  ]);
  assert.deepEqual(log(), [], 'listing models never sends a draft');
});

test('an ask runs codex exec in the background with a locked-down profile and returns the answer', async t => {
  const { cli, put, log, workDir } = setup(t);
  put('auth.json', JSON.stringify({ tokens: {} }));
  await cli.refresh();
  const image = path.join(workDir, 'draft.png');
  fs.writeFileSync(image, 'image fixture');
  const stages = [];
  const result = await cli.ask({ prompt: 'Brief text', model: 'gpt-5.5', effort: 'low', image, onEvent: event => stages.push(event.stage) });
  assert.match(result.text, /^PICK: Axe \| BACKUPS: Lion, Lina$/m);
  assert.deepEqual([...new Set(stages)], ['started', 'thinking', 'answering', 'done']);
  const [call] = log();
  assert.equal(call.prompt, 'Brief text');
  assert.equal(call.apiKey, false, 'an API key in the environment is never passed on');
  for (const flag of ['exec', '--json', '--ephemeral', '--skip-git-repo-check', '--ignore-user-config', '--ignore-rules']) assert.ok(call.args.includes(flag), flag);
  assert.deepEqual(call.args.slice(call.args.indexOf('--sandbox'), call.args.indexOf('--sandbox') + 2), ['--sandbox', 'read-only']);
  assert.equal(call.args[call.args.indexOf('-C') + 1], workDir);
  assert.ok(call.args.includes('approval_policy="never"'));
  assert.ok(call.args.includes('cli_auth_credentials_store="file"'));
  assert.ok(call.args.includes('web_search="disabled"'));
  assert.ok(call.args.includes('model_reasoning_effort="low"'));
  assert.equal(call.args[call.args.indexOf('-m') + 1], 'gpt-5.5');
  assert.deepEqual(call.args.slice(-4), ['-i', image, '--', '-'], 'the positional stdin marker follows the variadic image option');
  assert.deepEqual(fs.readdirSync(workDir).filter(name => name.startsWith('answer-')), [], 'the answer file is removed');
});

test('asks leave out the coding-agent prompt and tools', async t => {
  const { cli, put, log, home } = setup(t);
  put('auth.json', JSON.stringify({ tokens: {} }));
  put('models_cache.json', JSON.stringify({ fetched_at: 'x', models: [{ slug: 'gpt-6.2-sol', display_name: 'GPT-6.2-Sol', tool_mode: 'code_mode_only',
    multi_agent_version: 'v2', apply_patch_tool_type: 'freeform', experimental_supported_tools: ['clock'], context_window: 500000 }, 'junk'] }));
  await cli.ask({ prompt: 'x' });
  const { args } = log()[0];
  const setting = name => args.find(arg => arg.startsWith(`${name}=`));
  for (const feature of ['shell_tool', 'unified_exec', 'code_mode_host', 'multi_agent', 'apps', 'plugins']) assert.ok(args.includes(`features.${feature}=false`), feature);
  for (const name of ['include_environment_context', 'include_permissions_instructions']) assert.ok(args.includes(`${name}=false`), name);
  assert.ok(args.includes('skills.bundled.enabled=false'));
  const value = name => JSON.parse(setting(name).slice(name.length + 1));
  assert.match(fs.readFileSync(value('model_instructions_file'), 'utf8'), /^You are the drafting assistant inside Draft Desk/);
  assert.equal(path.resolve(value('model_catalog_json')), path.join(home, 'draft-desk-models.json'));
  assert.deepEqual(JSON.parse(fs.readFileSync(value('model_catalog_json'), 'utf8')), { models: [{ slug: 'gpt-6.2-sol', display_name: 'GPT-6.2-Sol',
    experimental_supported_tools: [], context_window: 500000, supports_search_tool: false }] });
  assert.equal(cli.status().slim, true);
});

test('a Codex version that refuses the lighter settings gets one plain retry', async t => {
  const { cli, put, log } = setup(t);
  put('auth.json', JSON.stringify({ tokens: {} }));
  put('models_cache.json', JSON.stringify({ models: [{ slug: 'gpt-6.2-sol' }] }));
  put('exec-refuse-slim', '');
  assert.match((await cli.ask({ prompt: 'x' })).text, /PICK: Axe/);
  const calls = log();
  assert.equal(calls.length, 2);
  assert.ok(calls[0].args.some(arg => arg.startsWith('model_catalog_json=')));
  assert.ok(!calls[1].args.some(arg => arg.startsWith('model_catalog_json=') || arg.startsWith('model_instructions_file=')));
  assert.equal(cli.status().slim, false, 'later asks skip them too');
});

test('a lighter ask the service turns down is asked again the usual way', async t => {
  const { cli, put, log } = setup(t);
  put('auth.json', JSON.stringify({ tokens: {} }));
  put('models_cache.json', JSON.stringify({ models: [{ slug: 'gpt-6.2-sol' }] }));
  put('exec-reject-slim', '');
  assert.match((await cli.ask({ prompt: 'x' })).text, /PICK: Axe/);
  assert.equal(cli.status().slim, true, 'one failure does not switch the lighter asks off');
  assert.match((await cli.ask({ prompt: 'y' })).text, /PICK: Axe/);
  assert.equal(cli.status().slim, false, 'a second failure in a row does');
  const slimCalls = log().map(call => call.args.some(arg => arg.startsWith('model_catalog_json=')));
  assert.deepEqual(slimCalls, [true, false, true, false]);
  await cli.ask({ prompt: 'z' });
  assert.equal(log().at(-1).args.some(arg => arg.startsWith('model_catalog_json=')), false);
});

test('a usage limit or a sign-in problem is not retried', async t => {
  const { cli, put, log } = setup(t);
  put('models_cache.json', JSON.stringify({ models: [{ slug: 'gpt-6.2-sol' }] }));
  await assert.rejects(cli.ask({ prompt: 'x' }), error => error.auth === true);
  assert.equal(log().length, 1);
});

test('a usage limit is reported with its reset time, not as a sign-in problem', async t => {
  const { cli, put } = setup(t);
  put('auth.json', JSON.stringify({ tokens: {} }));
  await cli.refresh();
  put('exec-fail.txt', 'You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at 7:01 PM.');
  await assert.rejects(cli.ask({ prompt: 'x' }), error => {
    assert.equal(error.limit, true);
    assert.equal(error.auth, false);
    const reset = new Date(error.resetAt);
    assert.equal(`${reset.getHours()}:${reset.getMinutes()}`, '19:1');
    assert.ok(reset > Date.now() - 1000);
    return true;
  });
  assert.equal(cli.status().signedIn, true, 'a usage limit leaves the account signed in');
});

test('usage-limit reset times are read from the usual wordings', () => {
  const now = new Date(2026, 11, 11, 16, 10);
  const at = text => limitResetAt(text, now)?.toString() || null;
  assert.equal(at('You’ve hit your usage limit. … or try again at 7:01 PM.'), new Date(2026, 11, 11, 19, 1).toString());
  assert.equal(at('You’ve hit your usage limit. Try again at 9:30 AM.'), new Date(2026, 11, 12, 9, 30).toString(), 'a time already past today means tomorrow');
  assert.equal(at('You have hit your usage limit. Try again in 3 hours.'), new Date(2026, 11, 11, 19, 10).toString());
  assert.equal(at('You’ve hit your usage limit. try again at Dec 14th, 2026 3:22 PM.'), new Date(2026, 11, 14, 15, 22).toString());
  assert.equal(at('You’ve hit your usage limit.'), null);
  assert.equal(isLimitError('You’ve hit your usage limit.'), true);
  assert.equal(isLimitError('unexpected status 401 Unauthorized'), false);
});

test('an unsafe model name is ignored', async t => {
  const { cli, put, log } = setup(t);
  put('auth.json', JSON.stringify({ tokens: {} }));
  await cli.ask({ prompt: 'x', model: 'gpt 5; del *' });
  assert.equal(log()[0].args.includes('-m'), false);
});

test('a newer ask replaces a running one', async t => {
  const { cli, put } = setup(t);
  put('auth.json', JSON.stringify({ tokens: {} }));
  put('exec-delay-ms', '1500');
  const first = cli.ask({ prompt: 'first' });
  await new Promise(resolve => setTimeout(resolve, 400));
  put('exec-delay-ms', '20');
  put('exec-reply.txt', 'PICK: Lion | BACKUPS: Axe, Lina');
  const second = cli.ask({ prompt: 'second' });
  await assert.rejects(first, error => error.cancelled === true);
  assert.match((await second).text, /PICK: Lion/);
  assert.equal(cli.status().asking, false);
});

test('a missing sign-in is reported as such and marks the account signed out', async t => {
  const { cli } = setup(t);
  await assert.rejects(cli.ask({ prompt: 'x' }), error => error.auth === true && /Sign in again/.test(error.message));
  assert.equal(cli.status().checked, true);
  assert.equal(cli.status().signedIn, false);
});

test('a failed turn surfaces its message', async t => {
  const { cli, put } = setup(t);
  put('auth.json', JSON.stringify({ tokens: {} }));
  put('exec-fail.txt', 'You have hit your usage limit.');
  await assert.rejects(cli.ask({ prompt: 'x' }), /usage limit/);
});

test('findCodex prefers an explicit path, then PATH', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'draftdesk-find-'));
  const exe = path.join(dir, process.platform === 'win32' ? 'codex.exe' : 'codex');
  fs.writeFileSync(exe, '');
  try {
    assert.deepEqual(await findCodex({ env: { DRAFTDESK_CODEX: exe } }), { command: exe, source: 'DRAFTDESK_CODEX' });
    assert.deepEqual(await findCodex({ env: { PATH: dir } }), { command: exe, source: 'PATH' });
    assert.equal(await findCodex({ env: { PATH: '' }, platform: 'linux' }), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the account is read from the saved ID token; errors are shortened', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'draftdesk-auth-'));
  const part = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  fs.writeFileSync(path.join(dir, 'auth.json'), JSON.stringify({ tokens: { id_token: `${part({})}.${part({ email: 'a@b.test', 'https://api.openai.com/auth': { chatgpt_plan_type: 'pro' } })}.s` } }));
  try { assert.deepEqual(readAccount(dir), { method: 'chatgpt', email: 'a@b.test', plan: 'pro' }); }
  finally { fs.rmSync(dir, { recursive: true, force: true }); }
  assert.equal(readAccount(path.join(os.tmpdir(), 'no-such-dir-draftdesk')), null);
  assert.equal(shortError('WARNING: x\nunexpected status 401 Unauthorized: Missing bearer, url: https://api.openai.com/v1/responses, cf-ray: abc'), 'unexpected status 401 Unauthorized: Missing bearer');
  assert.equal(isAuthError('unexpected status 401 Unauthorized'), true);
  assert.equal(isAuthError('usage limit'), false);
});

test('a short draft deadline stops a slow fake CLI', async t => {
  const { cli, put } = setup(t);
  put('auth.json', JSON.stringify({ tokens: {} }));
  put('exec-delay-ms', '5000');
  await assert.rejects(cli.ask({ prompt: 'clock', timeoutMs: 500 }), /too long/);
  assert.equal(cli.status().asking, false);
});
