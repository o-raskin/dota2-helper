'use strict';

(() => {
  const video = document.getElementById('capture-video');
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true, alpha: false, colorSpace: 'srgb', colorType: 'unorm8' });
  // Dota lays the pregame chat out in a centred 1920 x 1080 coordinate space.
  // Include a margin for the different 16:10 / 4:3 layouts and UI scaling.
  function chatCrop(width, height) {
    const scale = height / 1080;
    const ratio = width / height;
    // #Chat is left of #GridTeamComp in #BottomPanels. The right inset
    // belongs to the whole row, not to the chat itself.
    const inset = ratio >= 1.7 ? 200 : ratio >= 1.5 ? 103 : 12;
    const composition = ratio >= 1.5 ? 383 : 330;
    const rowRight = Math.min(width, width / 2 + 960 * scale) - inset * scale;
    const chatRight = rowRight - (composition + 8) * scale;
    const left = Math.max(0, chatRight - 577 * scale);
    const right = Math.min(width, chatRight + 28 * scale);
    const panel = document.createElement('canvas');
    panel.width = 1210;
    panel.height = 488;
    const ctx = panel.getContext('2d', { alpha: false, colorSpace: 'srgb' });
    ctx.filter = 'grayscale(1) contrast(1.5)';
    ctx.drawImage(video, left, height - 256 * scale, right - left, 244 * scale, 0, 0, panel.width, panel.height);
    return panel.toDataURL('image/png').split(',')[1];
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
        try { frame.banCrop = chatCrop(width, height); } catch { /* Portraits still work without OCR. */ }
      }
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
