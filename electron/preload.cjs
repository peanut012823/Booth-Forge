const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('boothAPI', {
  getSaveDirectory: () => ipcRenderer.invoke('booth:get-save-directory'),
  savePhoto: (payload) => ipcRenderer.invoke('booth:save-photo', payload),
  printPhoto: (payload) => ipcRenderer.invoke('booth:print-photo', payload),
  openFolder: (folderPath) => ipcRenderer.invoke('booth:open-folder', folderPath),
  getNetworkInfo: () => ipcRenderer.invoke('booth:get-network-info'),
  getDisplays: () => ipcRenderer.invoke('booth:get-displays'),
  openGuestDisplay: (displayId) => ipcRenderer.invoke('booth:open-guest-display', displayId),
  updateGuestDisplay: (state) => ipcRenderer.invoke('booth:update-guest-display', state),
  openLayoutDesigner: () => ipcRenderer.invoke('booth:open-layout-designer'),
  onGuestDisplayUpdate: (callback) => { const listener = (_event, state) => callback(state); ipcRenderer.on('booth:guest-display-update', listener); return () => ipcRenderer.removeListener('booth:guest-display-update', listener); },
  publishPhoto: (payload) => ipcRenderer.invoke('booth:publish-photo', payload),
  publishSessions: (sessions) => ipcRenderer.invoke('booth:publish-sessions', sessions),
  onPhoneFrame: (callback) => {
    const listener = (_event, dataUrl) => callback(dataUrl);
    ipcRenderer.on('booth:phone-frame', listener);
    return () => ipcRenderer.removeListener('booth:phone-frame', listener);
  },
  onPhonePhoto: (callback) => {
    const listener = (_event, dataUrl) => callback(dataUrl);
    ipcRenderer.on('booth:phone-photo', listener);
    return () => ipcRenderer.removeListener('booth:phone-photo', listener);
  },
  isElectron: true
});
