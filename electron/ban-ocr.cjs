'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { parseBanMessages } = require('../core/ban-messages.cjs');

// One local Windows OCR process. Neither images nor OCR output are written to disk.
// A slow or unavailable recognizer must never stall the 5 Hz portrait reader.
function createBanReader() {
  let child, pending, buffer = '', next = 0, idle;
  function close() {
    clearTimeout(idle);
    if (pending) {
      clearTimeout(pending.timeout);
      pending.resolve(null);
      pending = null;
    }
    const old = child;
    child = null;
    old?.kill();
    buffer = '';
  }
  function launch() {
    const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const script = fs.readFileSync(path.join(__dirname, 'ban-ocr.ps1'), 'utf8');
    // The command is fixed, including inside app.asar. Pixels travel only via stdin.
    const proc = spawn(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
      { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    child = proc;
    function failed() {
      if (child !== proc) return;
      next = Date.now() + 30000;
      close();
    }
    proc.once('error', failed);
    proc.once('exit', failed);
    proc.stdin.on('error', failed);
    proc.stdout.setEncoding('utf8').on('data', chunk => {
      if (child !== proc || !pending) return;
      buffer += chunk;
      if (buffer.length > 32768) return failed();
      if (!buffer.includes('\n')) return;
      try {
        const rows = JSON.parse(buffer);
        const ids = parseBanMessages(rows.join('\n'), pending.heroes, { ocr: true });
        clearTimeout(pending.timeout);
        pending.resolve(ids);
        pending = null;
        buffer = '';
        idle = setTimeout(close, 12000);
        idle.unref();
      } catch { failed(); }
    });
  }
  function ready() { return !pending && Date.now() >= next; }
  function read(png, heroes) {
    if (!ready() || !Buffer.isBuffer(png) || !png.length || png.length > 4 * 1024 * 1024) return Promise.resolve(null);
    clearTimeout(idle);
    // The capture renderer has already filtered unchanged frames. Allow
    // confirmation on the next portrait scan, with just one request in flight.
    next = Date.now() + 180;
    return new Promise(resolve => {
      pending = { heroes, resolve, timeout: setTimeout(() => { next = Date.now() + 30000; close(); }, 6500) };
      try {
        if (!child) launch();
        child.stdin.write(png.toString('base64') + '\n');
      } catch { next = Date.now() + 30000; close(); }
    });
  }
  return { ready, read, close };
}

module.exports = { createBanReader };
