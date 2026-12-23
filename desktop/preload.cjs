"use strict";
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("contaPlusLocalAI", {
  listModels: provider => ipcRenderer.invoke("local-ai:list", provider),
  interpret: input => ipcRenderer.invoke("local-ai:interpret", input),
});
