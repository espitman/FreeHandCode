const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("api", {
  models: () => ipcRenderer.invoke("models"),
  usage: () => ipcRenderer.invoke("usage"),
  version: () => ipcRenderer.invoke("version"),
  load: () => ipcRenderer.invoke("load"),
  save: (data) => ipcRenderer.invoke("save", data),
  choose: () => ipcRenderer.invoke("choose"),
  send: (data) => ipcRenderer.invoke("send", data),
  stop: () => ipcRenderer.invoke("stop"),
  unqueue: (data) => ipcRenderer.invoke("unqueue", data),
  editQueue: (data) => ipcRenderer.invoke("edit-queue", data),
  reorderQueue: (data) => ipcRenderer.invoke("reorder-queue", data),
  rewind: (data) => ipcRenderer.invoke("rewind", data),
  takeLink: () => ipcRenderer.invoke("take-link"),
  onDeepLink: (callback) => ipcRenderer.on("open-chat", (_, id) => callback(id)),
  onEvent: (callback) => {
    ipcRenderer.on("event", (_, event) => callback(event));
  },
});
