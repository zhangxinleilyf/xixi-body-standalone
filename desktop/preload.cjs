const { contextBridge, ipcRenderer } = require('electron');

const call = (channel) => (...args) => ipcRenderer.invoke('desktop:' + channel, ...args);

contextBridge.exposeInMainWorld('loopBodyDesktop', {
  state: call('state'), open: call('open'), close: call('close'), detect: call('detect'), stopDetect: call('stop-detect'), resetDetect: call('reset-detect'), start: call('start'), stop: call('stop'), reconnect: call('reconnect'),
  forget: call('forget'),
  onCandidates: (listener) => ipcRenderer.on('desktop:candidates', (_, rows) => listener(rows)),
  onTheme: (listener) => ipcRenderer.on('desktop:theme', (_, theme) => listener(theme)),
  onStatus: (listener) => ipcRenderer.on('desktop:status', (_, message) => listener(message)),
});
