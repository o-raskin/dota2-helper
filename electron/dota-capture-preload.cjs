'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('captureBridge', Object.freeze({
  onCommand(callback) {
    if (typeof callback !== 'function') return;
    ipcRenderer.on('draftdesk-capture:command', (_event, command) => {
      if (command?.type === 'frame' && typeof command.id === 'string' && command.id.length <= 80) callback({ type: 'frame', id: command.id, strip: command.strip === true, bans: command.bans === true });
    });
  },
  frame(id, frame) { if (typeof id === 'string' && id.length <= 80) ipcRenderer.send('draftdesk-capture:result', { id, frame }); },
  error(id, message) { if (typeof id === 'string' && id.length <= 80) ipcRenderer.send('draftdesk-capture:result', { id, error: String(message).slice(0, 500) }); },
}));
