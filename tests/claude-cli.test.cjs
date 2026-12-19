'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createClaudeCli, findClaude, newestBundled, parseStatus, planName, modelRows, shortError, isAuthError, isLimitError,
  claudeResetAt, AUTH_URL, AUTH_ORIGIN } = require('../electron/claude-cli.cjs');

const FAKE = path.join(__dirname, 'fixtures', 'fake-claude.cjs');
const locate = () => ({ command: process.execPath, prefix: [FAKE], env: { ELECTRON_RUN_AS_NODE: '1' }, source: 'test' });
const wait = async (check, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const value = await check(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 40)); }
  throw new Error('timed out');
};
function setup(t, extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'draftdesk-claude-'));
  const home = path.join(root, 'claude'), workDir = path.join(root, 'work');
  const env = { ...process.env, ANTHROPIC_API_KEY: 'sk-should-not-pass', ANTHROPIC_BASE_URL: 'https://proxy.example.test',
    CLAUDE_CODE_OAUTH_TOKEN: 'should-not-pass', CLAUDE_CODE_USE_BEDROCK: '1', CLAUDECODE: '1', CLAUDE_CODE_GIT_BASH_PATH: 'C:\\Git\\bin\\bash.exe' };
  const cli = createClaudeCli({ home, workDir, locate, env, ...extra });
  t.after(async () => {
    cli.close();
    await new Promise(resolve => setTimeout(resolve, 200));
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const put = (name, value) => { fs.mkdirSync(home, { recursive: true }); fs.writeFileSync(path.join(home, name), value); };
  const lines = name => { try { return fs.readFileSync(path.join(home, name), 'utf8').trim().split('\n').map(line => JSON.parse(line)); } catch { return []; } };
  const signedIn = (email = 'player@example.test', method = 'claude.ai', plan = 'max') => put('auth.json', JSON.stringify({ email, method, plan }));
  return { cli, home, workDir, put, signedIn, log: () => lines('ask-log.jsonl'), modelLog: () => lines('models-log.jsonl') };
}

test('a fresh Draft Desk profile for Claude is not signed in, and the CLI version is read', async t => {
  const { cli } = setup(t);
  const status = await cli.refresh();
  assert.equal(status.available, true);
  assert.equal(status.signedIn, false);
  assert.equal(status.version, '2.1.999');
  assert.equal(status.source, 'test');
  assert.equal(status.error, null);
});

test('Claude sign-in waits for the browser, then reads the account; sign out clears it', async t => {
  const { cli, put } = setup(t);
  await cli.signIn();
  const waiting = await wait(() => cli.status().login.url && cli.status());
  assert.equal(waiting.login.status, 'waiting');
  assert.equal(waiting.login.method, 'claude');
  assert.match(waiting.login.url, /^https:\/\/claude\.ai\/oauth\/authorize\?/);
  assert.match(waiting.login.url, AUTH_ORIGIN);
  await assert.rejects(cli.ask({ prompt: 'x' }), /Finish signing in/);
  put('login-approve', 'player@example.test');
  const done = await wait(() => cli.status().signedIn && cli.status());
  assert.deepEqual([done.email, done.plan, done.method, done.login.status], ['player@example.test', 'Claude Max', 'claude', 'idle']);
  const out = await cli.signOut();
  assert.equal(out.signedIn, false);
  assert.equal(out.email, null);
});

test('an Anthropic Console sign-in opens the Console page and is shown as such', async t => {
  const { cli, put } = setup(t);
  await cli.signIn({ console: true });
  const waiting = await wait(() => cli.status().login.url && cli.status());
  assert.equal(waiting.login.method, 'console');
  assert.match(waiting.login.url, /^https:\/\/platform\.claude\.com\/oauth\/authorize\?/);
  put('login-approve', 'dev@example.test');
  const done = await wait(() => cli.status().signedIn && cli.status());
  assert.equal(done.method, 'console');
  assert.equal(done.plan, null);
});

test('the code from the sign-in page finishes signing in; a wrong code is reported', async t => {
  const { cli } = setup(t);
  assert.throws(() => cli.submitCode('good-code-12345'), /Start signing in first/);
  await cli.signIn();
  await wait(() => cli.status().login.url);
  assert.throws(() => cli.submitCode('short'), /whole code/);
  assert.throws(() => cli.submitCode('code with spaces in it'), /whole code/);
  assert.equal(cli.submitCode('  good-code-12345  ').login.message, 'Checking the code…');
  assert.equal((await wait(() => cli.status().signedIn && cli.status())).email, 'player@example.test');
  await cli.signOut();
  await cli.signIn();
  await wait(() => cli.status().login.url);
  cli.submitCode('bad-code-12345');
  const failed = await wait(() => cli.status().login.status === 'error' && cli.status());
  assert.equal(failed.login.message, 'OAuth error: Invalid code');
  assert.equal(failed.signedIn, false);
});

test('cancelling a Claude sign-in stops the login process', async t => {
  const { cli, put } = setup(t);
  await cli.signIn();
  await wait(() => cli.status().login.url);
  cli.cancelSignIn();
  assert.equal(cli.status().login.status, 'idle');
  await new Promise(resolve => setTimeout(resolve, 800));
  put('login-approve', 'late@example.test');
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal((await cli.refresh()).signedIn, false, 'the stopped login cannot finish later');
});

test('the Claude model list comes with reasoning levels and never sends a draft', async t => {
  const { cli, signedIn, log, modelLog } = setup(t);
  await assert.rejects(cli.listModels(), /Sign in to Claude/);
  signedIn();
  await cli.refresh();
  assert.deepEqual(await cli.listModels(), [
    { id: '', isDefault: true, name: 'Default (recommended)', description: 'Sonnet 5.5 · Best for everyday tasks', model: 'claude-sonnet-5-5',
      efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'medium' },
    { id: 'opus', isDefault: false, name: 'Opus', description: 'Opus 5.5 · Most capable for complex work', model: 'claude-opus-5-5',
      efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'medium' },
    { id: 'haiku', isDefault: false, name: 'Haiku', description: 'Haiku 5.5 · Fastest for quick answers', model: 'claude-haiku-5-5',
      efforts: [], defaultEffort: null },
  ]);
  assert.deepEqual(log(), [], 'listing models never sends a draft');
  const [{ args }] = modelLog();
  for (const flag of ['-p', '--strict-mcp-config', '--no-session-persistence', '--disable-slash-commands']) assert.ok(args.includes(flag), flag);
  assert.equal(args[args.indexOf('--tools') + 1], '');
  assert.equal(cli.status().org, 'Fake Org');
  // Live, auth status said "pro" and the model list "Claude Pro": the card must not flip between them.
  assert.equal(cli.status().plan, 'Claude Max', 'the plan name after the model list');
  assert.equal((await cli.refresh()).plan, 'Claude Max', 'the same plan name after the next status check');
});

test('an ask runs Claude Code in the background with no tools, settings or foreign credentials', async t => {
  const { cli, signedIn, log, workDir } = setup(t);
  signedIn();
  await cli.refresh();
  const image = path.join(workDir, 'draft.jpg');
  fs.writeFileSync(image, 'image fixture');
  const events = [];
  const result = await cli.ask({ prompt: 'Brief text', model: 'opus', effort: 'low', image, onEvent: event => events.push(event) });
  assert.equal(result.text, 'Take a sturdy frontliner.\nPICK: Axe | BACKUPS: Lion, Lina');
  assert.equal(result.model, 'claude-opus-5-5');
  assert.deepEqual(result.usage, { input_tokens: 10, output_tokens: result.text.length });
  assert.deepEqual([...new Set(events.map(event => event.stage))], ['started', 'thinking', 'answering', 'done']);
  assert.ok(events.filter(event => event.stage === 'answering').every(event => result.text.startsWith(event.text)), 'previews grow toward the answer');
  const [call] = log();
  const value = flag => call.args[call.args.indexOf(flag) + 1];
  for (const flag of ['-p', '--verbose', '--include-partial-messages', '--strict-mcp-config', '--no-session-persistence', '--disable-slash-commands']) assert.ok(call.args.includes(flag), flag);
  assert.equal(value('--input-format'), 'stream-json');
  assert.equal(value('--output-format'), 'stream-json');
  assert.equal(value('--tools'), '');
  assert.equal(value('--setting-sources'), '');
  assert.match(value('--system-prompt'), /^You are the drafting assistant inside Draft Desk/);
  assert.equal(value('--name'), 'Draft Desk', 'a named session spends no requests on naming itself');
  assert.equal(value('--model'), 'opus');
  assert.equal(value('--effort'), 'low');
  assert.deepEqual(call.content[1], { type: 'text', text: 'Brief text' });
  assert.equal(call.content[0].type, 'image');
  assert.equal(call.content[0].source.media_type, 'image/jpeg');
  assert.equal(Buffer.from(call.content[0].source.data, 'base64').toString(), 'image fixture');
  assert.deepEqual(call.foreignEnv, ['CLAUDE_CODE_GIT_BASH_PATH'], 'API keys, tokens and provider switches are never passed on');
  assert.equal(call.autoUpdater, '1');
  assert.equal(cli.status().asking, false);
});

test('reasoning levels a Claude model does not support are left out', async t => {
  const { cli, signedIn, log } = setup(t);
  signedIn();
  await cli.refresh();
  await cli.listModels();
  await cli.ask({ prompt: 'x', model: 'haiku', effort: 'high' });
  await cli.ask({ prompt: 'x', model: '', effort: 'max' });
  await cli.ask({ prompt: 'x', model: 'bad model; rm', effort: 'turbo' });
  const [haiku, standard, unsafe] = log().map(call => call.args);
  assert.equal(haiku.includes('--effort'), false);
  assert.equal(standard.includes('--model'), false);
  assert.equal(standard[standard.indexOf('--effort') + 1], 'max');
  assert.equal(unsafe.includes('--model'), false, 'an unsafe model name is ignored');
  assert.equal(unsafe.includes('--effort'), false, 'an unknown level is ignored');
});

test('a Claude usage limit is reported with its reset time and keeps the account signed in', async t => {
  const { cli, signedIn, put } = setup(t);
  signedIn();
  await cli.refresh();
  put('ask-limit', '');
  await assert.rejects(cli.ask({ prompt: 'x' }), error => {
    assert.equal(error.limit, true);
    assert.equal(error.auth, false);
    assert.ok(Math.abs(new Date(error.resetAt) - (Date.now() + 2 * 3600e3)) < 120e3, error.resetAt);
    return true;
  });
  assert.equal(cli.status().signedIn, true);
});

test('a missing Claude sign-in is reported as such and marks the account signed out', async t => {
  const { cli } = setup(t);
  await assert.rejects(cli.ask({ prompt: 'x' }), error => error.auth === true && !error.limit && /Sign in again in Settings/.test(error.message));
  assert.equal(cli.status().checked, true);
  assert.equal(cli.status().signedIn, false);
});

test('a refused sign-in stops the ask at once instead of waiting out Claude Code’s retries', async t => {
  const { cli, signedIn, put } = setup(t);
  signedIn();
  await cli.refresh();
  put('ask-401', '');
  const started = Date.now();
  await assert.rejects(cli.ask({ prompt: 'x' }), error => error.auth === true);
  assert.ok(Date.now() - started < 4000, `took ${Date.now() - started} ms`);
});

test('a failed Claude answer surfaces its message', async t => {
  const { cli, signedIn, put } = setup(t);
  signedIn();
  put('ask-fail.txt', 'API Error: 529 Overloaded, request_id: req_123');
  await assert.rejects(cli.ask({ prompt: 'x' }), error => error.message === '529 Overloaded' && !error.auth && !error.limit);
});

test('a newer Claude ask replaces a running one', async t => {
  const { cli, signedIn, put } = setup(t);
  signedIn();
  put('ask-delay-ms', '1500');
  const first = cli.ask({ prompt: 'first' });
  await new Promise(resolve => setTimeout(resolve, 500));
  put('ask-delay-ms', '20');
  put('ask-reply.txt', 'PICK: Lion | BACKUPS: Axe, Lina');
  const second = cli.ask({ prompt: 'second' });
  await assert.rejects(first, error => error.cancelled === true);
  assert.match((await second).text, /PICK: Lion/);
  assert.equal(cli.status().asking, false);
});

test('a short draft deadline stops a slow Claude answer', async t => {
  const { cli, signedIn, put } = setup(t);
  signedIn();
  put('ask-delay-ms', '5000');
  await assert.rejects(cli.ask({ prompt: 'clock', timeoutMs: 500 }), /too long/);
  assert.equal(cli.status().asking, false);
});

test('Claude Code that is not installed is reported, with nothing to ask', async t => {
  const { cli } = setup(t, { locate: () => null });
  const status = await cli.refresh();
  assert.deepEqual([status.checked, status.available, status.signedIn], [true, false, false]);
  assert.match(status.error, /Claude Code was not found/);
  await assert.rejects(cli.ask({ prompt: 'x' }), /Claude Code was not found/);
  await assert.rejects(cli.signIn(), /Claude Code was not found/);
});

test('findClaude prefers an explicit path, then PATH, then the copy the Claude app keeps', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'draftdesk-find-claude-'));
  const exe = process.platform === 'win32' ? 'claude.exe' : 'claude';
  const touch = (...parts) => { const file = path.join(dir, ...parts); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, ''); return file; };
  try {
    const explicit = touch('explicit', exe);
    assert.deepEqual(await findClaude({ env: { DRAFTDESK_CLAUDE: explicit } }), { command: explicit, source: 'DRAFTDESK_CLAUDE' });
    const onPath = touch('bin', exe);
    assert.deepEqual(await findClaude({ env: { PATH: path.join(dir, 'bin') } }), { command: onPath, source: 'PATH' });
    assert.equal(await findClaude({ env: { PATH: '', HOME: path.join(dir, 'nobody'), USERPROFILE: path.join(dir, 'nobody') }, platform: 'linux' }), null);
    const local = path.join(dir, 'Claude-Data');
    touch('Claude-Data', 'claude_abc', 'claude-code', '2.1.9', 'build1', 'claude.exe');
    const newest = touch('Claude-Data', 'claude_abc', 'claude-code', '2.1.352', 'build2', 'claude.exe');
    touch('Claude-Data', 'claude_abc', 'claude-code', '2.10.0-broken');
    touch('Claude-Data', 'claude_abc', 'claude-code', 'notes', 'claude.exe');
    assert.equal(newestBundled([local], 'claude.exe'), newest);
    if (process.platform === 'win32') {
      assert.deepEqual(await findClaude({ env: { PATH: '', USERPROFILE: path.join(dir, 'nobody'), LOCALAPPDATA: dir, APPDATA: path.join(dir, 'roaming') } }),
        { command: newest, source: 'Claude app' });
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Claude sign-in status, models and errors are read defensively', () => {
  assert.deepEqual(parseStatus('{"loggedIn":false,"authMethod":"none"}'), { signedIn: false, method: null, email: null, plan: null, org: null });
  assert.deepEqual(parseStatus('note\n{"loggedIn":true,"authMethod":"claude.ai","email":"a@b.test","subscriptionType":"pro","orgName":"Team"}'),
    { signedIn: true, method: 'claude', email: 'a@b.test', plan: 'Claude Pro', org: 'Team' });
  // auth status says "pro" and the model list "Claude Pro": one name either way.
  assert.deepEqual(['pro', 'Claude Pro', 'max', 'claude_max', 'team', '', null].map(planName), ['Claude Pro', 'Claude Pro', 'Claude Max', 'Claude Max', 'Claude Team', null, null]);
  assert.equal(parseStatus('{"loggedIn":true,"authMethod":"console_oauth"}').method, 'console');
  assert.equal(parseStatus('{"loggedIn":true,"authMethod":"api_key"}').method, 'api-key');
  assert.equal(parseStatus('{"loggedIn":true}').method, 'claude');
  assert.equal(parseStatus('Not logged in'), null);
  assert.equal(parseStatus('{"loggedIn":"yes"}'), null);
  assert.deepEqual(modelRows([{ value: 'sonnet[1m]', supportedEffortLevels: ['low', 'turbo', 'low'] }, { value: 'x y' }, null, 'junk']),
    [{ id: 'sonnet[1m]', isDefault: false, name: 'sonnet[1m]', description: '', model: null, efforts: ['low'], defaultEffort: 'low' }]);
  assert.equal(modelRows([{ value: 'opus', supportedEffortLevels: ['low', 'high', 'max'] }])[0].defaultEffort, 'high');
  assert.equal(shortError('Opening browser…\nhttps://claude.ai/x\nAPI Error: 500 Internal, request_id: req_1'), '500 Internal');
  assert.equal(isAuthError('Not logged in · Please run /login'), true);
  assert.equal(isAuthError('OAuth token has expired'), true);
  assert.equal(isAuthError('You’ve hit your limit · resets 7pm'), false);
  assert.equal(isLimitError('You’ve hit your limit · resets 7pm'), true);
  assert.equal(isLimitError('Claude AI usage limit reached|1797000000'), true);
  assert.equal(isLimitError('Not logged in'), false);
  assert.match('https://claude.ai/oauth/authorize?code=true&client_id=x', AUTH_URL);
  assert.match('https://platform.claude.com/oauth/authorize?x=1', AUTH_URL);
  assert.doesNotMatch('https://claude.ai.example.test/oauth/authorize?x=1', AUTH_ORIGIN);
});

test('Claude limit reset times are read from the usual wordings', () => {
  const now = new Date(2026, 11, 18, 16, 10);
  const at = (message, info) => claudeResetAt(info, message, now)?.toString() || null;
  assert.equal(at('You’ve hit your limit · resets 7pm (Europe/Berlin)'), new Date(2026, 11, 18, 19, 0).toString());
  assert.equal(at('You’ve hit your limit · resets 3:30am'), new Date(2026, 11, 19, 3, 30).toString(), 'a time already past today means tomorrow');
  assert.equal(at('Limit reached · resets Dec 19, 3pm'), new Date(2026, 11, 19, 15, 0).toString());
  assert.equal(at('Limit reached · resets Jan 2, 9am'), new Date(2027, 0, 2, 9, 0).toString(), 'a date already past this year means next year');
  assert.equal(at('Usage limit reached. Try again in 2 hours.'), new Date(2026, 11, 18, 18, 10).toString());
  const stamp = new Date(2026, 11, 18, 21, 0).getTime() / 1000;
  assert.equal(at('', { status: 'rejected', resetsAt: stamp }), new Date(stamp * 1000).toString());
  assert.equal(at(`Claude AI usage limit reached|${stamp}`), new Date(stamp * 1000).toString());
  assert.equal(at('Claude AI usage limit reached|1797000000'), null, 'a stamp in the past is no reset time');
  assert.equal(at('You’ve hit your limit'), null);
});
