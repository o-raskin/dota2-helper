'use strict';
const { app } = require('electron');
const { createDotaCapture } = require('./dota-capture.cjs');
const fs = require('node:fs');
const path = require('node:path');

let service;
app.whenReady().then(async () => {
  service = createDotaCapture({ testMode: true, onDebug: event => console.log(JSON.stringify(event)) });
  const countOption = process.argv.find(value => value.startsWith('--frames='));
  const count = countOption ? Math.max(1, Math.min(10, Number(countOption.slice('--frames='.length)) || 1)) : 3;
  for (let index = 0; index < count; index++) {
    const started = Date.now();
    try {
      const frame = await service.capture();
      const output = process.argv.find(value => value.startsWith('--output='));
      if (index === 0 && output) fs.writeFileSync(path.resolve(output.slice('--output='.length)), Buffer.from(frame.dataUrl.split(',')[1], 'base64'));
      console.log(JSON.stringify({ index, ok: true, width: frame.width, height: frame.height, frameSequence: frame.frameSequence,
        mediaTime: frame.mediaTime, sourceId: frame.sourceId, colorSpace: frame.colorSpace, sourceColorSpace: frame.sourceColorSpace, bytes: frame.data.byteLength, elapsed: Date.now() - started }));
    } catch (error) { console.log(JSON.stringify({ index, ok: false, name: error.name, message: error.message, elapsed: Date.now() - started })); break; }
  }
}).catch(error => console.error(error)).finally(() => { service?.close(); app.quit(); });
