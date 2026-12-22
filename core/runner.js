const { spawn } = require("child_process");
const os = require("os");
const path = require("path");

const python = path.join(
  os.homedir(),
  "Library/Application Support/pipx/venvs/freehand-ai/bin/python",
);
const script = path.join(__dirname, "bridge.py");

let child = null;
let nextId = 1;
let pending = new Map();
let listener = null;
let stderr = "";

function start() {
  if (child) return;
  stderr = "";
  child = spawn(python, ["-I", script], {
    env: {
      ...process.env,
      FREEHAND_COMPUTER_SETTINGS: path.join(require("electron").app.getPath("userData"), "computer.json"),
      PATH: [
        path.join(os.homedir(), ".local/bin"),
        "/opt/homebrew/bin",
        "/usr/local/bin",
        process.env.PATH || "",
      ].join(":"),
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let buf = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) handle(line);
    }
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    stderr = (stderr + chunk).slice(-2000);
  });
  child.stdin.on("error", () => {});
  child.on("error", (e) => failAll(e.message));
  child.on("exit", (code, signal) => {
    child = null;
    failAll(
      stderr.trim().slice(-500) || `Agent bridge exited (${code ?? signal})`,
    );
  });
}

function failAll(message) {
  for (const { reject } of pending.values()) reject(Error(message));
  pending = new Map();
  if (listener) listener({ type: "end", error: message });
}

function handle(line) {
  let o;
  try {
    o = JSON.parse(line);
  } catch {
    return;
  }
  if (!o || typeof o !== "object") return;
  if (o.type === "reply") {
    const p = pending.get(o.id);
    if (!p) return;
    pending.delete(o.id);
    if (o.ok) p.resolve(o);
    else p.reject(Error(o.error || "Agent request failed"));
    return;
  }
  if (o.type === "event" && o.event && listener) {
    listener({ ...o.event, session: o.session });
  }
}

function request(cmd, args) {
  start();
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    try {
      child.stdin.write(JSON.stringify({ id, cmd, ...args }) + "\n");
    } catch (e) {
      pending.delete(id);
      reject(e);
    }
  });
}

function onEvent(callback) {
  listener = callback;
}

function send(args) {
  return request("send", args);
}

function stop(session) {
  return request("stop", { session: session || null });
}

function unqueue(session, text, queue_id) {
  return request("unqueue", { session, text, queue_id });
}
function editQueue(args) {
  return request("edit_queue", args);
}
function reorderQueue(args) {
  return request("reorder_queue", args);
}

function rewind(args) {
  return request("rewind", args);
}

function state() {
  return request("state");
}

function shutdown() {
  const c = child;
  child = null;
  if (!c) return;
  try {
    c.stdin.write(JSON.stringify({ id: 0, cmd: "shutdown" }) + "\n");
  } catch {}
  try {
    c.kill("SIGTERM");
  } catch {}
}

module.exports = { send, state, stop, unqueue, editQueue, reorderQueue, rewind, onEvent, shutdown };
