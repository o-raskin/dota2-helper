'use strict';

/**
 * ChatGPT through the official Codex CLI, signed in with your ChatGPT account.
 *
 * Draft Desk keeps its own Codex profile (CODEX_HOME inside its data folder),
 * so signing in or out here never touches the Codex app's own sign-in. Every
 * ask runs `codex exec` in the background with no window: read-only sandbox,
 * an empty working folder, no saved session, no user config, rules or MCP
 * servers, web search off. The brief goes in on stdin; the answer comes back
 * as JSON events and the last agent message.
 *
 * Codex is a coding agent: by default each request carries its workspace
 * prompt and agent tools (about 15k input tokens). A draft question needs none
 * of them, so asks replace the prompt with a short one and switch the tools
 * off (about 2k tokens): a faster answer and far less of the plan's usage.
 */
const { spawn, execFile } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { createInterface } = require('node:readline');

const AUTH_URL = /https:\/\/auth\.openai\.com\/[^\s"'<>]+/;
const LOCAL_CREDENTIALS = ['-c', 'cli_auth_credentials_store="file"'];
const EFFORTS = new Set(['low', 'medium', 'high']);
const MODEL = /^[\w.:-]{1,64}$/;
const LOGIN_TIMEOUT_MS = 10 * 60 * 1000;
// Agent features that add tools or instructions to every request. Set through -c so a
// feature a later Codex version drops is ignored (--disable would refuse to start).
const SLIM_FEATURES = ['code_mode_host', 'multi_agent', 'shell_tool', 'unified_exec', 'view_image', 'apps', 'plugins',
  'image_generation', 'browser_use', 'computer_use', 'goals', 'sleep_tool', 'tool_suggest', 'hooks'];
const SLIM_SETTINGS = ['include_permissions_instructions', 'include_environment_context', 'include_apps_instructions',
  'include_skills_usage_instructions', 'include_plugin_usage_instructions', 'include_apps_usage_instructions',
  'include_collaboration_mode_instructions'];
// Model catalog fields that attach code mode, sub-agents, file patching and search to a request.
const AGENT_FIELDS = ['tool_mode', 'multi_agent_version', 'multi_agent_reasoning_effort', 'apply_patch_tool_type', 'web_search_tool_type'];
const ASK_INSTRUCTIONS = 'You are the drafting assistant inside Draft Desk, a Dota 2 pick helper. Answer from the message alone. You have no tools: never try to run commands, read files or browse. Give a detailed analysis for a completed match review. For live drafts be concise and end with the exact reply line the message asks for.\n';
// Plain asks after this many lighter asks in a row failed where a plain retry worked.
const SLIM_STRIKES = 2;

function isFile(file) {
  try { return fs.statSync(file).isFile(); } catch { return false; }
}

/** Kill a process and everything it started (codex may start helpers). */
function killTree(child) {
  if (!child || child.exitCode !== null || child.killed) return;
  const terminateChild = () => {
    if (child.exitCode === null && !child.killed) {
      try { child.kill('SIGTERM'); } catch {}
    }
  };
  if (process.platform === 'win32' && child.pid) {
    // A restricted Windows session may deny taskkill. Do not keep the
    // advice queue waiting for a timed-out CLI to finish on its own.
    execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 350 },
      error => { if (error) terminateChild(); });
  } else {
    terminateChild();
  }
}

/** Run a short command and collect its output; never throws. */
function runCapture(command, args, { env, cwd, input = '', timeoutMs = 20000 } = {}) {
  return new Promise(resolve => {
    let child;
    try { child = spawn(command, args, { env, cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }); }
    catch (error) { resolve({ code: null, error, stdout: '', stderr: '' }); return; }
    let stdout = '', stderr = '';
    const timer = setTimeout(() => killTree(child), timeoutMs);
    timer.unref?.();
    child.stdout.on('data', chunk => { stdout = (stdout + chunk).slice(-200000); });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-200000); });
    child.on('error', error => { clearTimeout(timer); resolve({ code: null, error, stdout, stderr }); });
    child.on('close', code => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

/**
 * Where codex lives: DRAFTDESK_CODEX, PATH, an npm install, or the Codex app
 * from the Microsoft Store (its folder name changes with every update, so it
 * is looked up again whenever the cached path disappears).
 */
async function findCodex({ env = process.env, platform = process.platform, run = runCapture } = {}) {
  const exe = platform === 'win32' ? 'codex.exe' : 'codex';
  if (env.DRAFTDESK_CODEX && isFile(env.DRAFTDESK_CODEX)) return { command: env.DRAFTDESK_CODEX, source: 'DRAFTDESK_CODEX' };
  for (const dir of String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean)) {
    // Store execution aliases are zero-byte reparse points; skip that folder.
    if (/[\\/]WindowsApps[\\/]?$/i.test(dir)) continue;
    const file = path.join(dir, exe);
    if (isFile(file)) return { command: file, source: 'PATH' };
  }
  if (platform === 'win32') {
    const appData = env.APPDATA || '';
    for (const file of [
      path.join(appData, 'npm', 'node_modules', '@openai', 'codex', 'vendor', 'x86_64-pc-windows-msvc', 'codex', 'codex.exe'),
      path.join(appData, 'npm', 'node_modules', '@openai', 'codex', 'node_modules', '@openai', 'codex-win32-x64', 'vendor', 'x86_64-pc-windows-msvc', 'codex', 'codex.exe'),
    ]) if (appData && isFile(file)) return { command: file, source: 'npm' };
    const result = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "(Get-AppxPackage -Name 'OpenAI.Codex' | Sort-Object Version -Descending | Select-Object -First 1).InstallLocation"], { env, timeoutMs: 15000 });
    const location = String(result.stdout || '').trim().split(/\r?\n/).pop()?.trim();
    const file = location ? path.join(location, 'app', 'resources', 'codex.exe') : '';
    if (file && isFile(file)) return { command: file, source: 'Codex app' };
  }
  return null;
}

/** The signed-in account from Codex's saved ID token: email and plan, read locally. */
function readAccount(home) {
  try {
    const file = path.join(home, 'auth.json');
    if (fs.statSync(file).size > 1024 * 1024) return null;
    const auth = JSON.parse(fs.readFileSync(file, 'utf8'));
    const token = auth?.tokens?.id_token;
    if (typeof token !== 'string' || token.split('.').length < 2) return auth?.OPENAI_API_KEY ? { method: 'api-key' } : null;
    const claims = JSON.parse(Buffer.from(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    const text = value => typeof value === 'string' && value.length <= 200 ? value : null;
    const openai = claims?.['https://api.openai.com/auth'] || {};
    return { method: 'chatgpt', email: text(claims?.email), plan: text(openai.chatgpt_plan_type) };
  } catch { return null; }
}

/** One line from a codex error, without request ids or URLs. */
function shortError(text) {
  const line = String(text || '').split(/\r?\n/).map(value => value.trim())
    .filter(value => value && !/^WARNING:|^\d{4}-\d\d-\d\dT.*\b(ERROR|WARN|INFO)\b/.test(value)).pop() || '';
  return line.replace(/,?\s*(url|cf-ray|request id):\s*\S+/gi, '').replace(/^Error:\s*/i, '').slice(0, 300);
}
function isAuthError(text) {
  return /401|unauthorized|not logged in|log ?in again|refresh token|token (is )?(expired|invalid)/i.test(String(text || ''));
}
function isLimitError(text) {
  return /usage limit|hit your limit|quota (was )?exceeded|insufficient_quota/i.test(String(text || ''));
}
/**
 * When a usage limit resets, from "… try again at 7:01 PM." (local time), "… try again
 * in 3 hours" or "… try again at Dec 14th, 2026 3:22 PM". Null when the text names no time.
 */
function limitResetAt(text, now = new Date()) {
  const message = String(text || '');
  const span = /try again in (\d+)\s*(minute|hour|day)s?/i.exec(message);
  if (span) return new Date(now.getTime() + Number(span[1]) * { minute: 60e3, hour: 3600e3, day: 86400e3 }[span[2].toLowerCase()]);
  const at = /try again (?:at|on|after) ([^.\n]+?)\s*(?:\.(?:\s|$)|$)/i.exec(message);
  if (!at) return null;
  const when = at[1].replace(/(\d)(st|nd|rd|th)\b/gi, '$1').trim();
  const clock = /^(\d{1,2}):(\d{2})\s*([ap]\.?m\.?)?$/i.exec(when);
  if (clock) {
    let hours = Number(clock[1]) % (clock[3] ? 12 : 24);
    if (clock[3] && /^p/i.test(clock[3])) hours += 12;
    const reset = new Date(now);
    reset.setHours(hours, Number(clock[2]), 0, 0);
    if (reset <= now) reset.setDate(reset.getDate() + 1);
    return reset;
  }
  const parsed = Date.parse(when.replace(/\s+at\s+/i, ' '));
  return Number.isFinite(parsed) && parsed > now.getTime() - 60e3 ? new Date(parsed) : null;
}

/** Ask the official Codex catalog for the models shown to this signed-in account. */
function queryModels(command, args, options, version) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const lines = createInterface({ input: child.stdout });
    const models = new Map();
    let settled = false, cursor = null;
    const timer = setTimeout(() => finish(new Error('The Codex model list took too long to load.')), 12000);
    timer.unref?.();
    function finish(error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      lines.close();
      child.stdin.end();
      if (error) { killTree(child); reject(error); }
      else resolve([...models.values()]);
    }
    const send = message => child.stdin.write(`${JSON.stringify(message)}\n`);
    const page = () => send({ id: 2, method: 'model/list', params: { limit: 50, includeHidden: false, cursor } });
    child.stderr.resume();
    child.stdin.on('error', finish);
    child.on('error', finish);
    child.on('close', () => finish(new Error('Codex closed before returning its model list.')));
    lines.on('line', line => {
      let message;
      try { message = JSON.parse(line); } catch { return; }
      if (![1, 2].includes(message?.id)) return;
      if (message.error) { finish(new Error('Codex could not list models for this account.')); return; }
      if (message.id === 1) { send({ method: 'initialized' }); page(); return; }
      if (!Array.isArray(message.result?.data)) { finish(new Error('Codex returned an invalid model list.')); return; }
      for (const row of message.result.data) {
        if (!row || row.hidden || !MODEL.test(row.model || '') || models.size >= 100) continue;
        const efforts = Array.isArray(row.supportedReasoningEfforts) ? [...new Set(row.supportedReasoningEfforts
          .map(value => value?.reasoningEffort).filter(value => EFFORTS.has(value)))] : [];
        models.set(row.model, { id: row.model,
          name: typeof row.displayName === 'string' && row.displayName.trim() ? row.displayName.slice(0, 85) : row.model,
          isDefault: row.isDefault === true, efforts,
          defaultEffort: efforts.includes(row.defaultReasoningEffort) ? row.defaultReasoningEffort : efforts[0] || null });
      }
      const next = message.result.nextCursor;
      if (typeof next !== 'string' || !next || next === cursor || models.size >= 100) { finish(); return; }
      cursor = next;
      page();
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'draft_desk', title: 'Draft Desk', version } } });
  });
}

/**
 * home: Draft Desk's own CODEX_HOME. workDir: an empty folder codex runs in.
 * locate(): { command, prefix?: string[], env?: object } or null (tests inject a fake).
 * onChange(): called whenever account or ask state changes.
 */
function createCodexCli({ home, workDir, locate = findCodex, onChange = () => {}, env = process.env,
  askTimeoutMs = 150000, loginTimeoutMs = LOGIN_TIMEOUT_MS } = {}) {
  if (!home || !workDir) throw new TypeError('Codex needs a profile folder and a working folder.');
  let located = null, locating = null, version = null;
  let account = { checked: false, available: null, signedIn: false, method: null, email: null, plan: null, error: null };
  let login = { status: 'idle', url: null, message: null };
  let loginAttempt = null;
  let active = null;
  // Off for this run of the app once the lighter settings are refused (see ask).
  let slimOff = false, slimStrikes = 0, slimCatalog = null;

  const changed = () => { try { onChange(); } catch {} };
  function childEnv(extra = {}) {
    const next = { ...env, ...extra, CODEX_HOME: home };
    // The ChatGPT sign-in is the only credential: never fall back to an API key.
    delete next.OPENAI_API_KEY; delete next.CODEX_API_KEY;
    if (!extra.ELECTRON_RUN_AS_NODE) delete next.ELECTRON_RUN_AS_NODE;
    return next;
  }
  async function find(force = false) {
    if (!force && located && (located.prefix?.length || isFile(located.command))) return located;
    if (!locating) {
      locating = Promise.resolve(locate()).then(found => {
        located = found && typeof found.command === 'string' ? { prefix: [], env: {}, ...found } : null;
        return located;
      }).catch(() => (located = null)).finally(() => { locating = null; });
    }
    return locating;
  }
  async function command(args, options = {}) {
    const found = await find();
    if (!found) return null;
    let result = await runCapture(found.command, [...found.prefix, ...args], { env: childEnv(found.env), cwd: workDir, ...options });
    if (result.error?.code === 'ENOENT') {
      const again = await find(true);
      if (again) result = await runCapture(again.command, [...again.prefix, ...args], { env: childEnv(again.env), cwd: workDir, ...options });
    }
    return result;
  }
  function ensureDirs() {
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(workDir, { recursive: true });
  }
  const tomlPath = file => JSON.stringify(file.replace(/\\/g, '/'));
  function writeIfChanged(file, contents) {
    try { if (fs.readFileSync(file, 'utf8') === contents) return true; } catch {}
    try { fs.writeFileSync(file, contents); return true; } catch { return false; }
  }
  /** Codex's own model list for this account, minus the fields that attach its agent tools. */
  function catalogFile() {
    const source = path.join(home, 'models_cache.json');
    let stamp;
    try { stamp = fs.statSync(source).mtimeMs; } catch { return null; }
    if (slimCatalog?.stamp === stamp) return slimCatalog.file;
    let models;
    try { models = JSON.parse(fs.readFileSync(source, 'utf8')).models; } catch { return null; }
    if (!Array.isArray(models)) return null;
    const rows = models.filter(row => row && typeof row === 'object' && typeof row.slug === 'string').map(row => {
      const copy = { ...row, experimental_supported_tools: [], supports_search_tool: false };
      for (const key of AGENT_FIELDS) delete copy[key];
      return copy;
    });
    if (!rows.length) return null;
    const file = path.join(home, 'draft-desk-models.json');
    if (!writeIfChanged(file, JSON.stringify({ models: rows }))) return null;
    slimCatalog = { stamp, file };
    return file;
  }
  /** Settings that leave a request with just the short prompt and the brief. */
  function slimArgs() {
    if (slimOff) return [];
    const args = [];
    for (const name of SLIM_FEATURES) args.push('-c', `features.${name}=false`);
    for (const name of SLIM_SETTINGS) args.push('-c', `${name}=false`);
    args.push('-c', 'skills.bundled.enabled=false');
    const instructions = path.join(home, 'draft-desk-instructions.md');
    if (writeIfChanged(instructions, ASK_INSTRUCTIONS)) args.push('-c', `model_instructions_file=${tomlPath(instructions)}`);
    const catalog = catalogFile();
    if (catalog) args.push('-c', `model_catalog_json=${tomlPath(catalog)}`);
    return args;
  }

  async function refresh() {
    ensureDirs();
    const found = await find();
    if (!found) {
      account = { checked: true, available: false, signedIn: false, method: null, email: null, plan: null,
        error: 'Codex CLI was not found. Install the Codex app (Microsoft Store) or the Codex CLI, then check again.' };
      changed();
      return status();
    }
    if (!version) {
      const result = await command(['--version'], { timeoutMs: 10000 });
      version = /codex[-\w]*\s+([\w.+-]+)/i.exec(result?.stdout || '')?.[1] || null;
    }
    const result = await command(['login', 'status', ...LOCAL_CREDENTIALS], { timeoutMs: 20000 });
    const text = `${result?.stdout || ''}\n${result?.stderr || ''}`;
    const signedIn = result?.code === 0 && /logged in/i.test(text) && !/not logged in/i.test(text);
    const saved = signedIn ? readAccount(home) : null;
    account = { checked: true, available: true, signedIn,
      method: signedIn ? (/api key/i.test(text) ? 'api-key' : saved?.method || 'chatgpt') : null,
      email: saved?.email || null, plan: saved?.plan || null,
      error: result?.error ? `Codex CLI could not start: ${result.error.message}` : null };
    changed();
    return status();
  }

  async function listModels() {
    if (!account.checked) await refresh();
    if (!account.signedIn || account.method !== 'chatgpt' || loginAttempt) throw new Error('Sign in with ChatGPT to load the model list.');
    const found = await find();
    if (!found) throw new Error('Codex CLI was not found.');
    const args = [...found.prefix, 'app-server', '--listen', 'stdio://', ...LOCAL_CREDENTIALS];
    return queryModels(found.command, args, { env: childEnv(found.env), cwd: workDir }, require('../package.json').version);
  }

  async function signIn() {
    if (loginAttempt) return status();
    ensureDirs();
    const found = await find();
    if (!found) { await refresh(); throw new Error(account.error); }
    if (loginAttempt) return status();
    login = { status: 'waiting', url: null, message: 'Opening the ChatGPT sign-in page in your browser…' };
    changed();
    let output = '';
    const child = spawn(found.command, [...found.prefix, 'login', ...LOCAL_CREDENTIALS], { env: childEnv(found.env), cwd: workDir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const attempt = { child };
    loginAttempt = attempt;
    const timer = setTimeout(() => {
      if (loginAttempt !== attempt) return;
      loginAttempt = null;
      killTree(child);
      login = { status: 'error', url: null, message: 'Sign-in timed out. Try again.' };
      changed();
    }, loginTimeoutMs);
    attempt.timer = timer;
    timer.unref?.();
    const read = chunk => {
      if (loginAttempt !== attempt) return;
      output = (output + chunk).slice(-20000);
      const url = AUTH_URL.exec(output)?.[0];
      if (url && url !== login.url) {
        login = { status: 'waiting', url, message: 'Finish signing in on the ChatGPT page in your browser. Draft Desk picks it up by itself.' };
        changed();
      }
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.on('error', error => {
      if (loginAttempt !== attempt) return;
      clearTimeout(timer);
      loginAttempt = null;
      login = { status: 'error', url: null, message: `Codex CLI could not start: ${error.message}` };
      changed();
    });
    child.on('close', async code => {
      clearTimeout(timer);
      if (loginAttempt !== attempt) return;
      loginAttempt = null;
      if (code === 0) login = { status: 'idle', url: null, message: null };
      else login = { status: 'error', url: null, message: shortError(output) || 'Sign-in did not finish.' };
      await refresh().catch(() => {});
    });
    return status();
  }
  function cancelSignIn() {
    if (!loginAttempt) return status();
    const { child, timer } = loginAttempt;
    loginAttempt = null;
    clearTimeout(timer);
    killTree(child);
    login = { status: 'idle', url: null, message: null };
    changed();
    return status();
  }
  async function signOut() {
    account = { ...account, signedIn: false, method: null, email: null, plan: null };
    cancelSignIn();
    cancel('Signed out.');
    changed();
    const result = await command(['logout', ...LOCAL_CREDENTIALS], { timeoutMs: 20000 });
    if (result && result.code !== 0 && !/not logged in/i.test(`${result.stdout}${result.stderr}`)) {
      await refresh();
      throw new Error(shortError(`${result.stdout}\n${result.stderr}`) || 'Codex could not sign out.');
    }
    return refresh();
  }

  /** Stop the running ask, if any. */
  function cancel(reason = 'Cancelled.') {
    if (!active) return false;
    const run = active;
    active = null;
    run.cancelled = reason;
    killTree(run.child);
    changed();
    return true;
  }

  /**
   * Ask once. A newer ask replaces a running one. onEvent({ stage, text? })
   * reports progress: started, thinking, answering, done, failed.
   */
  async function ask({ prompt, model = '', effort = 'medium', image = null, onEvent = () => {}, timeoutMs } = {}, plain = false,
    deadline = Date.now() + (Number.isFinite(timeoutMs) ? Math.min(askTimeoutMs, Math.max(1, timeoutMs)) : askTimeoutMs)) {
    if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('Nothing to ask.');
    if (loginAttempt) throw new Error('Finish signing in to ChatGPT first.');
    ensureDirs();
    cancel('Replaced by a newer ask.');
    const run = { id: crypto.randomUUID(), child: null, cancelled: null };
    active = run;
    const found = await find();
    if (run.cancelled || active !== run) throw Object.assign(new Error(run.cancelled || 'Replaced by a newer ask.'), { cancelled: true });
    if (!found) { active = null; await refresh(); throw new Error(account.error); }
    if (Date.now() >= deadline) { active = null; throw new Error('ChatGPT took too long to answer.'); }
    const { id } = run;
    const outFile = path.join(workDir, `answer-${id}.txt`);
    const slim = plain ? [] : slimArgs();
    const args = [...found.prefix, 'exec', '--json', '--color', 'never', '--ephemeral', '--skip-git-repo-check',
      '--ignore-user-config', '--ignore-rules', '--sandbox', 'read-only', '-C', workDir, '-o', outFile,
      ...LOCAL_CREDENTIALS, '-c', 'approval_policy="never"', '-c', 'web_search="disabled"', ...slim];
    if (MODEL.test(String(model || ''))) args.push('-m', model);
    if (EFFORTS.has(effort)) args.push('-c', `model_reasoning_effort="${effort}"`);
    if (image && isFile(image)) args.push('-i', image);
    args.push('--', '-');
    let child;
    try { child = spawn(found.command, args, { env: childEnv(found.env), cwd: workDir, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }); }
    catch (error) { active = null; throw error; }
    run.child = child;
    changed();
    const report = event => { try { onEvent({ id, ...event }); } catch {} };
    report({ stage: 'started' });
    return new Promise((resolve, reject) => {
      let buffer = '', stderr = '', answer = '', failure = '', usage = null, settled = false, started = false;
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (active === run) active = null;
        try { fs.rmSync(outFile, { force: true }); } catch {}
        changed();
        if (error) { report({ stage: 'failed', error: error.message, cancelled: !!error.cancelled }); reject(error); }
        else { report({ stage: 'done', text: value.text }); resolve(value); }
      };
      const timer = setTimeout(() => { run.cancelled = run.cancelled || 'ChatGPT took too long to answer.'; killTree(child); }, Math.max(1, deadline - Date.now()));
      timer.unref?.();
      const line = raw => {
        let event;
        try { event = JSON.parse(raw); } catch { return; }
        const item = event?.item || {};
        if (event.type === 'thread.started') started = true;
        if (event.type === 'turn.started') report({ stage: 'thinking' });
        else if (item.type === 'reasoning') report({ stage: 'thinking' });
        else if (item.type === 'agent_message' && typeof item.text === 'string') {
          answer = item.text;
          report({ stage: event.type === 'item.completed' ? 'answering' : 'thinking', text: answer });
        } else if (event.type === 'turn.failed') failure = event.error?.message || 'ChatGPT could not answer.';
        else if (event.type === 'error' && !/^Reconnecting\b/i.test(event.message || '')) failure = event.message || failure;
        else if (event.type === 'turn.completed') usage = event.usage || null;
      };
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', chunk => {
        buffer += chunk;
        let index;
        while ((index = buffer.indexOf('\n')) >= 0) { line(buffer.slice(0, index).trim()); buffer = buffer.slice(index + 1); }
        if (buffer.length > 4 * 1024 * 1024) buffer = '';
      });
      child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-20000); });
      child.on('error', error => finish(Object.assign(new Error(`Codex CLI could not start: ${error.message}`), { code: error.code })));
      child.on('close', async code => {
        if (buffer.trim()) line(buffer.trim());
        let text = answer;
        try { const saved = await fs.promises.readFile(outFile, 'utf8'); if (saved.trim()) text = saved; } catch {}
        if (run.cancelled) { finish(Object.assign(new Error(run.cancelled), { cancelled: true })); return; }
        if (code === 0 && text.trim()) {
          if (slim.length) slimStrikes = 0;
          finish(null, { id, text: text.trim().slice(0, 20000), usage });
          return;
        }
        const message = failure || shortError(stderr) || `Codex stopped (exit ${code}).`;
        // A lighter ask that failed without an answer (and not for the account) is asked again the
        // usual way. Refused before sending: this Codex version can't use the settings, so stop using
        // them. Failed after sending: count it, and stop after repeated failures a plain ask fixed.
        if (slim.length && !answer.trim() && !isAuthError(message) && !isLimitError(message)) {
          if (!started) slimOff = true;
          settled = true;
          clearTimeout(timer);
          if (active === run) active = null;
          try { fs.rmSync(outFile, { force: true }); } catch {}
          ask({ prompt, model, effort, image, onEvent }, true, deadline).then(result => {
            if (started && ++slimStrikes >= SLIM_STRIKES) slimOff = true;
            resolve(result);
          }, reject);
          return;
        }
        const limit = isLimitError(message);
        const error = new Error(isAuthError(message) && !limit ? 'ChatGPT sign-in has expired or is missing. Sign in again in Settings.' : message);
        error.auth = isAuthError(message) && !limit;
        if (limit) { error.limit = true; error.resetAt = limitResetAt(message)?.toISOString() || null; }
        // Show the account as signed out before the error reaches the app.
        if (error.auth) await refresh().catch(() => {});
        finish(error);
      });
      child.stdin.on('error', () => {});
      child.stdin.end(prompt);
    });
  }

  function status() {
    return { ...account, version, source: located?.source || null, login: { ...login }, asking: Boolean(active), slim: !slimOff };
  }
  function close() { cancelSignIn(); cancel('Draft Desk closed.'); }

  return { refresh, signIn, cancelSignIn, signOut, listModels, ask, cancel, status, close };
}

module.exports = { createCodexCli, findCodex, readAccount, shortError, isAuthError, isLimitError, limitResetAt, AUTH_URL,
  // Shared with the Claude Code client.
  ASK_INSTRUCTIONS, killTree, runCapture, isFile };
