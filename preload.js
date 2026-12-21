const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('panoWindow', {
  control: (action) => ipcRenderer.send('window-control', action),
  syncState: (jsonString) => ipcRenderer.send('sync-state-snapshot', jsonString),
  flushAndClose: (jsonString) => ipcRenderer.send('save-and-close-now', jsonString),
  onFlushBeforeClose: (callback) => {
    ipcRenderer.on('flush-before-close', () => callback());
  },
  getAutoStart: () => ipcRenderer.invoke('get-auto-start'),
  setAutoStart: (enabled) => ipcRenderer.send('set-auto-start', enabled),
  openOverlayAlert: (payload) => ipcRenderer.send('open-overlay-alert', payload),
  onAlertAction: (callback) => {
    ipcRenderer.on('alert-action-from-overlay', (_event, data) => callback(data));
  },
  onSyncFromMain: (callback) => {
    ipcRenderer.on('sync-state-from-main', (_event, jsonString) => callback(jsonString));
  }
});
