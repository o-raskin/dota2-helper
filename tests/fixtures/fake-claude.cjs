'use strict';
// A stand-in for the Claude Code CLI in tests: same commands and stream-json events, no network.
// State lives in CLAUDE_CONFIG_DIR: auth.json (signed in), login-approve / login-deny,
// ask-reply.txt, ask-delay-ms, ask-fail.txt, ask-limit, ask-401; each ask is recorded in
// ask-log.jsonl and each model list in models-log.jsonl.
const fs = require('node:fs');
const path = require('node:path');
const { createInterface } = require('node:readline');

const home = process.env.CLAUDE_CONFIG_DIR;
const args = process.argv.slice(2);
const file = name => path.join(home, name);
const read = name => { try { return fs.readFileSync(file(name), 'utf8'); } catch { return null; } };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const out = value => process.stdout.write(`${typeof value === 'string' ? value : JSON.stringify(value)}\n`);
const option = name => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : null; };
// Anything that could change the account or the endpoint should have been removed.
const foreignEnv = () => Object.keys(process.env).filter(key => /^(ANTHROPIC_|CLAUDE_CODE_|CLAUDECODE$|CLAUDE_AGENT_SDK)/i.test(key));

const MODELS = [
  { value: 'default', resolvedModel: 'claude-sonnet-5-5', displayName: 'Default (recommended)', description: 'Sonnet 5.5 · Best for everyday tasks',
    supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
  { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus', description: 'Opus 5.5 · Most capable for complex work',
    supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
  { value: 'haiku', resolvedModel: 'claude-haiku-5-5', displayName: 'Haiku', description: 'Haiku 5.5 · Fastest for quick answers',
    supportsEffort: false },
  { value: 'bad model; rm', displayName: 'Unsafe' },
];

function account() {
  try { return JSON.parse(read('auth.json')); } catch { return null; }
}

async function login() {
  const useConsole = args.includes('--console');
  out('Opening browser to sign in…');
  out(`If the browser didn't open, visit: https://${useConsole ? 'platform.claude.com' : 'claude.ai'}/oauth/authorize?code=true&client_id=fake-client&response_type=code&state=fake`);
  out('Paste code here if prompted >');
  let pasted = null;
  const lines = createInterface({ input: process.stdin });
  lines.on('line', line => { pasted = line.trim(); });
  for (let i = 0; i < 400; i++) {
    if (read('login-deny') !== null) { out('Login failed: access denied'); process.exit(1); }
    const approved = read('login-approve');
    if (approved !== null || pasted) {
      if (pasted && !/^good-code/.test(pasted)) { out('OAuth error: Invalid code'); process.exit(1); }
      const email = (approved || '').trim() || 'player@example.test';
      fs.writeFileSync(file('auth.json'), JSON.stringify({ email, method: useConsole ? 'console' : 'claude.ai', plan: useConsole ? null : 'max' }));
      fs.rmSync(file('login-approve'), { force: true });
      out('Login successful.');
      process.exit(0);
    }
    await sleep(50);
  }
  process.exit(1);
}

async function answer(message) {
  const signedIn = account();
  const content = message?.message?.content || [];
  fs.appendFileSync(file('ask-log.jsonl'), `${JSON.stringify({ args, content, foreignEnv: foreignEnv(), autoUpdater: process.env.DISABLE_AUTOUPDATER || null })}\n`);
  const model = { opus: 'claude-opus-5-5', haiku: 'claude-haiku-5-5' }[option('--model')] || option('--model') || 'claude-sonnet-5-5';
  out({ type: 'system', subtype: 'init', session_id: 'fake-session', model, tools: [], mcp_servers: [] });
  if (!signedIn) {
    out({ type: 'assistant', message: { model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text: 'Not logged in · Please run /login' }] } });
    out({ type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login', session_id: 'fake-session' });
    return 1;
  }
  if (read('ask-401') !== null) {
    // Claude Code keeps retrying a refused sign-in for a long while.
    for (let attempt = 1; attempt <= 10; attempt++) {
      out({ type: 'system', subtype: 'api_retry', attempt, max_retries: 10, retry_delay_ms: 500, error_status: 401, error: 'authentication_failed' });
      await sleep(500);
    }
    out({ type: 'result', subtype: 'success', is_error: true, result: 'Failed to authenticate. API Error: 401', session_id: 'fake-session' });
    return 1;
  }
  out({ type: 'stream_event', event: { type: 'message_start', message: { model } } });
  out({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } } });
  if (read('ask-limit') !== null) {
    const resetsAt = Math.floor(Date.now() / 1000) + 2 * 3600;
    out({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt, rateLimitType: 'five_hour' } });
    out({ type: 'assistant', message: { model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text: 'You’ve hit your limit · resets 7pm' }] } });
    out({ type: 'result', subtype: 'success', is_error: true, api_error_status: 429, result: 'You’ve hit your limit · resets 7pm', session_id: 'fake-session' });
    return 1;
  }
  await sleep(Number(read('ask-delay-ms')) || 30);
  const failure = read('ask-fail.txt');
  if (failure) {
    out({ type: 'result', subtype: 'success', is_error: true, result: failure.trim(), session_id: 'fake-session' });
    return 1;
  }
  const reply = read('ask-reply.txt') || 'Take a sturdy frontliner.\nPICK: Axe | BACKUPS: Lion, Lina';
  out({ type: 'stream_event', event: { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } } });
  for (let at = 0; at < reply.length; at += 12) {
    out({ type: 'stream_event', event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: reply.slice(at, at + 12) } } });
    await sleep(5);
  }
  out({ type: 'assistant', message: { model, role: 'assistant', content: [{ type: 'text', text: reply }] } });
  const prompt = content.filter(block => block?.type === 'text').map(block => block.text).join('');
  out({ type: 'result', subtype: 'success', is_error: false, result: reply, session_id: 'fake-session',
    usage: { input_tokens: prompt.length, output_tokens: reply.length } });
  return 0;
}

async function stream() {
  let code = 0;
  for await (const line of createInterface({ input: process.stdin })) {
    let message;
    try { message = JSON.parse(line); } catch { continue; }
    if (message.type === 'control_request' && message.request?.subtype === 'initialize') {
      fs.appendFileSync(file('models-log.jsonl'), `${JSON.stringify({ args })}\n`);
      const who = account();
      out({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response: {
        commands: [], models: MODELS, account: who ? { email: who.email, subscriptionType: who.plan ? `Claude ${who.plan[0].toUpperCase()}${who.plan.slice(1)}` : undefined,
          organization: 'Fake Org', apiProvider: 'firstParty' } : {} } } });
    } else if (message.type === 'user') {
      code = Math.max(code, await answer(message));
    }
  }
  process.exit(code);
}

async function main() {
  if (!home) { process.stderr.write('CLAUDE_CONFIG_DIR is not set\n'); process.exit(2); }
  if (args[0] === '--version') { out('2.1.999 (Claude Code)'); return; }
  if (args[0] === 'auth' && args[1] === 'status') {
    const who = account();
    out(who ? { loggedIn: true, authMethod: who.method, apiProvider: 'firstParty', email: who.email, orgName: 'Fake Org', subscriptionType: who.plan }
      : { loggedIn: false, authMethod: 'none', apiProvider: 'firstParty' });
    process.exit(who ? 0 : 1);
  }
  if (args[0] === 'auth' && args[1] === 'login') { await login(); return; }
  if (args[0] === 'auth' && args[1] === 'logout') {
    fs.rmSync(file('auth.json'), { force: true });
    out('Successfully logged out from your Anthropic account.');
    return;
  }
  if (args.includes('-p') && option('--input-format') === 'stream-json') { await stream(); return; }
  process.stderr.write(`fake claude: unknown command ${args.join(' ')}\n`);
  process.exit(2);
}
main().catch(error => { process.stderr.write(`${error.stack}\n`); process.exit(3); });
