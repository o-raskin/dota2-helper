const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('onTimingCard', callback => {
  ipcRenderer.on('timing-card', (_event, card) => callback(card));
});
contextBridge.exposeInMainWorld('timingThreat', (key, session) => ipcRenderer.send('timing-threat', { key, session }));
