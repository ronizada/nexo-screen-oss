'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('nexoSplash', Object.freeze({
  onState: callback => ipcRenderer.on('splash:state', (_event, payload) => callback(payload)),
  retry: () => ipcRenderer.invoke('splash:retry'),
  skip: () => ipcRenderer.invoke('splash:skip'),
  close: () => ipcRenderer.invoke('splash:close'),
  ready: () => ipcRenderer.invoke('splash:ready'),
}));
