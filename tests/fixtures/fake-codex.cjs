'use strict';
// A stand-in for the Codex CLI in tests: same commands and JSON events, no network.
// State lives in CODEX_HOME: auth.json (signed in), login-approve / login-deny,
// exec-reply.txt, exec-delay-ms, exec-fail.txt; each exec is recorded in exec-log.jsonl.
const fs = require('node:fs');
const path = require('node:path');

const home = process.env.CODEX_HOME;
const args = process.argv.slice(2);
const file = name => path.join(home, name);
const read = name => { try { return fs.readFileSync(file(name), 'utf8'); } catch { return null; } };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const out = value => process.stdout.write(`${typeof value === 'string' ? value : JSON.stringify(value)}\n`);

function idToken(email, plan) {
  const part = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'none' })}.${part({ email, 'https://api.openai.com/auth': { chatgpt_plan_type: plan } })}.sig`;
}

async function main() {
  if (!home) { process.stderr.write('CODEX_HOME is not set\n'); process.exit(2); }
  if (args[0] === '--version') { out('codex-cli 0.0.0-fake'); return; }
  if (args[0] === 'login' && args[1] === 'status') {
    if (read('auth.json')) { process.stderr.write('Logged in using ChatGPT\n'); return; }
    process.stderr.write('Not logged in\n'); process.exit(1);
  }
  if (args[0] === 'login') {
    process.stderr.write('Starting local login server on http://localhost:1455.\nIf your browser did not open, navigate to this URL to authenticate:\n\n');
    process.stderr.write('https://auth.openai.com/oauth/authorize?response_type=code&client_id=fake-client&state=fake\n\n');
    for (let i = 0; i < 400; i++) {
      if (read('login-deny') !== null) { process.stderr.write('Error logging in: access denied\n'); process.exit(1); }
      if (read('login-approve') !== null) {
        const email = (read('login-approve') || '').trim() || 'player@example.test';
        fs.writeFileSync(file('auth.json'), JSON.stringify({ tokens: { id_token: idToken(email, 'plus'), access_token: 'x', refresh_token: 'y' } }));
        fs.rmSync(file('login-approve'), { force: true });
        process.stderr.write('Successfully logged in\n');
        return;
      }
      await sleep(50);
    }
    process.exit(1);
  }
  if (args[0] === 'logout') {
    fs.rmSync(file('auth.json'), { force: true });
    process.stderr.write('Successfully logged out\n');
    return;
  }
  if (args[0] === 'app-server') {
    const { createInterface } = require('node:readline');
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method, params } = JSON.parse(line);
      if (method === 'initialize') out({ id, result: {} });
      if (method !== 'model/list') continue;
      const data = params.cursor ? [{ model: 'gpt-6-luna', displayName: 'GPT-6 Luna', defaultReasoningEffort: 'medium', supportedReasoningEfforts: [{ reasoningEffort: 'medium' }] }]
        : [{ model: 'gpt-6.2-sol', displayName: 'GPT-6.2 Sol', isDefault: true, defaultReasoningEffort: 'low', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }, { reasoningEffort: 'ultra' }] },
          { model: 'hidden-model', hidden: true }];
      out({ id, result: { data, nextCursor: params.cursor ? null : 'next' } });
    }
    return;
  }
  if (args[0] === 'exec') {
    let prompt = '';
    for await (const chunk of process.stdin) prompt += chunk;
    const outIndex = args.indexOf('-o');
    fs.appendFileSync(file('exec-log.jsonl'), `${JSON.stringify({ args, prompt, apiKey: Boolean(process.env.OPENAI_API_KEY) })}\n`);
    // An older or newer Codex that cannot read Draft Desk's lighter settings fails before it sends anything.
    if (read('exec-refuse-slim') !== null && args.some(arg => arg.startsWith('model_catalog_json='))) {
      process.stderr.write('Error: failed to parse model_catalog_json path `x` as JSON: invalid type\n');
      process.exit(1);
    }
    out({ type: 'thread.started', thread_id: 'fake-thread' });
    out({ type: 'turn.started' });
    if (!read('auth.json')) {
      out({ type: 'error', message: 'unexpected status 401 Unauthorized: Missing bearer or basic authentication in header, url: https://api.openai.com/v1/responses' });
      out({ type: 'turn.failed', error: { message: 'unexpected status 401 Unauthorized: Missing bearer or basic authentication in header' } });
      process.exit(1);
    }
    if (read('exec-reject-slim') !== null && args.some(arg => arg.startsWith('model_catalog_json='))) {
      out({ type: 'turn.failed', error: { message: 'unexpected status 400 Bad Request: Invalid request' } });
      process.exit(1);
    }
    out({ type: 'item.completed', item: { id: 'item_0', type: 'reasoning', text: 'Weighing the draft' } });
    await sleep(Number(read('exec-delay-ms')) || 30);
    const failure = read('exec-fail.txt');
    if (failure) { out({ type: 'turn.failed', error: { message: failure.trim() } }); process.exit(1); }
    const reply = read('exec-reply.txt') || 'Take a sturdy frontliner.\nPICK: Axe | BACKUPS: Lion, Lina';
    out({ type: 'item.completed', item: { id: 'item_1', type: 'agent_message', text: reply } });
    if (outIndex >= 0) fs.writeFileSync(args[outIndex + 1], reply);
    out({ type: 'turn.completed', usage: { input_tokens: prompt.length, cached_input_tokens: 0, output_tokens: reply.length } });
    return;
  }
  process.stderr.write(`fake codex: unknown command ${args.join(' ')}\n`);
  process.exit(2);
}
main().catch(error => { process.stderr.write(`${error.stack}\n`); process.exit(3); });
