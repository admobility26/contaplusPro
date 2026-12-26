"use strict";
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("contaPlusLocalAI", {
  listModels: provider => ipcRenderer.invoke("local-ai:list", provider),
  interpret: input => ipcRenderer.invoke("local-ai:interpret", input),
  plan: input => ipcRenderer.invoke("local-ai:plan", input),
  setup: action => ipcRenderer.invoke("local-ai:setup", action),
  pull: model => ipcRenderer.invoke("local-ai:pull", model),
  downloadStatus: () => ipcRenderer.invoke("local-ai:pull-status"),
  cancelPull: () => ipcRenderer.invoke("local-ai:cancel-pull"),
});
