'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('studystreamDesktop', {
  isDesktop: true,
  platform: process.platform,
  openMediaFolder: () => ipcRenderer.invoke('studystream:open-media-folder'),
});
