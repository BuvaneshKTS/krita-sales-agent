const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('salesAgentDesktop', {
  isDesktop: true,
  openDataFolder: () => ipcRenderer.invoke('sales-agent:open-data-folder'),
});
