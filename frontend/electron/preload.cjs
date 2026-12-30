const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('omnicutDesktop', {
  isElectron: true,
  platform: process.platform,
  selectDirectory: (defaultPath) => ipcRenderer.invoke('omnicut:selectDirectory', defaultPath),
  selectMediaFiles: () => ipcRenderer.invoke('omnicut:selectMediaFiles'),
  revealInExplorer: (targetPath) => ipcRenderer.invoke('omnicut:revealInExplorer', targetPath),
  setTitleBarOverlay: (options) => ipcRenderer.invoke('omnicut:setTitleBarOverlay', options),
  listCaptureSources: () => ipcRenderer.invoke('omnicut:listCaptureSources'),
  setPreferredCaptureSource: (sourceId) =>
    ipcRenderer.invoke('omnicut:setPreferredCaptureSource', sourceId),
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return file?.path || '';
    }
  },
});
