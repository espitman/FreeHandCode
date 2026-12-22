const { app, BrowserWindow, ipcMain, dialog, shell } = require("electron");
const fs = require("fs");
const path = require("path");
const bridge = require("./runner");
const {ensureProjectRules} = require("./project-rules");
const usage = require("./usage");
const git = require("./git");
const sessionStats = require("./session-stats");
const skills = require("./skills");

const file = (n) => path.join(app.getPath("userData"), n + ".json");
const read = (n, d) => {
  try {
    return JSON.parse(fs.readFileSync(file(n), "utf8"));
  } catch {
    return d;
  }
};
const write = (n, v) => {
  fs.writeFileSync(file(n) + ".tmp", JSON.stringify(v), { mode: 0o600 });
  fs.renameSync(file(n) + ".tmp", file(n));
};

let win = null;
let quitting = false;
let pendingLink = null;
// An explicit upgrade may overlap the old window only until it has closed.
const previousPid = Number(process.env.FREEHAND_PREVIOUS_PID);
delete process.env.FREEHAND_PREVIOUS_PID;
function previousRunning() {
  if (!Number.isSafeInteger(previousPid) || previousPid <= 1 || previousPid === process.pid) return false;
  try { process.kill(previousPid, 0); return true; } catch { return false; }
}
const replacing = previousRunning();
const primaryInstance = replacing || app.requestSingleInstanceLock();
if (!primaryInstance) app.quit();
// The packaged app starts as an accessory so Launch Services cannot create
// a second tile before Electron loads this file.
if (primaryInstance && !replacing && app.isPackaged && process.platform === "darwin") {
  app.setActivationPolicy("regular");
}
if (replacing) {
  // The old instance owns the Dock tile until the new window is ready.
  app.dock?.hide();
  const started = Date.now();
  const acquire = setInterval(() => {
    if (previousRunning()) {
      if (Date.now() - started > 90000) app.quit();
      return;
    }
    clearInterval(acquire);
    if (!app.requestSingleInstanceLock()) return app.quit();
    if (process.platform === "darwin") app.setActivationPolicy("regular");
  }, 250);
}
let busy = false;
let activeSession = null;
let starting = 0;
const approved = new Set(read("approved", []));

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 800,
    minHeight: 540,
    backgroundColor: "#070b13",
    titleBarStyle: "hidden",
    trafficLightPosition: { x: 11, y: 15 },
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, "preload.js"),
    },
  });
  win.loadFile(path.join(__dirname, "../ui/shell.html"));
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.webContents.on("will-redirect", (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
}

function emit(e) {
  if (e?.type === "go_charge") {
    const model = catalog.available().find(m => m.id === e.model);
    e.limit = model?.monthlyUsage?.[e.source];
  }
  if (quitting) return;
  if (e && e.type === "session" && e.id && busy) {
    activeSession = e.id;
  }
  if (e && (e.type === "idle" || e.type === "end")) {
    if (!e.session || e.session === activeSession || e.type === "end") {
      busy = false;
      activeSession = null;
    }
  }
  if (win && !win.isDestroyed()) win.webContents.send("event", e);
}
bridge.onEvent(emit);

function linkId(raw) {
  const match = /^freehand:\/\/(?:chat\/)?([^/?#]+)/i.exec(String(raw || ""));
  return match ? decodeURIComponent(match[1]) : null;
}
function handleLink(raw) {
  const id = linkId(raw);
  if (!id) return;
  pendingLink = id;
  if (win && !win.isDestroyed()) win.webContents.send("open-chat", id);
}
app.on("open-url", (event, url) => {
  event.preventDefault();
  handleLink(url);
});
app.on("second-instance", (_event, argv) => {
  const link = (argv || []).find((arg) => /^freehand:/i.test(arg));
  if (link) handleLink(link);
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});
if (primaryInstance) {
  if (process.defaultApp && process.argv.length >= 2)
    app.setAsDefaultProtocolClient("freehand", process.execPath, [
      path.resolve(process.argv[1]),
    ]);
  else app.setAsDefaultProtocolClient("freehand");
}

ipcMain.handle("take-link", () => {
  if (replacing && win?.isVisible()) {
    write("upgrade-ready", {pid: process.pid, version: app.getVersion(), previousPid});
  }
  const id = pendingLink;
  pendingLink = null;
  return id;
});
ipcMain.handle("load", () => {
  const chats = read("chats", []);
  const corrections = read("usage-repairs", {});
  for (const chat of chats) for (const message of chat.messages || []) {
    const old = message.taskUsage;
    if (!old?.direct || old.basis) continue;
    const repair = corrections[message.at];
    if (repair && repair.original === old.rolling && repair.session === chat.session) {
      message.taskUsage = repair.corrected;
    }
  }
  return chats;
});

ipcMain.handle("save", (_ev, chats) => {
  write("chats", Array.isArray(chats) ? chats : []);
  return true;
});

ipcMain.handle("choose", async () => {
  const r = await dialog.showOpenDialog(win, {
    properties: ["openDirectory", "createDirectory"],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  const folder = r.filePaths[0];
  ensureProjectRules(folder);
  approved.add(folder);
  write("approved", [...approved]);
  return folder;
});

const ATTACHMENT_TYPES = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};
function describeAttachment(filePath) {
  const full = path.resolve(String(filePath || ""));
  const name = path.basename(full) || full;
  let info;
  try {
    info = fs.statSync(full);
  } catch (e) {
    throw Error("Could not attach " + name + ": " + (e.code === "ENOENT" ? "not found" : e.message));
  }
  if (info.isDirectory()) return { kind: "folder", name, path: full, size: 0 };
  if (!info.isFile()) throw Error("Only files and folders can be attached: " + name);
  const type = ATTACHMENT_TYPES[path.extname(full).toLowerCase()] || "";
  if (type && info.size <= 4 * 1024 * 1024) {
    let data;
    try {
      data = fs.readFileSync(full).toString("base64");
    } catch (e) {
      throw Error("Could not read " + name + ": " + e.message);
    }
    return {
      kind: "image",
      name,
      path: full,
      size: info.size,
      type,
      data,
      src: "data:" + type + ";base64," + data,
    };
  }
  return { kind: "file", name, path: full, size: info.size };
}
async function describePaths(paths) {
  if (!Array.isArray(paths) || paths.length > 50) throw Error("Too many attachments");
  const out = [];
  for (const filePath of paths) out.push(describeAttachment(filePath));
  return out;
}
ipcMain.handle("pick-attachments", async () => {
  const r = await dialog.showOpenDialog(win, {
    properties: ["openFile", "openDirectory", "multiSelections"],
  });
  if (r.canceled || !r.filePaths.length) return [];
  return await describePaths(r.filePaths);
});
ipcMain.handle("attachment-info", async (_ev, paths) => await describePaths(paths));
const imageTypes = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".svg": "image/svg+xml",
};
ipcMain.handle("read-image", (_ev, src, cwd) => {
  let spec = String(src || "").trim();
  if (!spec) throw Error("No image path");
  if (/^data:image\//i.test(spec)) return spec;
  if (spec.startsWith("file://"))
    spec = decodeURIComponent(spec.slice("file://".length));
  const full = path.isAbsolute(spec)
    ? spec
    : path.resolve(typeof cwd === "string" && cwd ? cwd : app.getPath("home"), spec);
  const type = imageTypes[path.extname(full).toLowerCase()];
  if (!type) throw Error("Not an image: " + path.basename(full));
  const info = fs.statSync(full);
  if (!info.isFile()) throw Error("Not a file: " + path.basename(full));
  if (info.size > 20 * 1024 * 1024) throw Error("Image is too large");
  return "data:" + type + ";base64," + fs.readFileSync(full).toString("base64");
});

const catalog = require("./models");
const { route } = require("./auto");
const decisions = new Set();
const updateComputerModels = require("./computer")(read, write, catalog, () => win);
ipcMain.handle("models", async () => {
  const result = await catalog.list(read, write);
  updateComputerModels();
  return result;
});
const suggestNext = require("./suggestion");
let suggestionRequest;
ipcMain.on("cancel-suggestion", () => suggestionRequest?.abort());
ipcMain.handle("suggest-next", async (_event, data) => {
  if (busy || quitting) return;
  suggestionRequest?.abort();
  const controller = suggestionRequest = new AbortController();
  try {
    return await suggestNext(data, controller.signal);
  } catch {
    return undefined;
  } finally {
    if (suggestionRequest === controller) suggestionRequest = null;
  }
});
const summarizeProgress = require("./progress");
ipcMain.handle("task-progress", (_event, data) => {
  const session = activeSession;
  return busy ? summarizeProgress({...data, session: activeSession, stillActive: () => busy && activeSession === session}).catch(() => undefined) : undefined;
});
ipcMain.handle("usage", () => usage.get());
ipcMain.handle("chat-stats", (_ev, session) => sessionStats.chatStats(session));
ipcMain.handle("version", () => require("../package.json").version);
ipcMain.handle("list-skills", (_ev, cwd) => skills.list(typeof cwd === "string" && approved.has(cwd) ? cwd : ""));
ipcMain.handle("git-status", async (_ev, cwd) => {
  if (typeof cwd !== "string" || !approved.has(cwd))
    throw Error("Please reopen the project");
  return await git.status(cwd);
});
ipcMain.handle("git-diff", async (_ev, cwd, file) => {
  if (typeof cwd !== "string" || !approved.has(cwd))
    throw Error("Please reopen the project");
  return await git.diff(cwd, file);
});
ipcMain.handle("open-external", async (_ev, url) => {
  const target = String(url || "").trim();
  if (!/^https?:\/\//i.test(target)) throw Error("Only web links can be opened");
  await shell.openExternal(target);
  return true;
});
ipcMain.handle("open-path", async (_ev, target) => {
  const full = String(target || "").trim();
  if (!path.isAbsolute(full)) throw Error("Only files with a full path can be opened");
  if (!fs.existsSync(full)) throw Error("File not found: " + path.basename(full));
  const error = await shell.openPath(full);
  if (error) throw Error(error);
  return true;
});
ipcMain.handle("store-image", (_ev, dataUrl) => {
  const match = /^data:image\/(png|jpeg|jpg|gif|webp);base64,([A-Za-z0-9+/=\s]+)$/.exec(String(dataUrl || ""));
  if (!match) throw Error("Not a supported image");
  const dir = path.join(app.getPath("userData"), "sources");
  fs.mkdirSync(dir, { recursive: true });
  const ext = match[1] === "jpeg" ? "jpg" : match[1];
  const full = path.join(dir, Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8) + "." + ext);
  fs.writeFileSync(full, Buffer.from(match[2].replace(/\s+/g, ""), "base64"));
  return full;
});
ipcMain.handle("edit-queue", async (_ev, { session, cwd, queue_id, text } = {}) => {
  if (!session) throw Error("No session to edit the queue");
  if (cwd && !approved.has(cwd)) throw Error("Please reopen the project");
  return await bridge.editQueue({ session, cwd, queue_id, text });
});
ipcMain.handle("reorder-queue", async (_ev, { session, cwd, order } = {}) => {
  if (!session) throw Error("No session to reorder the queue");
  if (cwd && !approved.has(cwd)) throw Error("Please reopen the project");
  return await bridge.reorderQueue({ session, cwd, order });
});
ipcMain.handle("rewind", async (_ev, { session, cwd, n, what, userMessages, target } = {}) => {
  if (!session) throw Error("No session to rewind");
  if (cwd && !approved.has(cwd)) throw Error("Please reopen the project");
  const r = await bridge.rewind({ session, cwd, n, what, user_messages: userMessages, target });
  return r.result;
});
ipcMain.handle(
  "send",
  async (
    _ev,
    { cwd, prompt, session, model, effort, mode = "steer", images, files } = {},
  ) => {
    if (!approved.has(cwd)) throw Error("Please reopen the project");
    ensureProjectRules(cwd);
    const automatic = model === "auto" || effort === "auto";
    if (
      model !== "auto" &&
      !catalog.valid(model, effort === "auto" ? "" : effort)
    )
      throw Error("Select an available OpenCode Go model");
    if (busy && (!session || session !== activeSession)) {
      const live = await liveBusySessions();
      if (!live || (live.length > 0) || starting > 0) {
        if (live?.length) {
          busy = true;
          activeSession = live[0];
        }
      } else {
        busy = false;
        activeSession = null;
      }
    }
    if (busy && (!session || session !== activeSession))
      throw Error("Agent is busy in another chat");
    const wasBusy = busy;
    if (!busy) {
      suggestionRequest?.abort();
      busy = true;
      activeSession = session || null;
    }
    let ownsStart = false;
    try {
      if (!wasBusy) {
        ownsStart = true;
        starting++;
      }
      if (automatic) {
        const decision = new AbortController();
        decisions.add(decision);
        try {
          const resolved = await route(
            catalog.available(),
            { model, effort, prompt, images },
            decision.signal,
          );
          model = resolved.model;
          effort = resolved.effort;
          if (!catalog.valid(model, effort)) throw Error("Model unavailable");
          if (!wasBusy) emit({ type: "routed", session, ...resolved });
        } finally {
          decisions.delete(decision);
        }
      }
      const r = await bridge.send({
        cwd,
        prompt,
        session,
        model,
        effort,
        mode,
        images,
        files,
      });
      if (r.session) activeSession = r.session;
      return { ok: true, session: r.session, result: r.result };
    } catch (e) {
      if (!wasBusy) {
        busy = false;
        activeSession = null;
      }
      throw e;
    } finally {
      if (ownsStart) starting = Math.max(0, starting - 1);
    }
  },
);

async function liveBusySessions() {
  try {
    const result = await bridge.state();
    return Array.isArray(result.sessions) ? result.sessions : [];
  } catch {
    return null;
  }
}

ipcMain.handle("agent-state", async () => {
  const live = await liveBusySessions();
  if (!live) return { busy, activeSession };
  if (!live.length && starting > 0) return { busy: true, activeSession };
  busy = live.length > 0;
  activeSession = busy ? activeSession && live.includes(activeSession) ? activeSession : live[0] : null;
  return { busy, activeSession };
});

ipcMain.handle("stop", async () => {
  for (const d of decisions) d.abort(Error("Stopped"));
  if (activeSession) {
    try {
      await bridge.stop(activeSession);
    } catch {}
  }
  return true;
});

ipcMain.handle("unqueue", async (_ev, { session, text, queue_id } = {}) => {
  try {
    await bridge.unqueue(session || activeSession, text, queue_id);
  } catch {}
  return true;
});

app.whenReady().then(() => {
  if (primaryInstance) createWindow();
});
app.on("window-all-closed", () => {
  app.quit();
});

function restartQuitRequested() {
  try {
    const r = JSON.parse(
      fs.readFileSync(path.join(app.getPath("userData"), "restart-quit.json"), "utf8"),
    );
    if (r?.pid !== process.pid || Date.now() - Number(r.at || 0) > 60000)
      return false;
    try {
      fs.unlinkSync(path.join(app.getPath("userData"), "restart-quit.json"));
    } catch {}
    return true;
  } catch {
    return false;
  }
}
app.on("before-quit", (event) => {
  if (quitting || restartQuitRequested()) {
    quitting = true;
    bridge.shutdown();
    return;
  }
  if (!win || win.isDestroyed()) {
    quitting = true;
    bridge.shutdown();
    app.quit();
    return;
  }
  event.preventDefault();
  dialog
    .showMessageBox(win, {
      type: "question",
      buttons: ["Quit", "Cancel"],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
      title: "Quit FreeHand Code?",
      message: "Quit FreeHand Code?",
      detail: "Any running task will be stopped.",
    })
    .then(({ response }) => {
      if (response !== 0) return;
      quitting = true;
      app.quit();
    })
    .catch(() => {});
});
process.on("SIGTERM", () => {
  quitting = true;
  app.quit();
});
