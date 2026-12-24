const { contextBridge, ipcRenderer } = require('electron');

// The hosted UI can show the local window and read its coarse status only.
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
    subscribe(listener) {
      const update = (_, phase) => listener(phase);
      ipcRenderer.on('connector:phase', update);
      return () => ipcRenderer.removeListener('connector:phase', update);
    },
  });
}
