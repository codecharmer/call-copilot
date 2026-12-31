const { contextBridge, ipcRenderer } = require('electron');

const on = (channel) => (listener) => {
  ipcRenderer.on(channel, (_event, payload) => listener(payload));
};

contextBridge.exposeInMainWorld('spike', {
  micPermission: () => ipcRenderer.invoke('mic-permission'),
  openPrivacySettings: () => ipcRenderer.invoke('open-privacy-settings'),
  start: () => ipcRenderer.invoke('start'),
  stop: () => ipcRenderer.invoke('stop'),
  speak: () => ipcRenderer.invoke('speak'),
  sendAudio: (source, timestampMs, pcm) => ipcRenderer.send('audio', { source, timestampMs, pcm }),
  saveReport: (json) => ipcRenderer.invoke('save-report', json),
  onSegment: on('segment'),
  onState: on('state'),
  onFailure: on('failure'),
});
