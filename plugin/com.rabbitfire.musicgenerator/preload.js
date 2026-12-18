const { contextBridge, ipcRenderer } = require('electron/renderer');

contextBridge.exposeInMainWorld('mg', {
  connStatus: () => ipcRenderer.invoke('conn:status'),
  connSave: (raw) => ipcRenderer.invoke('conn:save', raw),
  connClear: () => ipcRenderer.invoke('conn:clear'),
  connInspect: () => ipcRenderer.invoke('conn:inspect'),
  settingsLoad: () => ipcRenderer.invoke('settings:load'),
  settingsSave: (patch) => ipcRenderer.invoke('settings:save', patch),
  resolveInfo: () => ipcRenderer.invoke('resolve:info'),
  setTarget: (dir) => ipcRenderer.invoke('target:set', dir),
  chooseFolder: (start) => ipcRenderer.invoke('dialog:folder', start),
  suggestScene: (count) => ipcRenderer.invoke('scene:suggest', count),
  generate: (req) => ipcRenderer.invoke('generate:start', req),
  libraryList: () => ipcRenderer.invoke('library:list'),
  libraryFetch: (ids, place) => ipcRenderer.invoke('library:fetch', ids, place),
  cancel: () => ipcRenderer.invoke('generate:cancel'),
  onEvent: (fn) => ipcRenderer.on('generate:event', (_e, ev) => fn(ev)),
});
