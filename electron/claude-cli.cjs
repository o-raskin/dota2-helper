'use strict';

/**
 * Claude through the official Claude Code CLI, signed in with your Claude account
 * (a Pro or Max plan, or an Anthropic Console account).
 *
 * Draft Desk keeps its own Claude Code profile (CLAUDE_CONFIG_DIR inside its data
 * folder), so signing in or out here never touches the sign-in of Claude Code or the
 * Claude app. Every ask runs `claude -p` in the background with no window: no tools,
 * Draft Desk's short instructions in place of Claude Code's agent prompt, no settings
 * files, MCP servers, slash commands or saved session, and a fixed session name (an
 * unnamed session spends two more model requests on naming itself). The brief and an
 * optional Dota screenshot go in as one stream-json message; the answer streams back.
 */
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { ASK_INSTRUCTIONS, killTree, runCapture, isFile, limitResetAt } = require('./codex-cli.cjs');

// The sign-in page Claude Code prints: claude.ai for a Claude plan, platform.claude.com for Console.
const AUTH_URL = /https:\/\/(?:[\w-]+\.)*(?:claude\.ai|claude\.com|anthropic\.com)\/[^\s"'<>]*oauth\/authorize[^\s"'<>]*/i;
const AUTH_ORIGIN = /^https:\/\/(?:[\w-]+\.)*(?:claude\.ai|claude\.com|anthropic\.com)\//i;
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
// Model names and aliases such as claude-opus-5-5, opus or sonnet[1m].
const MODEL = /^[\w.:[\]-]{1,64}$/;
// The code the sign-in page shows when the browser cannot reach Claude Code by itself.
const CODE = /^[\w.~#%+/=-]{8,4096}$/;
const LOGIN_TIMEOUT_MS = 10 * 60 * 1000;
const SESSION_NAME = 'Draft Desk';
// No tools, settings files, MCP servers, slash commands or saved session.
const LEAN_ARGS = ['--tools', '', '--setting-sources', '', '--strict-mcp-config', '--no-session-persistence', '--disable-slash-commands'];
const STREAM_ARGS = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'];
// Environment a Claude Code session or the shell may carry that would change the account,
// the endpoint or the provider. Draft Desk's own sign-in is the only credential.
const FOREIGN_ENV = /^(?:ANTHROPIC_|CLAUDE_CODE_|CLAUDECODE$|CLAUDE_AGENT_SDK|AWS_BEARER_TOKEN_BEDROCK$)/i;
const KEEP_ENV = new Set(['CLAUDE_CODE_GIT_BASH_PATH']);
const PREVIEW_MS = 250;

function versionParts(name) {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(name);
  return match ? match.slice(1).map(Number) : null;
}
function newerFirst(a, b) {
  for (let i = 0; i < 3; i++) if (a.parts[i] !== b.parts[i]) return b.parts[i] - a.parts[i];
  return 0;
}
function children(dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name); }
  catch { return []; }
}
/** The newest copy of Claude Code that the Claude app keeps: claude-code/<version>[/<build>]/claude.exe. */
function newestBundled(roots, exe) {
  const found = [];
  for (const root of roots.filter(Boolean)) {
    const homes = [path.join(root, 'claude-code'), ...children(root).map(name => path.join(root, name, 'claude-code'))];
    for (const dir of homes) {
      for (const name of children(dir)) {
        const parts = versionParts(name);
        if (!parts) continue;
        const versionDir = path.join(dir, name);
        for (const file of [path.join(versionDir, exe), ...children(versionDir).map(build => path.join(versionDir, build, exe))]) {
          if (isFile(file)) { found.push({ file, parts }); break; }
        }
      }
    }
  }
  return found.sort(newerFirst)[0]?.file || null;
}

/**
 * Where claude lives: DRAFTDESK_CLAUDE, PATH, the native installer's ~/.local/bin, an npm
 * install, or the copy the Claude app keeps (its folder changes with every update, so it
 * is looked up again whenever the cached path disappears).
 */
async function findClaude({ env = process.env, platform = process.platform } = {}) {
  const exe = platform === 'win32' ? 'claude.exe' : 'claude';
  if (env.DRAFTDESK_CLAUDE && isFile(env.DRAFTDESK_CLAUDE)) return { command: env.DRAFTDESK_CLAUDE, source: 'DRAFTDESK_CLAUDE' };
  for (const dir of String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean)) {
    // Store execution aliases are zero-byte reparse points; skip that folder.
    if (/[\\/]WindowsApps[\\/]?$/i.test(dir)) continue;
    const file = path.join(dir, exe);
    if (isFile(file)) return { command: file, source: 'PATH' };
  }
  const home = env.USERPROFILE || env.HOME || os.homedir();
  const native = home && path.join(home, '.local', 'bin', exe);
  if (native && isFile(native)) return { command: native, source: 'Claude Code' };
  if (platform === 'win32') {
    const appData = env.APPDATA || '';
    for (const file of [
      path.join(appData, 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', exe),
      path.join(appData, 'npm', 'node_modules', '@anthropic-ai', 'claude-code', exe),
    ]) if (appData && isFile(file)) return { command: file, source: 'npm' };
    const bundled = newestBundled([env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Claude-Data'), appData && path.join(appData, 'Claude')], exe);
    if (bundled) return { command: bundled, source: 'Claude app' };
  }
  return null;
}

const text = (value, limit = 200) => typeof value === 'string' && value.trim() && value.length <= limit ? value.trim() : null;
/**
 * One name for the plan: `auth status` says "pro" and the model list says "Claude Pro"
 * for the same account, so a bare id becomes "Claude Pro".
 */
function planName(value) {
  const plan = text(value, 40);
  if (!plan || /[A-Z]/.test(plan)) return plan;
  const words = plan.replace(/^claude[\s_-]*/, '').split(/[\s_-]+/).filter(Boolean).map(word => word[0].toUpperCase() + word.slice(1));
  return words.length ? `Claude ${words.join(' ')}` : null;
}
/** `claude auth status --json`: { signedIn, method, email, plan, org } or null when unreadable. */
function parseStatus(output) {
  let data = null;
  const raw = String(output || '').trim();
  try { data = JSON.parse(raw); } catch {
    const block = /\{[\s\S]*\}/.exec(raw);
    if (block) try { data = JSON.parse(block[0]); } catch {}
  }
  if (!data || typeof data !== 'object' || typeof data.loggedIn !== 'boolean') return null;
  const how = String(data.authMethod || '').toLowerCase();
  const method = !data.loggedIn ? null : /console/.test(how) ? 'console' : /api.?key/.test(how) ? 'api-key'
    : /claude|oauth|subscription/.test(how) || !how ? 'claude' : how.slice(0, 40);
  const organization = data.organization && typeof data.organization === 'object' ? data.organization.name : data.organization;
  return { signedIn: data.loggedIn, method, email: text(data.email || data.emailAddress || data.account?.email),
    plan: planName(data.subscriptionType || data.subscription || data.plan), org: text(data.orgName || data.organizationName || organization) };
}

/** One line from Claude Code's output, without URLs and request ids. */
function shortError(output) {
  const line = String(output || '').split(/\r?\n/).map(value => value.trim())
    .filter(value => value && !/^(Paste code|If the browser|Opening browser|https?:\/\/)/i.test(value)).pop() || '';
  return line.replace(/,?\s*(request[_ ]id|url):\s*\S+/gi, '').replace(/^(Error|API Error):\s*/i, '').slice(0, 300);
}
function isAuthError(message) {
  return /not logged in|please run \/login|invalid api key|authentication[_ ]?(?:failed|error)|oauth token|token (?:has )?(?:expired|been revoked|revoked)|\b401\b|unauthori[sz]ed/i.test(String(message || ''));
}
function isLimitError(message) {
  return /hit your (?:[\w-]+ )?limit|usage limit|rate.?limit|limit reached|out of (?:usage )?credits|spend limit|\b429\b/i.test(String(message || ''));
}
/**
 * When a Claude limit resets: the rejected rate-limit event's time, an old-style
 * "…|1734567890" stamp, or text such as "resets 7pm (Europe/Berlin)" or "resets Dec 19, 3:30pm".
 */
function claudeResetAt(info, message, now = new Date()) {
  const stamp = Number(info?.resetsAt ?? info?.resets_at);
  if (Number.isFinite(stamp) && stamp > 0) {
    const ms = stamp < 1e12 ? stamp * 1000 : stamp;
    if (ms > now.getTime() - 60e3) return new Date(ms);
  }
  const value = String(message || '');
  const epoch = /\|(\d{10,13})\b/.exec(value);
  if (epoch) {
    const ms = Number(epoch[1]) * (epoch[1].length === 10 ? 1000 : 1);
    if (ms > now.getTime() - 60e3) return new Date(ms);
  }
  const resets = /\bresets?\s+(?:at\s+|on\s+)?([^()·|\n]+?)\s*(?:[(·|\n]|\.(?:\s|$)|$)/i.exec(value);
  if (resets) {
    const when = resets[1].trim();
    const span = /^in\s+(\d+)\s*(minute|hour|day)s?$/i.exec(when);
    if (span) return new Date(now.getTime() + Number(span[1]) * { minute: 60e3, hour: 3600e3, day: 86400e3 }[span[2].toLowerCase()]);
    const clock = /^(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?$/i.exec(when) || /^(\d{1,2}):(\d{2})$/.exec(when);
    if (clock) {
      let hours = Number(clock[1]) % (clock[3] ? 12 : 24);
      if (clock[3] && /p/i.test(clock[3])) hours += 12;
      const reset = new Date(now);
      reset.setHours(hours, Number(clock[2] || 0), 0, 0);
      if (reset <= now) reset.setDate(reset.getDate() + 1);
      return reset;
    }
    const normal = when.replace(/(\d)(st|nd|rd|th)\b/gi, '$1').replace(/\s+at\s+/i, ' ')
      .replace(/\b(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?\b/i, (_, h, m, ap) => `${h}:${m || '00'} ${ap.toUpperCase()}M`);
    const withYear = /\b\d{4}\b/.test(normal) ? normal : `${normal} ${now.getFullYear()}`.replace(/^(\w{3,9} \d{1,2}),?( \d{1,2}:\d{2} [AP]M)? (\d{4})$/, '$1 $3$2');
    let parsed = Date.parse(withYear);
    if (Number.isFinite(parsed) && !/\b\d{4}\b/.test(normal) && parsed < now.getTime() - 86400e3) parsed = new Date(parsed).setFullYear(now.getFullYear() + 1);
    if (Number.isFinite(parsed) && parsed > now.getTime() - 60e3) return new Date(parsed);
  }
  return limitResetAt(value, now);
}

/** The models Claude Code offers this account, from its initialize response. */
function modelRows(list) {
  const rows = new Map();
  for (const row of Array.isArray(list) ? list : []) {
    const value = typeof row?.value === 'string' ? row.value : '';
    if (!MODEL.test(value) || rows.size >= 100) continue;
    const efforts = row.supportsEffort === false ? [] : (Array.isArray(row.supportedEffortLevels) ? row.supportedEffortLevels : EFFORTS)
      .filter(level => EFFORTS.includes(level));
    const id = value === 'default' ? '' : value;
    rows.set(id, { id, isDefault: value === 'default',
      name: text(row.displayName, 85) || value, description: text(row.description, 300) || '',
      model: text(row.resolvedModel, 64) || null, efforts: [...new Set(efforts)],
      defaultEffort: ['medium', 'high'].find(level => efforts.includes(level)) || efforts[0] || null });
  }
  return [...rows.values()];
}

/**
 * home: Draft Desk's own CLAUDE_CONFIG_DIR. workDir: an empty folder claude runs in.
 * locate(): { command, prefix?: string[], env?: object } or null (tests inject a fake).
 * onChange(): called whenever account or ask state changes.
 */
function createClaudeCli({ home, workDir, locate = findClaude, onChange = () => {}, env = process.env,
  askTimeoutMs = 300000, loginTimeoutMs = LOGIN_TIMEOUT_MS, modelTimeoutMs = 25000 } = {}) {
  if (!home || !workDir) throw new TypeError('Claude needs a profile folder and a working folder.');
  let located = null, locating = null, version = null;
  let account = { checked: false, available: null, signedIn: false, method: null, email: null, plan: null, org: null, error: null };
  let login = { status: 'idle', url: null, message: null, method: null };
  let loginAttempt = null;
  let active = null;
  // The last model list, to send only reasoning levels the chosen model supports.
  let models = null;

  const changed = () => { try { onChange(); } catch {} };
  function childEnv(extra = {}) {
    const next = { ...env };
    for (const key of Object.keys(next)) if (FOREIGN_ENV.test(key) && !KEEP_ENV.has(key)) delete next[key];
    Object.assign(next, extra, { CLAUDE_CONFIG_DIR: home, DISABLE_AUTOUPDATER: '1' });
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
  const notFound = 'Claude Code was not found. Install the Claude app or Claude Code, then check again.';

  async function refresh() {
    ensureDirs();
    const found = await find();
    if (!found) {
      account = { checked: true, available: false, signedIn: false, method: null, email: null, plan: null, org: null, error: notFound };
      changed();
      return status();
    }
    if (!version) {
      const result = await command(['--version'], { timeoutMs: 15000 });
      version = /(\d+\.\d+\.\d+[\w.+-]*)/.exec(result?.stdout || '')?.[1] || null;
    }
    const result = await command(['auth', 'status', '--json'], { timeoutMs: 20000 });
    const parsed = parseStatus(result?.stdout);
    // Keep what the model list added (plan, organization) while the same account stays signed in.
    const kept = parsed?.signedIn && account.signedIn && (!parsed.email || !account.email || parsed.email === account.email) ? account : {};
    account = { checked: true, available: true, signedIn: !!parsed?.signedIn, method: parsed?.method || null,
      email: parsed?.email || kept.email || null, plan: parsed?.plan || kept.plan || null, org: parsed?.org || kept.org || null,
      error: result?.error ? `Claude Code could not start: ${result.error.message}`
        : parsed ? null : shortError(`${result?.stdout || ''}\n${result?.stderr || ''}`) || 'Claude Code did not report its sign-in.' };
    if (!account.signedIn) models = null;
    changed();
    return status();
  }

  /** Ask Claude Code which models this account can use, with their reasoning levels. */
  async function listModels() {
    if (!account.checked) await refresh();
    if (!account.signedIn || loginAttempt) throw new Error('Sign in to Claude to load the model list.');
    const found = await find();
    if (!found) throw new Error(notFound);
    ensureDirs();
    const args = [...found.prefix, ...STREAM_ARGS, ...LEAN_ARGS];
    const child = spawn(found.command, args, { env: childEnv(found.env), cwd: workDir, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const requestId = `models-${crypto.randomUUID()}`;
    const response = await new Promise((resolve, reject) => {
      const lines = createInterface({ input: child.stdout });
      let settled = false;
      const timer = setTimeout(() => finish(new Error('The Claude model list took too long to load.')), modelTimeoutMs);
      timer.unref?.();
      function finish(error, value) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        lines.close();
        try { child.stdin.end(); } catch {}
        // Claude Code exits once its input ends; make sure it does.
        setTimeout(() => killTree(child), 3000).unref?.();
        if (error) { killTree(child); reject(error); } else resolve(value);
      }
      child.stderr.resume();
      child.stdin.on('error', () => {});
      child.on('error', error => finish(new Error(`Claude Code could not start: ${error.message}`)));
      child.on('close', () => finish(new Error('Claude Code closed before returning its model list.')));
      lines.on('line', line => {
        let message;
        try { message = JSON.parse(line); } catch { return; }
        if (message?.type !== 'control_response' || message.response?.request_id !== requestId) return;
        if (message.response.subtype !== 'success') { finish(new Error('Claude Code could not list models for this account.')); return; }
        finish(null, message.response.response || {});
      });
      child.stdin.write(`${JSON.stringify({ type: 'control_request', request_id: requestId, request: { subtype: 'initialize' } })}\n`);
    });
    const rows = modelRows(response.models);
    if (!rows.length) throw new Error('Claude Code returned no models for this account.');
    models = rows;
    const info = response.account || {};
    const email = text(info.email), plan = planName(info.subscriptionType), org = text(info.organization);
    if (email && (!account.email || account.email === email)) {
      account = { ...account, email, plan: plan || account.plan, org: org || account.org };
      changed();
    }
    return rows;
  }
  function supports(model, effort) {
    const row = models?.find(item => item.id === (model === 'default' ? '' : model));
    return !row || row.efforts.includes(effort);
  }

  /** Sign in: console picks an Anthropic Console account (API billing) instead of a Claude plan. */
  async function signIn({ console: useConsole = false } = {}) {
    if (loginAttempt) return status();
    ensureDirs();
    const found = await find();
    if (!found) { await refresh(); throw new Error(account.error); }
    if (loginAttempt) return status();
    const method = useConsole ? 'console' : 'claude';
    login = { status: 'waiting', url: null, method, message: 'Opening the Claude sign-in page in your browser…' };
    changed();
    let output = '';
    const child = spawn(found.command, [...found.prefix, 'auth', 'login', ...(useConsole ? ['--console'] : [])],
      { env: childEnv(found.env), cwd: workDir, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const attempt = { child };
    loginAttempt = attempt;
    const timer = setTimeout(() => {
      if (loginAttempt !== attempt) return;
      loginAttempt = null;
      killTree(child);
      login = { status: 'error', url: null, method: null, message: 'Sign-in timed out. Try again.' };
      changed();
    }, loginTimeoutMs);
    attempt.timer = timer;
    timer.unref?.();
    const read = chunk => {
      if (loginAttempt !== attempt) return;
      output = (output + chunk).slice(-20000);
      const url = AUTH_URL.exec(output)?.[0];
      if (url && url !== login.url) {
        login = { ...login, status: 'waiting', url,
          message: 'Finish signing in on the Claude page in your browser. Draft Desk picks it up by itself; if the page shows a code instead, paste it here.' };
        changed();
      }
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.stdin.on('error', () => {});
    child.on('error', error => {
      if (loginAttempt !== attempt) return;
      clearTimeout(timer);
      loginAttempt = null;
      login = { status: 'error', url: null, method: null, message: `Claude Code could not start: ${error.message}` };
      changed();
    });
    child.on('close', async code => {
      clearTimeout(timer);
      if (loginAttempt !== attempt) return;
      loginAttempt = null;
      if (code === 0) login = { status: 'idle', url: null, method: null, message: null };
      else login = { status: 'error', url: null, method: null, message: shortError(output) || 'Sign-in did not finish.' };
      await refresh().catch(() => {});
    });
    return status();
  }
  /** The code the sign-in page shows when it cannot hand the sign-in back by itself. */
  function submitCode(value) {
    const code = String(value ?? '').trim();
    if (!loginAttempt) throw new Error('Start signing in first.');
    if (!CODE.test(code)) throw new Error('Paste the whole code from the Claude sign-in page.');
    loginAttempt.child.stdin.write(`${code}\n`);
    login = { ...login, message: 'Checking the code…' };
    changed();
    return status();
  }
  function cancelSignIn() {
    if (!loginAttempt) return status();
    const { child, timer } = loginAttempt;
    loginAttempt = null;
    clearTimeout(timer);
    killTree(child);
    login = { status: 'idle', url: null, method: null, message: null };
    changed();
    return status();
  }
  async function signOut() {
    account = { ...account, signedIn: false, method: null, email: null, plan: null, org: null };
    models = null;
    cancelSignIn();
    cancel('Signed out.');
    changed();
    const result = await command(['auth', 'logout'], { timeoutMs: 20000 });
    if (result && result.code !== 0 && !/not (?:logged|signed) in/i.test(`${result.stdout}${result.stderr}`)) {
      await refresh();
      throw new Error(shortError(`${result.stdout}\n${result.stderr}`) || 'Claude Code could not sign out.');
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

  function imageBlock(file) {
    if (!file || !isFile(file)) return null;
    const type = /\.jpe?g$/i.test(file) ? 'image/jpeg' : /\.png$/i.test(file) ? 'image/png' : /\.webp$/i.test(file) ? 'image/webp' : null;
    try {
      // The API takes images up to 5 MB.
      if (!type || fs.statSync(file).size > 5 * 1024 * 1024) return null;
      return { type: 'image', source: { type: 'base64', media_type: type, data: fs.readFileSync(file).toString('base64') } };
    } catch { return null; }
  }

  /**
   * Ask once. A newer ask replaces a running one. onEvent({ stage, text? }) reports
   * progress: started, thinking, answering, done, failed.
   */
  async function ask({ prompt, model = '', effort = 'medium', image = null, onEvent = () => {}, timeoutMs } = {}) {
    if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('Nothing to ask.');
    if (loginAttempt) throw new Error('Finish signing in to Claude first.');
    ensureDirs();
    cancel('Replaced by a newer ask.');
    const deadline = Date.now() + (Number.isFinite(timeoutMs) ? Math.min(askTimeoutMs, Math.max(1, timeoutMs)) : askTimeoutMs);
    const run = { id: crypto.randomUUID(), child: null, cancelled: null };
    active = run;
    const found = await find();
    if (run.cancelled || active !== run) throw Object.assign(new Error(run.cancelled || 'Replaced by a newer ask.'), { cancelled: true });
    if (!found) { active = null; await refresh(); throw new Error(account.error); }
    if (Date.now() >= deadline) { active = null; throw new Error('Claude took too long to answer.'); }
    const { id } = run;
    const args = [...found.prefix, ...STREAM_ARGS, '--include-partial-messages', ...LEAN_ARGS,
      '--system-prompt', ASK_INSTRUCTIONS.trim(), '--name', SESSION_NAME];
    const chosen = MODEL.test(String(model || '')) && model !== 'default' ? model : '';
    if (chosen) args.push('--model', chosen);
    if (EFFORTS.includes(effort) && supports(chosen, effort)) args.push('--effort', effort);
    const picture = imageBlock(image);
    const message = { type: 'user', session_id: '', parent_tool_use_id: null,
      message: { role: 'user', content: [...(picture ? [picture] : []), { type: 'text', text: prompt }] } };
    let child;
    try { child = spawn(found.command, args, { env: childEnv(found.env), cwd: workDir, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }); }
    catch (error) { active = null; throw error; }
    run.child = child;
    changed();
    const report = event => { try { onEvent({ id, ...event }); } catch {} };
    report({ stage: 'started' });
    return new Promise((resolve, reject) => {
      let buffer = '', stderr = '', streamed = '', answer = '', synthetic = '', usedModel = null;
      let result = null, limitInfo = null, authFailed = false, settled = false, lastPreview = 0, previewTimer = null;
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearTimeout(previewTimer);
        if (active === run) active = null;
        changed();
        if (error) { report({ stage: 'failed', error: error.message, cancelled: !!error.cancelled }); reject(error); }
        else { report({ stage: 'done', text: value.text }); resolve(value); }
      };
      const timer = setTimeout(() => { run.cancelled = run.cancelled || 'Claude took too long to answer.'; killTree(child); }, Math.max(1, deadline - Date.now()));
      timer.unref?.();
      // Partial text comes token by token; pass it on a few times a second.
      const preview = () => {
        clearTimeout(previewTimer);
        const wait = PREVIEW_MS - (Date.now() - lastPreview);
        if (wait > 0) { previewTimer = setTimeout(preview, wait); return; }
        lastPreview = Date.now();
        if (!settled && streamed.trim()) report({ stage: 'answering', text: streamed });
      };
      const line = raw => {
        let event;
        try { event = JSON.parse(raw); } catch { return; }
        if (event?.type === 'system' && event.subtype === 'init') {
          usedModel = typeof event.model === 'string' ? event.model.slice(0, 64) : null;
          report({ stage: 'thinking' });
        } else if (event?.type === 'system' && event.subtype === 'api_retry') {
          // Claude Code retries a refused sign-in up to ten times; it will not get better.
          if ([401, 403].includes(event.error_status) || /authentication|unauthori[sz]ed|oauth/i.test(String(event.error || ''))) {
            authFailed = true;
            killTree(child);
          }
        } else if (event?.type === 'stream_event') {
          const part = event.event || {};
          if (part.type === 'message_start') streamed = '';
          else if (part.type === 'content_block_start' && /thinking/.test(String(part.content_block?.type))) report({ stage: 'thinking' });
          else if (part.type === 'content_block_delta' && part.delta?.type === 'text_delta' && typeof part.delta.text === 'string') {
            streamed = (streamed + part.delta.text).slice(-100000);
            preview();
          }
        } else if (event?.type === 'assistant') {
          const said = (Array.isArray(event.message?.content) ? event.message.content : [])
            .filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('');
          if (event.message?.model === '<synthetic>') { if (said) synthetic = said; }
          else if (said) answer = said;
        } else if (event?.type === 'rate_limit_event') {
          const info = event.rate_limit_info || {};
          if (info.status === 'rejected') limitInfo = info;
        } else if (event?.type === 'result') {
          result = event;
          // Input has ended, so Claude Code exits now; do not wait long if it does not.
          setTimeout(() => killTree(child), 5000).unref?.();
        }
      };
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', chunk => {
        buffer += chunk;
        let index;
        while ((index = buffer.indexOf('\n')) >= 0) { line(buffer.slice(0, index).trim()); buffer = buffer.slice(index + 1); }
        if (buffer.length > 16 * 1024 * 1024) buffer = '';
      });
      child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-20000); });
      child.on('error', error => finish(Object.assign(new Error(`Claude Code could not start: ${error.message}`), { code: error.code })));
      child.on('close', async code => {
        if (buffer.trim()) line(buffer.trim());
        if (run.cancelled) { finish(Object.assign(new Error(run.cancelled), { cancelled: true })); return; }
        const final = (typeof result?.result === 'string' ? result.result : '').trim() || answer.trim() || streamed.trim();
        if (result && !result.is_error && result.subtype === 'success' && final) {
          finish(null, { id, text: final.slice(0, 20000), usage: result.usage || null, model: usedModel });
          return;
        }
        const detail = authFailed ? 'authentication failed'
          : (result?.is_error && typeof result.result === 'string' && result.result) || synthetic
            || (Array.isArray(result?.errors) && result.errors.filter(item => typeof item === 'string').join(' '))
            || shortError(stderr) || `Claude Code stopped (exit ${code}).`;
        const limit = !authFailed && (Boolean(limitInfo) || result?.api_error_status === 429 || isLimitError(detail));
        const auth = !limit && (authFailed || isAuthError(detail));
        const error = new Error(auth ? 'Claude sign-in has expired or is missing. Sign in again in Settings.' : shortError(detail) || 'Claude could not answer.');
        error.auth = auth;
        if (limit) { error.limit = true; error.resetAt = claudeResetAt(limitInfo, detail)?.toISOString() || null; }
        // Show the account as signed out before the error reaches the app.
        if (auth) await refresh().catch(() => {});
        finish(error);
      });
      child.stdin.on('error', () => {});
      child.stdin.end(`${JSON.stringify(message)}\n`);
    });
  }

  function status() {
    return { ...account, version, source: located?.source || null, login: { ...login }, asking: Boolean(active) };
  }
  function close() { cancelSignIn(); cancel('Draft Desk closed.'); }

  return { refresh, signIn, submitCode, cancelSignIn, signOut, listModels, ask, cancel, status, close };
}

module.exports = { createClaudeCli, findClaude, newestBundled, parseStatus, planName, modelRows, shortError, isAuthError, isLimitError,
  claudeResetAt, AUTH_URL, AUTH_ORIGIN, EFFORTS, MODEL };
