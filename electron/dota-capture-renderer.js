'use strict';

(() => {
  const video = document.getElementById('capture-video');
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true, alpha: false, colorSpace: 'srgb', colorType: 'unorm8' });
  // Dota places chat on either side of Friends and Foes. Use the channel
  // label on the black footer to locate the history above the input box.
  const probe = document.createElement('canvas');
  const panel = document.createElement('canvas');
  let previousChat = null;
  function footerScore(pixels, stride, x) {
    let dark = 0, bright = 0;
    for (let y = 180; y < 204; y++) {
      for (let col = x + 6; col < x + 75; col++) {
        const i = (y * stride + col) * 4;
        const light = pixels[i] + pixels[i + 1] + pixels[i + 2];
        if (light < 95) dark++;
        if (light > 390) bright++;
      }
    }
    return dark + Math.min(200, bright) * 4;
  }
  function chatCrop(width, height, now = Date.now()) {
    const scale = height / 1080;
    const ratio = width / height;
    const inset = ratio >= 1.7 ? 200 : ratio >= 1.5 ? 103 : 12;
    const gap = ratio >= 1.5 ? 391 : 338;
    const right = Math.min(width, width / 2 + 960 * scale) - inset * scale;
    // The 16:10 strategy screen moves the entire row 85 units to the right.
    const shifts = inset === 103 ? [0, -gap, 85, 85 - gap] : [0, -gap];
    const left = right - (486 + gap) * scale;
    if (left < 0) return;
    const stride = 486 + gap + Math.max(...shifts);
    if (probe.width !== stride) probe.width = stride;
    if (probe.height !== 208) probe.height = 208;
    const sample = probe.getContext('2d', { alpha: false, willReadFrequently: true });
    sample.drawImage(video, left, height - 224 * scale, stride * scale, 208 * scale, 0, 0, stride, 208);
    const pixels = sample.getImageData(0, 0, stride, 208).data;
    let x = 0, best = -1;
    for (const shift of shifts) {
      const score = footerScore(pixels, stride, gap + shift);
      if (score > best) { x = gap + shift; best = score; }
    }
    // Compare only bright strokes in the message history, ignoring the
    // animated background and input caret. Keep one small mask in memory.
    const mask = new Uint8Array(236 * 88);
    const old = previousChat;
    let differences = 0, n = 0;
    for (let row = 0; row < 176; row += 2) {
      for (let col = x; col < x + 472; col += 2) {
        const i = (row * stride + col) * 4;
        const bit = Number(pixels[i] + pixels[i + 1] + pixels[i + 2] > 300);
        if (old && old.mask[n] !== bit) differences++;
        mask[n++] = bit;
      }
    }
    const changed = !old || old.x !== x || old.stride !== stride || differences >= 8 || now - old.at >= 5000;
    // A changed frame always needs a second independent OCR pass. A slow
    // retry also picks up faint changes below the threshold.
    if (!changed && !old.verify && now - old.at < 3000) return;
    const start = Math.max(0, left + (x - 9) * scale);
    const end = Math.min(width, left + (x + 491) * scale);
    if (panel.width !== 1000) panel.width = 1000;
    if (panel.height !== 352) panel.height = 352;
    const ctx = panel.getContext('2d', { alpha: false, colorSpace: 'srgb' });
    ctx.filter = 'grayscale(1) contrast(1.5)';
    ctx.drawImage(video, start, height - 224 * scale, end - start, 176 * scale, 0, 0, panel.width, panel.height);
    const png = panel.toDataURL('image/png').split(',')[1];
    previousChat = { mask, stride, x, at: now, verify: changed };
    return png;
  }
  const BORDERLESS = 'Restore Dota 2 and use its Borderless Window / Desktop Friendly display mode, then try again.';
  let stream = null, starting = null, pending = null, callbackId = null, lastSequence = -1, lastMediaTime = -1;

  function cancelPending(message) {
    if (callbackId !== null) video.cancelVideoFrameCallback(callbackId);
    callbackId = null;
    if (pending) { clearTimeout(pending.timer); window.captureBridge.error(pending.id, message); pending = null; }
  }
  function stop(message = 'Dota video capture stopped.') {
    cancelPending(message);
    if (stream) for (const track of stream.getTracks()) track.stop();
    stream = null;
    video.srcObject = null;
    previousChat = null;
    lastSequence = -1;
    lastMediaTime = -1;
  }
  async function start() {
    if (stream?.getVideoTracks()[0]?.readyState === 'live') return { started: true };
    if (starting) return starting;
    const attempt = (async () => {
      stop();
      stream = await navigator.mediaDevices.getDisplayMedia({ audio: false,
        video: { width: { ideal: 1920, max: 3840 }, height: { ideal: 1080, max: 2160 }, frameRate: { ideal: 6, max: 8 } } });
      if (stream.getAudioTracks().length || stream.getVideoTracks().length !== 1) { stop(); throw new Error('Dota capture must contain one video track and no audio.'); }
      const track = stream.getVideoTracks()[0];
      track.addEventListener('ended', () => cancelPending(`Dota video stream ended. ${BORDERLESS}`));
      track.addEventListener('mute', () => cancelPending(`Dota video stream is temporarily unavailable. ${BORDERLESS}`));
      video.srcObject = stream;
      await video.play();
      if (typeof video.requestVideoFrameCallback !== 'function') { stop(); throw new Error('This Electron version cannot verify decoded capture frames.'); }
      return { started: true };
    })();
    starting = attempt;
    try { return await attempt; }
    catch (error) { stop(); throw error; }
    finally { if (starting === attempt) starting = null; }
  }
  function readFrame(_time, metadata) {
    callbackId = null;
    if (!pending) return;
    const track = stream?.getVideoTracks()[0];
    if (!track || track.readyState !== 'live' || track.muted) { cancelPending(`Dota video capture is not available. ${BORDERLESS}`); return; }
    // Await a newly decoded frame instead of reading the same cached video
    // texture three times. Identical pixels are valid in a stationary draft.
    if (!(metadata.presentedFrames > lastSequence) || !(metadata.mediaTime > lastMediaTime) || video.readyState < 2) {
      callbackId = video.requestVideoFrameCallback(readFrame);
      return;
    }
    const width = video.videoWidth, height = video.videoHeight;
    if (!width || !height) { callbackId = video.requestVideoFrameCallback(readFrame); return; }
    const ratio = Math.min(1920 / width, 1080 / height, 1);
    const frameHeight = Math.max(1, Math.round(height * ratio));
    const frameWidth = Math.max(1, Math.round(width * ratio));
    const rows = pending.strip ? Math.ceil(frameHeight * 0.15) : frameHeight;
    if (canvas.width !== frameWidth) canvas.width = frameWidth;
    if (canvas.height !== rows) canvas.height = rows;
    try {
      context.drawImage(video, 0, 0, width, height * rows / frameHeight, 0, 0, frameWidth, rows);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height, { colorSpace: 'srgb', pixelFormat: 'rgba-unorm8' });
      let sourceColorSpace = null;
      if (typeof VideoFrame === 'function') {
        const nativeFrame = new VideoFrame(video);
        try { sourceColorSpace = nativeFrame.colorSpace?.toJSON?.() || null; }
        finally { nativeFrame.close(); }
      }
      const request = pending;
      const frame = { width: frameWidth, height: frameHeight, rows, data: pixels.data,
        dataUrl: pending.strip ? undefined : canvas.toDataURL('image/png'), pixelFormat: 'rgba', colorSpace: 'srgb', sourceColorSpace, frameSequence: metadata.presentedFrames,
        mediaTime: metadata.mediaTime, capturedAt: Date.now() };
      if (request.strip && request.bans) {
        try { frame.banCrop = chatCrop(width, height, frame.capturedAt); } catch { /* Portraits still work without OCR. */ }
      } else if (request.strip) previousChat = null;
      clearTimeout(request.timer);
      pending = null;
      lastSequence = metadata.presentedFrames;
      lastMediaTime = metadata.mediaTime;
      window.captureBridge.frame(request.id, frame);
    } catch (error) { cancelPending(`Dota pixels could not be decoded: ${error.message}`); }
  }
  window.captureBridge.onCommand(command => {
    if (command.type !== 'frame') return;
    if (pending) { window.captureBridge.error(command.id, 'Another Dota frame is still being captured.'); return; }
    const track = stream?.getVideoTracks()[0];
    if (!track || track.readyState !== 'live' || track.muted) { window.captureBridge.error(command.id, `Dota video stream is not available. ${BORDERLESS}`); return; }
    pending = { id: command.id, strip: command.strip === true, bans: command.bans === true, timer: setTimeout(() => cancelPending(`No new Dota video frame arrived. ${BORDERLESS}`), 4000) };
    callbackId = video.requestVideoFrameCallback(readFrame);
  });
  globalThis.dotaCapture = Object.freeze({ start, stop });
  window.addEventListener('beforeunload', () => stop());
})();
