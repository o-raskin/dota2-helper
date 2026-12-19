'use strict';

const path = require('node:path');
const crypto = require('node:crypto');
const { fileURLToPath } = require('node:url');

const COMMAND = 'draftdesk-capture:command';
const RESULT = 'draftdesk-capture:result';
const CAPTURE_PAGE = path.join(__dirname, 'dota-capture.html');
const BORDERLESS = 'Restore Dota 2 and use its Borderless Window / Desktop Friendly display mode, then try again.';

function selectDotaSource(sources) {
  const matches = (Array.isArray(sources) ? sources : []).filter(source => typeof source?.id === 'string' && source.id.startsWith('window:')
    && /^Dota 2(?:\s|$)/i.test(source.name || '') && !source.name.includes('Draft Desk'));
  if (!matches.length) throw new Error('No Dota 2 window was found. Open Dota and leave its draft visible.');
  if (matches.length !== 1) throw new Error('More than one Dota 2 window was found. Close the extra window and try again.');
  return matches[0];
}

/** One isolated, video-only native window stream. No game input or file I/O. */
function createDotaCapture({ testMode = false, onDebug } = {}) {
  const { BrowserWindow, desktopCapturer, ipcMain, session } = require('electron');
  const captureSession = session.fromPartition(`draftdesk-capture-${crypto.randomUUID()}`, { cache: false });
  let window = null, opening = null, activeCapture = null, closed = false;
  let generation = 0, sourceId = null, startupError = null, lastSequence = -1;
  const pending = new Map();
  function debug(stage, details = {}) {
    if (typeof onDebug === 'function') onDebug({ stage, ...details });
    else if (testMode) console.error('[Dota capture]', stage, JSON.stringify(details));
  }

  function deadline(promise, milliseconds, message) {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), milliseconds);
      timer.unref?.();
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
  }
  function isLocalWindow(webContents) { return Boolean(window && !window.isDestroyed() && webContents?.id === window.webContents.id); }
  function validFrameOrigin(frame) {
    if (!window || window.isDestroyed() || frame !== window.webContents.mainFrame) return false;
    try { return fileURLToPath(frame.url) === CAPTURE_PAGE; } catch { return false; }
  }
  function failPending(message) {
    for (const request of pending.values()) request.reject(new Error(message));
    pending.clear();
  }
  function disposeWindow(reason = 'Dota capture stopped.') {
    generation++;
    sourceId = null;
    lastSequence = -1;
    failPending(reason);
    const old = window;
    window = null;
    if (old && !old.isDestroyed()) old.destroy();
  }

  captureSession.setPermissionCheckHandler((webContents, permission, _origin, details) => {
    const allowed = isLocalWindow(webContents) && ['display-capture', 'media'].includes(permission) && details?.mediaType !== 'audio';
    debug('permission-check', { permission, mediaType: details?.mediaType, allowed });
    return allowed;
  });
  captureSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    // Chromium first requests "media" permission even for display capture.
    // This applies only to our fixed local renderer; the display-media
    // handler below still exclusively grants the whitelisted video source.
    const allowed = isLocalWindow(webContents) && ['display-capture', 'media'].includes(permission)
      && (!Array.isArray(details?.mediaTypes) || !details.mediaTypes.includes('audio'));
    debug('permission-request', { permission, mediaTypes: details?.mediaTypes, allowed });
    callback(allowed);
  });
  captureSession.setDisplayMediaRequestHandler(async (request, callback) => {
    let replied = false;
    const reply = value => { if (!replied) { replied = true; try { callback(value); } catch {} } };
    debug('display-request', { local: validFrameOrigin(request.frame), video: request.videoRequested, audio: request.audioRequested, userGesture: request.userGesture });
    if (closed || !validFrameOrigin(request.frame) || !request.videoRequested || request.audioRequested) { startupError = 'The local Dota capture request failed its video-only origin check.'; reply(null); return; }
    try {
      const sources = await discover();
      if (closed || !validFrameOrigin(request.frame)) { reply(null); return; }
      const source = selectDotaSource(sources);
      sourceId = source.id;
      debug('source-selected', { sourceId });
      reply({ video: source });
    } catch (error) { startupError = error.message; reply(null); }
  }, { useSystemPicker: false });
  // The capture renderer has no network purpose. Local scripts and its own
  // page are the only resources allowed by this nonpersistent session.
  captureSession.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !details.url.startsWith('file:') }));

  function receive(event, message) {
    if (!isLocalWindow(event.sender) || event.senderFrame !== window.webContents.mainFrame || !message || typeof message.id !== 'string') return;
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    if (typeof message.error === 'string') { request.reject(new Error(message.error.slice(0, 500))); return; }
    request.resolve(message.frame);
  }
  ipcMain.on(RESULT, receive);

  const discover = () => deadline(desktopCapturer.getSources({
    types: ['window'], thumbnailSize: { width: 0, height: 0 }, fetchWindowIcons: false,
  }), 4000, 'Dota window discovery timed out. ' + BORDERLESS);

  async function ensureStream() {
    if (closed) throw new Error('Dota capture has closed.');
    if (window && !window.isDestroyed() && !opening) return;
    if (opening) return opening;
    const attempt = (async () => {
      startupError = null;
      lastSequence = -1;
      // Missing windows are common during startup. Avoid creating a new
      // renderer on every retry. Recheck the source at the permission prompt.
      selectDotaSource(await discover());
      if (closed) throw new Error('Dota capture was cancelled.');
      const current = new BrowserWindow({
        width: 320, height: 240, show: false, skipTaskbar: true, focusable: false,
        title: 'Draft Desk capture service', autoHideMenuBar: true,
        webPreferences: { preload: path.join(__dirname, 'dota-capture-preload.cjs'), session: captureSession,
          contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true,
          backgroundThrottling: false, paintWhenInitiallyHidden: true, spellcheck: false,
          devTools: testMode },
      });
      window = current;
      current.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      current.webContents.on('will-navigate', (event, url) => {
        try { if (fileURLToPath(url) !== CAPTURE_PAGE) event.preventDefault(); } catch { event.preventDefault(); }
      });
      current.webContents.on('will-attach-webview', event => event.preventDefault());
      if (testMode || onDebug) current.webContents.on('console-message', (_event, ...args) => debug('renderer-console', { message: args.find(value => typeof value === 'string') || '' }));
      current.webContents.on('render-process-gone', () => {
        if (window === current) disposeWindow(`Dota capture renderer stopped. ${BORDERLESS}`);
      });
      current.on('closed', () => {
        if (window === current) { window = null; sourceId = null; failPending('Dota capture window closed.'); }
      });
      await deadline(current.loadFile(CAPTURE_PAGE), 5000, 'The local Dota capture page could not load.');
      // getDisplayMedia requires user activation. This executes only our fixed
      // local function; no remote page or arbitrary expression is accepted.
      const started = await deadline(current.webContents.executeJavaScript('globalThis.dotaCapture.start().then(() => ({ok:true})).catch(error => ({ok:false,name:String(error?.name || "Error"),message:String(error?.message || error)}))', true), 7000, `Dota video capture did not start. ${BORDERLESS}`);
      if (!started?.ok) { debug('start-failed', started || {}); throw new Error(`${started?.name || 'Capture error'}: ${started?.message || 'Dota video capture failed.'}`); }
      debug('stream-started');
      if (closed || window !== current || current.isDestroyed()) throw new Error('Dota capture was cancelled.');
    })();
    opening = attempt;
    try { await attempt; }
    catch (error) { disposeWindow(error.message); throw new Error(startupError || error.message || `Dota video capture failed. ${BORDERLESS}`); }
    finally { if (opening === attempt) opening = null; }
  }

  async function nextFrame(strip, bans) {
    await ensureStream();
    const requestGeneration = generation;
    const id = crypto.randomUUID();
    const response = new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
    window.webContents.send(COMMAND, { type: 'frame', id, strip, ...(strip && bans ? { bans: true } : {}) });
    let frame;
    try { frame = await deadline(response, 4500, `No new Dota video frame arrived. ${BORDERLESS}`); }
    finally { pending.delete(id); }
    if (closed || generation !== requestGeneration) throw new Error('Dota capture was cancelled.');
    if (!frame || !Number.isInteger(frame.width) || !Number.isInteger(frame.height) || frame.width < 1 || frame.height < 1
      || frame.width > 3840 || frame.height > 2160 || frame.width * frame.height > 3840 * 2160
      || !(frame.data instanceof Uint8Array || frame.data instanceof Uint8ClampedArray) || (frame.rows ?? frame.height) !== (strip ? Math.ceil(frame.height * 0.15) : frame.height)
      || frame.data.byteLength !== frame.width * (frame.rows ?? frame.height) * 4
      || !Number.isFinite(frame.frameSequence) || frame.frameSequence <= lastSequence
      || !Number.isFinite(frame.capturedAt) || Date.now() - frame.capturedAt > 5000
      || (!strip && (typeof frame.dataUrl !== 'string' || !frame.dataUrl.startsWith('data:image/png;base64,')))) throw new Error('Dota returned an invalid or stale video frame.');
    lastSequence = frame.frameSequence;
    const pixels = Buffer.from(frame.data.buffer, frame.data.byteOffset, frame.data.byteLength);
    let samples = 0, visible = 0;
    for (let i = 0; i < pixels.length; i += 400) { samples++; if (pixels[i] > 8 || pixels[i + 1] > 8 || pixels[i + 2] > 8) visible++; }
    if (!samples || visible / samples < 0.01) throw new Error(`Dota returned a black video frame. ${BORDERLESS}`);
    return { ...frame, data: pixels, pixelFormat: 'rgba', sourceId, captureGeneration: generation };
  }
  function capture({ strip = false, bans = false } = {}) {
    if (closed) return Promise.reject(new Error('Dota capture has closed.'));
    if (activeCapture) {
      // A full screenshot must never receive a cropped scan (or vice versa).
      if (activeCapture.strip === strip && activeCapture.bans === bans) return activeCapture;
      return activeCapture.then(() => capture({ strip, bans }), () => capture({ strip, bans }));
    }
    const operation = nextFrame(strip, bans).catch(error => { disposeWindow(error.message); throw error; });
    operation.strip = strip;
    operation.bans = bans;
    activeCapture = operation;
    operation.finally(() => { if (activeCapture === operation) activeCapture = null; }).catch(() => {});
    return operation;
  }
  function close() {
    if (closed) return;
    closed = true;
    disposeWindow();
    ipcMain.removeListener(RESULT, receive);
    captureSession.setDisplayMediaRequestHandler(null);
  }
  return { capture, close };
}

module.exports = { createDotaCapture, selectDotaSource };
