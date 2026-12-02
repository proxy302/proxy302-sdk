const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('proxy302', {
  saveKey: apiKey => ipcRenderer.invoke('proxy302:save-key', apiKey),
  countries: () => ipcRenderer.invoke('proxy302:countries'),
  prices: () => ipcRenderer.invoke('proxy302:prices'),
  balance: () => ipcRenderer.invoke('proxy302:balance'),
  dynamic: country => ipcRenderer.invoke('proxy302:dynamic', country),
  buy: order => ipcRenderer.invoke('proxy302:buy', order),
});
