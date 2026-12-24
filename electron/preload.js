// Sichere Brücke zwischen Oberfläche und Hauptprozess
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('native', {
  isDesktop: true,
  platform: process.platform,
  saveFile: (opts) => ipcRenderer.invoke('save-file', opts),
  saveFiles: (opts) => ipcRenderer.invoke('save-files', opts),
  openFile: (opts) => ipcRenderer.invoke('open-file', opts),
  writeProject: (path, data) => ipcRenderer.invoke('write-project', { path, data }),
  recentProjects: () => ipcRenderer.invoke('recent-projects'),
  openRecent: (p) => ipcRenderer.invoke('open-recent', p),
  getSettings: () => ipcRenderer.invoke('get-settings'),
  setSettings: (patch) => ipcRenderer.invoke('set-settings', patch),
  pickAseprite: () => ipcRenderer.invoke('pick-aseprite'),
  asepriteEdit: (key, png) => ipcRenderer.invoke('aseprite-edit', { key, png }),
  asepriteStop: (key) => ipcRenderer.invoke('aseprite-stop', { key }),
  asepriteConvert: () => ipcRenderer.invoke('aseprite-convert'),
  onAsepriteUpdated: (cb) => ipcRenderer.on('aseprite-updated', (_e, d) => cb(d)),
  onAsepriteError: (cb) => ipcRenderer.on('aseprite-error', (_e, d) => cb(d)),
  showInFolder: (p) => ipcRenderer.invoke('show-in-folder', p),
  openExternal: (u) => ipcRenderer.invoke('open-external', u),
  aiRequest: (id, req) => ipcRenderer.invoke('ai-request', { id, ...req }),
  appVersion: () => ipcRenderer.invoke('app-version'),
  updateCheck: () => ipcRenderer.invoke('update-check'),
  updateInstall: () => ipcRenderer.invoke('update-install'),
  onUpdateProgress: (cb) => ipcRenderer.on('update-progress', (_e, p) => cb(p)),
  aiAbort: (id) => ipcRenderer.invoke('ai-abort', id),
  onAIChunk: (id, cb) => {
    const h = (_e, d) => { if (d.id === id) cb(d.text); };
    ipcRenderer.on('ai-chunk', h);
    return () => ipcRenderer.removeListener('ai-chunk', h);
  },
});
