const { contextBridge, ipcRenderer } = require('electron');
const invoke = (name, value) => ipcRenderer.invoke(`desk:${name}`, value);
contextBridge.exposeInMainWorld('draftDesk', Object.freeze({
  getSnapshot: () => invoke('snapshot'),
  getDotaFonts: () => invoke('dota-fonts'),
  prepareHero: (id, draftKey) => invoke('prepare-hero', { id, draftKey }),
  updateState: patch => invoke('update', patch),
  parseBans: text => invoke('parse-bans', text),
  importBans: (ids, draftKey) => invoke('import-bans', { ids, draftKey }),
  setOpponentProfiles: profiles => invoke('opponent-profiles', profiles),
  opponentCards: (matchId, retry = false) => invoke('opponent-cards', { matchId, retry }),
  openProfile: (accountId, site) => invoke('open-profile', { accountId, site }),
  clearDraft: () => invoke('clear-draft'),
  rescanLayouts: () => invoke('rescan'),
  importLayout: selection => invoke('import', selection),
  setHeroRoles: (heroId, positions) => invoke('hero-roles', { heroId, positions }),
  dismissInsight: key => invoke('dismiss-insight', key),
  setMyHero: heroId => invoke('my-hero', heroId),
  setMySlot: slot => invoke('my-slot', slot),
  chooseLayoutFile: () => invoke('file'),
  getPrompt: style => invoke('prompt', style),
  copyPrompt: style => invoke('copy', style),
  copyHero: id => invoke('copy-hero', id),
  // The chosen assistant (ChatGPT through the Codex CLI, or Claude through Claude Code)
  // answers in the background; the answer arrives in the snapshot.
  askAI: () => invoke('chat'),
  stopAI: () => invoke('chat-cancel'),
  listAdvice: () => invoke('advice-list'),
  getAdvice: id => invoke('advice-entry', id),
  analyzeMatch: matchId => invoke('analyze-match', matchId),
  cancelReview: () => invoke('cancel-review'),
  // provider: 'chatgpt' or 'claude'. Each keeps its own sign-in.
  aiRefresh: provider => invoke('ai-refresh', provider),
  listModels: provider => invoke('ai-models', provider),
  aiSignIn: (provider, options = {}) => invoke('ai-sign-in', { provider, console: options?.console === true }),
  aiCancelSignIn: provider => invoke('ai-cancel-sign-in', provider),
  aiOpenSignIn: provider => invoke('ai-open-sign-in', provider),
  aiSubmitCode: (provider, code) => invoke('ai-sign-in-code', { provider, code }),
  aiSignOut: provider => invoke('ai-sign-out', provider),
  aiSwitch: provider => invoke('ai-switch', provider),
  setMiniWindow: on => invoke('mini', on),
  getTimings: heroId => invoke('timings', heroId),
  itemPlan: params => invoke('item-plan', params),
  markEnemyItem: (key, session) => invoke('mark-enemy-item', { key, session }),
  reviewDraft: key => invoke('review', key),
  installGsi: () => invoke('gsi'),
  refreshStats: () => invoke('stats'),
  openDotabuff: () => invoke('dotabuff'),
  // STRATZ: the token goes to the main process once; the window never reads it back.
  stratzConnect: token => invoke('stratz-connect', token),
  stratzDisconnect: () => invoke('stratz-disconnect'),
  setStratzBracket: bracket => invoke('stratz-bracket', bracket),
  refreshStratz: () => invoke('stratz-refresh'),
  stratzItems: (heroId, role) => invoke('stratz-items', { heroId, role }),
  openStratzTokenPage: () => invoke('stratz-token-page'),
  captureDota: () => invoke('capture'),
  getVisionFrame: () => invoke('vision-frame'),
  setVisionEnabled: enabled => invoke('vision-enabled', enabled),
  saveVisionCalibration: calibration => invoke('vision-calibrate', calibration),
  resetVisionCalibration: () => invoke('vision-reset'),
  scanVisionOnce: () => invoke('vision-scan'),
  copyCapture: () => invoke('copy-capture'),
  onSnapshot: callback => {
    const listener = (_event, snapshot) => callback(snapshot);
    ipcRenderer.on('desk:snapshot', listener);
    return () => ipcRenderer.removeListener('desk:snapshot', listener);
  }
}));
