const { Worker } = require('node:worker_threads');
const path = require('node:path');
const engine = require('../core/vision.cjs');

function createWorkerVisionEngine() {
  const worker = new Worker(path.join(__dirname, 'vision-worker.cjs'));
  worker.unref();
  let sequence = 0, stopped = false;
  const pending = new Map();
  const fail = error => { for (const request of pending.values()) request.reject(error); pending.clear(); };
  worker.on('error', fail);
  worker.on('exit', code => { if (code && !stopped) fail(new Error('The local recognition worker stopped. Restart Draft Desk.')); });
  worker.on('message', ({ id, value, error }) => {
    const request = pending.get(id); if (!request) return;
    pending.delete(id); if (error) request.reject(new Error(error)); else request.resolve(value);
  });
  const call = (type, data) => new Promise((resolve,reject)=> {
    if (stopped) { reject(new Error('Recognition worker is closed.')); return; }
    const id = ++sequence; pending.set(id,{resolve,reject}); worker.postMessage({id,type,...data});
  });
  return {
    validateCalibration: engine.validateCalibration,
    createTracker: engine.createTracker,
    prepareTemplates: templates => call('prepare',{templates}),
    warm: () => call('warm', {}),
    analyzeFrame: (frame, _prepared, calibration, options) => call('analyze', { frame: { width: frame.width, height: frame.height, rows: frame.rows, data: frame.data, pixelFormat: frame.pixelFormat }, calibration, options }),
    close: () => { stopped = true; fail(new Error('Recognition stopped.')); return worker.terminate(); }
  };
}
module.exports = { createWorkerVisionEngine };
