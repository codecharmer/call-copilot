const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('spike', {
  micPermission: () => ipcRenderer.invoke('mic-permission'),
  playTone: (kind) => ipcRenderer.invoke('play-tone', kind),
  openPrivacySettings: () => ipcRenderer.invoke('open-privacy-settings'),
  saveReport: (json) => ipcRenderer.invoke('save-report', json),
});
