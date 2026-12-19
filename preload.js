const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('panoWindow', {
  control: (action) => ipcRenderer.send('window-control', action),
  flushAndClose: (jsonString) => ipcRenderer.send('save-and-close-now', jsonString),
  onFlushBeforeClose: (callback) => {
    ipcRenderer.on('flush-before-close', () => callback());
  },
  getAutoStart: () => ipcRenderer.invoke('get-auto-start'),
  setAutoStart: (enabled) => ipcRenderer.send('set-auto-start', enabled)
});
