const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  pickDirectory: (defaultPath) => ipcRenderer.invoke('dialog:pick-directory', defaultPath || ''),
  pickFiles: (defaultPath) => ipcRenderer.invoke('dialog:pick-files', defaultPath || ''),
  getPathForFile: (file) => {
    try { return webUtils.getPathForFile(file) || ''; } catch { return ''; }
  },
  getInfo: () => ipcRenderer.invoke('app:info'),
  openWindow: (bookId, opts) => ipcRenderer.invoke('window:open', bookId, opts || {}),
  setCloseToTray: (flag) => ipcRenderer.invoke('app:set-close-to-tray', !!flag),
  setAlwaysOnTop: (flag) => ipcRenderer.invoke('window:set-always-on-top', !!flag),
  setMini: (flag) => ipcRenderer.invoke('window:set-mini', !!flag),
  getWindowState: () => ipcRenderer.invoke('window:state'),
  onTrayAction: (cb) => {
    if (typeof cb !== 'function') return;
    ipcRenderer.on('app:tray-action', (_e, action) => cb(action));
  }
});
