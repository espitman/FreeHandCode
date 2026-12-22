const { contextBridge, ipcRenderer, webUtils } = require("electron");
contextBridge.exposeInMainWorld("api", {
  suggestNext: data => ipcRenderer.invoke("suggest-next", data),
  cancelSuggestion: () => ipcRenderer.send("cancel-suggestion"),
  summarizeProgress: data => ipcRenderer.invoke("task-progress", data),
  computer: action => ipcRenderer.invoke("computer", action),
  models: () => ipcRenderer.invoke("models"),
  usage: () => ipcRenderer.invoke("usage"),
  chatStats: (session) => ipcRenderer.invoke("chat-stats", session),
  version: () => ipcRenderer.invoke("version"),
  listSkills: (cwd) => ipcRenderer.invoke("list-skills", cwd),
  gitStatus: (cwd) => ipcRenderer.invoke("git-status", cwd),
  gitDiff: (cwd, file) => ipcRenderer.invoke("git-diff", cwd, file),
  openExternal: (url) => ipcRenderer.invoke("open-external", url),
  openPath: (target) => ipcRenderer.invoke("open-path", target),
  storeImage: (dataUrl) => ipcRenderer.invoke("store-image", dataUrl),
  load: () => ipcRenderer.invoke("load"),
  save: (data) => ipcRenderer.invoke("save", data),
  choose: () => ipcRenderer.invoke("choose"),
  pickAttachments: () => ipcRenderer.invoke("pick-attachments"),
  attachmentInfo: (paths) => ipcRenderer.invoke("attachment-info", paths),
  readImage: (src, cwd) => ipcRenderer.invoke("read-image", src, cwd),
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file) || "";
    } catch {
      return "";
    }
  },
  send: (data) => ipcRenderer.invoke("send", data),
  agentState: () => ipcRenderer.invoke("agent-state"),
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
