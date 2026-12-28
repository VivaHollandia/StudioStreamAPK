'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('studystreamDesktop', {
  isDesktop: true,
  platform: process.platform,
  arch: process.arch,
  openMediaFolder: () => ipcRenderer.invoke('studystream:open-media-folder'),
  getAppVersion: () => ipcRenderer.invoke('studystream:get-app-version'),
  checkForDesktopUpdate: (options) =>
    ipcRenderer.invoke('studystream:check-desktop-update', options),
  downloadAndInstallDesktopUpdate: (options) =>
    ipcRenderer.invoke('studystream:download-install-desktop-update', options),
  onUpdateProgress: (listener) => {
    if (typeof listener !== 'function') return () => {};
    const wrapped = (_event, payload) => listener(payload);
    ipcRenderer.on('studystream:update-progress', wrapped);
    return () => ipcRenderer.removeListener('studystream:update-progress', wrapped);
  },
});
