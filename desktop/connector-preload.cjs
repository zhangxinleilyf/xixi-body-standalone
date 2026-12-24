const { contextBridge, ipcRenderer } = require('electron');

// Hosted UI can read coarse status and its bound device ID, open trusted settings, or request a user-initiated
// retry of its existing binding. It cannot supply CLI paths, provider options or tokens.
if (process.isMainFrame && ['win32', 'darwin'].includes(process.platform)) {
  window.addEventListener('DOMContentLoaded', () => {
    const root = document.documentElement;
    const syncTheme = () => {
      void ipcRenderer.invoke('connector:theme', root.dataset.theme).catch(() => {});
    };
    new MutationObserver(syncTheme).observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    syncTheme();
  }, { once: true });

  contextBridge.exposeInMainWorld('loopBodyConnector', {
    platform: process.platform,
    open: () => ipcRenderer.invoke('connector:open', document.documentElement.dataset.theme),
    state: () => ipcRenderer.invoke('connector:state'),
    reconnectState: () => ipcRenderer.invoke('connector:reconnect-state'),
    reconnect: () => {
      if (!navigator.userActivation?.isActive) return Promise.reject(new Error('请点击手动重连按钮。'));
      return ipcRenderer.invoke('connector:reconnect');
    },
    subscribe(listener) {
      const update = (_, phase) => listener(phase);
      ipcRenderer.on('connector:phase', update);
      return () => ipcRenderer.removeListener('connector:phase', update);
    },
  });
}
