const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('patch', {
  detect: id => ipcRenderer.invoke('patch:detect', id),
  choose: id => ipcRenderer.invoke('patch:choose', id),
  install: id => ipcRenderer.invoke('patch:install', id),
  shortcut: id => ipcRenderer.invoke('patch:shortcut', id),
  onProgress: callback => ipcRenderer.on('patch:progress', (_, status, percent) => callback(status, percent)),
  windowAction: action => ipcRenderer.invoke('window:action', action),
  onMaximized: callback => ipcRenderer.on('window:maximized', (_, value) => callback(value)),
});
