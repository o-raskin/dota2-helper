'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { pathToFileURL } = require('node:url');
const { selectDotaSource } = require('../electron/dota-capture.cjs');

const DIRECTORY = path.resolve(__dirname, '../electron');
const COMMAND = 'draftdesk-capture:command', RESULT = 'draftdesk-capture:result';

function image(sequence = 1) {
  return { width: 100, height: 60, data: new Uint8ClampedArray(100 * 60 * 4).fill(150),
    dataUrl: 'data:image/png;base64,local-frame', pixelFormat: 'rgba', frameSequence: sequence, mediaTime: sequence / 2, capturedAt: Date.now() };
}

// Evaluate the real main-process capture module with a fake Electron surface.
// No Electron binary, desktop capture, game process, filesystem write, or
// external service is used by these tests.
function hostHarness(t, options = {}) {
  const ipcMain = new EventEmitter(), windows = [], sourcesRequested = [], debug = [];
  const session = { webRequest: { onBeforeRequest(handler) { session.networkHandler = handler; } },
    setPermissionCheckHandler(handler) { this.check = handler; },
    setPermissionRequestHandler(handler) { this.request = handler; },
    setDisplayMediaRequestHandler(handler) { this.display = handler; } };
  let sequence = 0, partitionOptions;
  class FakeWindow extends EventEmitter {
    constructor(configuration) {
      super();
      this.configuration = configuration;
      this.destroyed = false;
      const contents = new EventEmitter();
      contents.id = windows.length + 1;
      contents.mainFrame = { url: pathToFileURL(path.join(DIRECTORY, 'dota-capture.html')).href };
      contents.setWindowOpenHandler = handler => { contents.openHandler = handler; };
      contents.executeJavaScript = async (_expression, userGesture) => {
        assert.equal(userGesture, true);
        const allowed = await new Promise(resolve => session.request(contents, 'media', resolve, { mediaTypes: [] }));
        if (!allowed) return { ok: false, name: 'NotAllowedError', message: 'Permission denied' };
        const selected = await new Promise(resolve => session.display({ frame: contents.mainFrame, videoRequested: true, audioRequested: false, userGesture }, resolve));
        if (!selected) return { ok: false, name: 'AbortError', message: 'No video source' };
        if (options.startError) return { ok: false, ...options.startError };
        contents.selected = selected;
        return { ok: true };
      };
      contents.send = (channel, command) => {
        assert.equal(channel, COMMAND);
        queueMicrotask(() => {
          const payload = options.nextFrame ? options.nextFrame(++sequence, command.strip, command.bans) : image(++sequence);
          ipcMain.emit(RESULT, { sender: contents, senderFrame: contents.mainFrame }, payload.error ? { id: command.id, error: payload.error } : { id: command.id, frame: payload });
        });
      };
      this.webContents = contents;
      windows.push(this);
    }
    loadFile(file) { assert.equal(file, path.join(DIRECTORY, 'dota-capture.html')); return Promise.resolve(); }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; this.emit('closed'); }
  }
  const electron = { BrowserWindow: FakeWindow, ipcMain,
    session: { fromPartition(partition, settings) { partitionOptions = { partition, settings }; return session; } },
    desktopCapturer: { async getSources(settings) { sourcesRequested.push(settings); return options.sources || [{ id: 'window:123:0', name: 'Dota 2' }]; } },
  };
  const scope = { module: { exports: {} }, __dirname: DIRECTORY, require: name => name === 'electron' ? electron : require(name),
    console, Buffer, Uint8Array, Uint8ClampedArray, setTimeout, clearTimeout };
  vm.createContext(scope);
  vm.runInContext(fs.readFileSync(path.join(DIRECTORY, 'dota-capture.cjs'), 'utf8'), scope, { filename: 'dota-capture.cjs' });
  const service = scope.module.exports.createDotaCapture({ onDebug: event => debug.push(event) });
  t.after(() => service.close());
  return { service, session, windows, sourcesRequested, debug, ipcMain, get partitionOptions() { return partitionOptions; } };
}

function rendererHarness(t, options = {}) {
  let command, callback, cancelled = 0;
  const frames = [], errors = [], mediaRequests = [], contextRequests = [], pixelRequests = [], trackEvents = new Map();
  const track = { readyState: 'live', muted: false, addEventListener(name, handler) { trackEvents.set(name, handler); }, stop() { this.readyState = 'ended'; } };
  const stream = { getVideoTracks: () => [track], getAudioTracks: () => [], getTracks: () => [track] };
  const video = { readyState: 4, videoWidth: options.width || 80, videoHeight: options.height || 60, play: async () => {},
    requestVideoFrameCallback(handler) { callback = handler; return 1; }, cancelVideoFrameCallback() { cancelled++; } };
  const canvas = {
    getContext: (_type, settings) => {
      contextRequests.push(settings);
      return { drawImage(...args) { options.onDraw?.(args); if (options.drawError) throw new Error(options.drawError); },
        getImageData: (...args) => {
          pixelRequests.push(args[4]);
          const data = new Uint8ClampedArray(args[2] * args[3] * 4).fill(150);
          if (args[3] === 208) options.paintChat?.(data, args[2]);
          return { data };
        } };
    },
    toDataURL: () => { if (options.encodeError) throw new Error(options.encodeError); return 'data:image/png;base64,local-frame'; },
  };
  const scope = { setTimeout, clearTimeout, Date: options.clock || Date,
    navigator: { mediaDevices: { getDisplayMedia: async settings => { mediaRequests.push(settings); if (options.startError) throw options.startError; return stream; } } },
    document: { getElementById: () => video, createElement: () => ({ ...canvas }) },
    window: { addEventListener() {}, captureBridge: { onCommand(handler) { command = handler; },
      frame(id, frame) { frames.push({ id, frame }); }, error(id, message) { errors.push({ id, message }); } } },
  };
  vm.createContext(scope);
  vm.runInContext(fs.readFileSync(path.join(DIRECTORY, 'dota-capture-renderer.js'), 'utf8'), scope, { filename: 'dota-capture-renderer.js' });
  t.after(() => scope.dotaCapture.stop());
  return { start: () => scope.dotaCapture.start(), stop: () => scope.dotaCapture.stop(), track, trackEvents, frames, errors, mediaRequests, contextRequests, pixelRequests,
    request: (id, strip, bans) => command({ type: 'frame', id, strip, bans }), present: metadata => callback(0, metadata), get cancelled() { return cancelled; } };
}

test('source whitelist selects exactly one Dota window and never a monitor or unrelated title', () => {
  assert.equal(selectDotaSource([{ id: 'window:1:0', name: 'Dota 2' }]).id, 'window:1:0');
  assert.equal(selectDotaSource([{ id: 'window:2:0', name: 'Dota 2 - Vulkan' }]).id, 'window:2:0');
  for (const source of [{ id: 'screen:1', name: 'Dota 2' }, { id: 'window:1', name: 'Draft Desk' }, { id: 'window:1', name: 'Dota 2 - Draft Desk' }, { id: 'window:1', name: 'Dota 20' }]) {
    assert.throws(() => selectDotaSource([source]), /No Dota/);
  }
  assert.throws(() => selectDotaSource([{ id: 'window:1', name: 'Dota 2' }, { id: 'window:2', name: 'Dota 2 - Vulkan' }]), /More than one/);
});

test('host permits Chromium display-media permission only in its isolated local window and grants no audio', async t => {
  const env = hostHarness(t);
  const frame = await env.service.capture();
  assert.equal(frame.pixelFormat, 'rgba');
  assert.ok(Buffer.isBuffer(frame.data));
  assert.equal(frame.sourceId, 'window:123:0');
  assert.ok(env.debug.some(event => event.stage === 'permission-request' && event.permission === 'media' && event.allowed));
  const win = env.windows[0];
  assert.equal(win.configuration.show, false);
  assert.equal(win.configuration.focusable, false);
  assert.equal(win.configuration.skipTaskbar, true);
  assert.equal(win.configuration.webPreferences.sandbox, true);
  assert.equal(win.configuration.webPreferences.nodeIntegration, false);
  assert.equal(win.configuration.webPreferences.backgroundThrottling, false);
  assert.equal(env.partitionOptions.partition.startsWith('persist:'), false);
  assert.equal(env.partitionOptions.settings.cache, false);
  assert.deepEqual(Object.keys(win.webContents.selected), ['video']);
  assert.equal(env.sourcesRequested[0].types.join(','), 'window');
  assert.equal(env.sourcesRequested[0].thumbnailSize.width, 0);
  const permission = (contents, name, details) => new Promise(resolve => env.session.request(contents, name, resolve, details));
  assert.equal(await permission({ id: 999 }, 'media', { mediaTypes: [] }), false);
  assert.equal(await permission(win.webContents, 'media', { mediaTypes: ['audio'] }), false);
  assert.equal(await permission(win.webContents, 'notifications', {}), false);
  assert.equal(env.session.check(win.webContents, 'media', '', { mediaType: 'audio' }), false);
  for (const request of [
    { frame: { url: 'https://example.com/' }, videoRequested: true, audioRequested: false },
    { frame: win.webContents.mainFrame, videoRequested: true, audioRequested: true },
    { frame: win.webContents.mainFrame, videoRequested: false, audioRequested: false },
  ]) assert.equal(await new Promise(resolve => env.session.display(request, resolve)), null);
  assert.equal(await new Promise(resolve => env.session.networkHandler({ url: 'https://example.com/' }, resolve)).then(value => value.cancel), true);
  env.service.close();
  assert.equal(env.ipcMain.listenerCount(RESULT), 0);
  assert.equal(env.session.display, null);
});

test('a full screenshot requested during a strip scan gets its own complete frame', async t => {
  const env = hostHarness(t, { nextFrame: (seq, strip) => strip
    ? { ...image(seq), rows: 9, data: new Uint8ClampedArray(100 * 9 * 4).fill(150), dataUrl: undefined }
    : image(seq) });
  const [scan, screenshot] = await Promise.all([env.service.capture({ strip:true }), env.service.capture()]);
  assert.equal(scan.data.byteLength, 100 * 9 * 4);
  assert.equal(scan.dataUrl, undefined);
  assert.equal(screenshot.data.byteLength, 100 * 60 * 4);
  assert.match(screenshot.dataUrl, /^data:image/);
  assert.equal(screenshot.frameSequence, 2);
});

test('a portrait-only scan cannot receive chat from an overlapping OCR request', async t => {
  const env = hostHarness(t, { nextFrame: (seq, strip, bans) => ({
    ...image(seq), rows: 9, data: new Uint8ClampedArray(100 * 9 * 4).fill(150), dataUrl: undefined,
    ...(bans ? { banCrop: 'local-frame' } : {})
  }) });
  for (const enabled of [true, false]) {
    const [a, b] = await Promise.all([env.service.capture({ strip:true, bans:enabled }),
      env.service.capture({ strip:true, bans:!enabled })]);
    assert.equal(Boolean(a.banCrop), enabled);
    assert.equal(Boolean(b.banCrop), !enabled);
    assert.notEqual(a.frameSequence, b.frameSequence);
  }
});

test('host rejects duplicate or black frames and preserves a useful start error', async t => {
  const duplicate = hostHarness(t, { nextFrame: () => image(1) });
  await duplicate.service.capture();
  await assert.rejects(duplicate.service.capture(), /stale video frame/);
  assert.equal(duplicate.windows[0].destroyed, true);
  const black = hostHarness(t, { nextFrame: () => ({ ...image(), data: new Uint8ClampedArray(100 * 60 * 4) }) });
  await assert.rejects(black.service.capture(), /black video frame/);
  const startup = hostHarness(t, { startError: { name: 'NotReadableError', message: 'The Dota stream cannot start' } });
  await assert.rejects(startup.service.capture(), /NotReadableError: The Dota stream cannot start/);
});

test('chat crop is opt-in per scan and independent of the portrait strip', async t => {
  const env = rendererHarness(t);
  await env.start();
  for (const [i, strip, bans] of [[1,true,false], [2,true,true], [3,false,true]]) {
    env.request(String(i), strip, bans);
    env.present({ presentedFrames: i, mediaTime: i });
    const { frame } = env.frames.at(-1);
    assert.equal(frame.banCrop, strip && bans ? 'local-frame' : undefined);
    assert.equal(frame.rows, strip ? 9 : 60);
  }
});

function paintFooter(data, stride, x) {
  for (let y = 176; y < 208; y++) {
    data.fill(0, (y * stride + x) * 4, (y * stride + x + 486) * 4);
    if (y >= 187 && y <= 195) data.fill(255, (y * stride + x + 8) * 4, (y * stride + x + 38) * 4);
  }
}
test('draft OCR selects the message panel on either side of Friends and Foes and excludes the input', async t => {
  // x of the channel label in the probe, then the full message bounds in the game frame.
  for (const [width, height, footer, start, end] of [
    [1920,1080,0,844,1316], [2560,1440,0,1125,1754], [3440,1440,0,1565,2194],
    [1920,1200,0,837,1350], [1920,1200,85,932,1445], [1440,1080,0,630,1075], [1280,720,0,562,877],
    [1920,1080,391,1239,1707], [2560,1440,391,1652,2276], [3440,1440,391,2092,2716],
    [1920,1200,391,1273,1790], [1920,1200,476,1368,1885], [1440,1080,338,947,1410],
    [1280,720,391,826,1138]
  ]) {
    const draws = [];
    const env = rendererHarness(t, { width, height, onDraw: args => draws.push(args),
      paintChat: (data, stride) => paintFooter(data, stride, footer) });
    await env.start();
    env.request('bans', true, true);
    env.present({ presentedFrames: 1, mediaTime: 1 });
    assert.equal(draws.length, 3);
    const [, x, y, w, h] = draws[2];
    assert(x <= start && x + w >= end, 'complete hero name and confirmation at ' + width + 'x' + height);
    assert(y <= height * .8 && y + h >= height * .95 && y + h <= height * .956);
    assert(x >= 0 && y >= 0 && x + w <= width && y + h <= height);
  }
});

test('a changed chat gets two independent scans, skips static text and retries faint lines', async t => {
  let now = 0, ink = 0, caret = 0, side = 391;
  const env = rendererHarness(t, { width:1920, height:1080, clock:{ now: () => now },
    paintChat(data, stride) {
      data.fill(0);
      paintFooter(data, stride, side);
      data.fill(255, (stride * 120 + side + 8) * 4, (stride * 120 + side + 8 + ink) * 4);
      data.fill(255, (stride * 190 + side + 90) * 4, (stride * 190 + side + 90 + caret) * 4);
    } });
  await env.start();
  function scan(time) {
    now = time;
    env.request(String(time), true, true);
    env.present({ presentedFrames: time, mediaTime: time / 1000 });
    return Boolean(env.frames.at(-1).frame.banCrop);
  }
  assert.equal(scan(1), true);
  assert.equal(scan(211), true);
  caret = 120;
  assert.equal(scan(421), false);
  ink = 80;
  assert.equal(scan(631), true);
  assert.equal(scan(841), true);
  assert.equal(scan(1051), false);
  assert.equal(scan(4000), true);
  side = 0;
  assert.equal(scan(4210), true);
  assert.equal(scan(4420), true);
  assert.equal(scan(4630), false);
  assert.equal(scan(10000), true);
  assert.equal(scan(10210), true);
});

test('renderer requests video without audio and ignores duplicate decoded frame metadata', async t => {
  const env = rendererHarness(t);
  await env.start();
  assert.equal(env.mediaRequests.length, 1);
  assert.equal(env.mediaRequests[0].audio, false);
  assert.equal(env.mediaRequests[0].video.frameRate.max, 8);
  env.request('first');
  env.present({ presentedFrames: 1, mediaTime: 0 });
  assert.equal(env.frames.length, 1);
  env.request('second');
  env.present({ presentedFrames: 1, mediaTime: 0 });
  assert.equal(env.frames.length, 1);
  env.present({ presentedFrames: 2, mediaTime: 0 });
  assert.equal(env.frames.length, 1, 'an unchanged presentation timestamp is not new evidence');
  env.present({ presentedFrames: 3, mediaTime: 0.5 });
  assert.equal(env.frames.length, 2);
  assert.equal(env.frames[1].frame.frameSequence, 3);
  assert.equal(env.frames[1].frame.pixelFormat, 'rgba');
  assert.equal(env.frames[1].frame.colorSpace, 'srgb');
  assert.equal(env.contextRequests[0].colorSpace, 'srgb');
  assert.equal(env.contextRequests[0].colorType, 'unorm8');
  assert.equal(env.pixelRequests[0].colorSpace, 'srgb');
  assert.equal(env.pixelRequests[0].pixelFormat, 'rgba-unorm8');
  assert.equal(env.frames[1].frame.width, 80);
  assert.equal(env.errors.length, 0);
});

test('a regular scan transfers just the top 15 percent without encoding a screenshot', async t => {
  const env = rendererHarness(t, { encodeError: 'unexpected PNG' });
  await env.start();
  env.request('scan', true);
  env.present({ presentedFrames: 1, mediaTime: 1 });
  const { frame } = env.frames[0];
  assert.equal(frame.height, 60);
  assert.equal(frame.rows, 9);
  assert.equal(frame.data.length, 80 * 9 * 4);
  assert.equal(frame.dataUrl, undefined);
  assert.deepEqual(env.errors, []);
});

test('renderer reports missing, muted, ended and overlapping capture requests without returning old pixels', async t => {
  const env = rendererHarness(t);
  env.request('not-started');
  assert.match(env.errors.at(-1).message, /not available/);
  await env.start();
  env.request('waiting');
  env.request('overlap');
  assert.equal(env.errors.at(-1).id, 'overlap');
  assert.match(env.errors.at(-1).message, /Another Dota frame/);
  env.track.muted = true;
  env.trackEvents.get('mute')();
  assert.equal(env.errors.at(-1).id, 'waiting');
  assert.match(env.errors.at(-1).message, /temporarily unavailable/);
  env.request('muted');
  assert.match(env.errors.at(-1).message, /not available/);
  env.track.muted = false;
  env.request('ending');
  env.track.readyState = 'ended';
  env.trackEvents.get('ended')();
  assert.equal(env.errors.at(-1).id, 'ending');
  assert.match(env.errors.at(-1).message, /stream ended/);
  assert.equal(env.frames.length, 0);
  assert.ok(env.cancelled > 0);
});

test('renderer propagates video decode errors and stops outstanding work on close', async t => {
  const env = rendererHarness(t, { drawError: 'Canvas unavailable' });
  await env.start();
  env.request('bad-frame');
  env.present({ presentedFrames: 1, mediaTime: 0 });
  assert.match(env.errors.at(-1).message, /Canvas unavailable/);
  assert.equal(env.frames.length, 0);
  env.request('close');
  env.stop();
  assert.equal(env.errors.at(-1).id, 'close');
  assert.equal(env.track.readyState, 'ended');
});

test('PNG encoding errors reply immediately instead of abandoning the pending capture', async t => {
  const env = rendererHarness(t, { encodeError: 'PNG encode failed' });
  await env.start();
  env.request('encode');
  env.present({ presentedFrames: 1, mediaTime: 0 });
  assert.equal(env.frames.length, 0);
  assert.equal(env.errors[0].id, 'encode');
  assert.match(env.errors[0].message, /PNG encode failed/);
});

test('capture page CSP blocks remote scripts, connections, nested frames and forms', () => {
  const html = fs.readFileSync(path.join(DIRECTORY, 'dota-capture.html'), 'utf8');
  for (const policy of ["default-src 'none'", "script-src 'self'", "connect-src 'none'", "frame-src 'none'", "form-action 'none'"]) assert.ok(html.includes(policy));
  assert.equal(/https?:\/\//.test(html), false);
});

test('a missing Dota window is retried without launching capture renderers', async t => {
  const sources = [];
  const env = hostHarness(t, { sources });
  await assert.rejects(env.service.capture(), /No Dota/);
  assert.equal(env.windows.length, 0);
  sources.push({ id: 'window:123:0', name: 'Dota 2' });
  assert.equal((await env.service.capture()).sourceId, 'window:123:0');
  assert.equal(env.windows.length, 1);
});
