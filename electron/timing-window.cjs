'use strict';

const path = require('node:path');
const { BrowserWindow, screen, ipcMain } = require('electron');

// Only an explicit shortcut temporarily enables clicks in the item picker.
// It has no draft commands and cannot take keyboard focus.
function createTimingWindow({ backgroundTest, mark } = {}) {
  let win, ready = false, latest, displayId, timer, picking = false, height;
  const width = 304;
  function picker(open) {
    clearTimeout(timer);
    picking = open;
    win?.setIgnoreMouseEvents(!open);
    if (open) timer = setTimeout(() => picker(false), 12000);
    paint();
  }
  function togglePicker() {
    if (latest?.options?.length && ready) picker(!picking);
  }
  ipcMain.on('timing-threat', (event, data) => {
    if (!win || !latest || !picking || event.sender !== win.webContents ||
        event.senderFrame !== win.webContents.mainFrame || data?.session !== latest.session) return;
    if (data.key === 'close') return picker(false);
    if (latest.options.some(option => option.key === data.key)) {
      mark(data);
      picker(true);
    }
  });
  function position() {
    if (!win || !latest) return;
    const display = screen.getAllDisplays().find(d => d.id === displayId) ||
      screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    displayId = display.id;
    const area = display.workArea;
    const x = latest.side === 'left' ? 12 : area.width - width - 12;
    win.setBounds({ width, height, x: area.x + x, y: area.y + Math.round(area.height * .19) });
  }
  function paint() {
    if (!ready || !latest || !win) return;
    const { options, ...card } = latest;
    const nextHeight = picking ? 250 : card.plan || card.start ? 222 : 166;
    if (height !== nextHeight || !win.isVisible()) {
      height = nextHeight;
      position();
    }
    win.webContents.send('timing-card', picking ? { options, enemies: card.sample.enemies, session: card.session, locale: card.locale } : card);
    if (!backgroundTest && !win.isVisible()) win.showInactive();
  }
  function render(card) {
    const previous = latest;
    latest = card;
    if (picking && (!card || previous?.session !== card.session || !card.options?.length)) picker(false);
    if (!card) {
      displayId = null;
      win?.hide();
      return;
    }
    if (!win) {
      height = card.plan || card.start ? 222 : 166;
      win = new BrowserWindow({ width, height, frame: false, show: false, resizable: false, focusable: false,
        skipTaskbar: true, fullscreenable: false, minimizable: false, maximizable: false, backgroundColor: '#0f171f',
        title: 'Draft Desk · Timings', webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false,
          preload: path.join(__dirname, 'timing-preload.cjs') } });
      win.setIgnoreMouseEvents(true);
      win.setAlwaysOnTop(true, 'screen-saver');
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      win.webContents.on('will-navigate', event => event.preventDefault());
      win.on('closed', () => { clearTimeout(timer); picking = false; win = null; ready = false; });
      win.webContents.on('did-finish-load', () => { ready = true; paint(); });
      win.loadFile(path.join(__dirname, '../ui/timing.html')).catch(() => win?.destroy());
    } else {
      if (card.side !== previous?.side) position();
      paint();
    }
  }
  screen.on('display-removed', position);
  screen.on('display-metrics-changed', position);
  return { render, togglePicker };
}

module.exports = { createTimingWindow };
