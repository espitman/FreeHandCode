const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFileSync, spawn } = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");

const root = path.resolve(__dirname, "..");
const bundle = "/Applications/FreeHand Code.app";
const binary = path.join(bundle, "Contents/MacOS/FreeHand Code");
const data = path.join(
  os.homedir(),
  "Library/Application Support/FreeHand Code",
);
const log = path.join(data, "restart.log");
const version = require("../package.json").version;
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
function note(message) {
  const line = new Date().toISOString() + " v" + version + " " + message;
  fs.appendFileSync(log, line + "\n");
  console.log(line);
}
function owner() {
  try {
    return Number(
      fs.readlinkSync(path.join(data, "SingletonLock")).split("-").pop(),
    );
  } catch {
    return 0;
  }
}
function isApp(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return false;
  try {
    return (
      execFileSync("/bin/ps", ["-p", String(pid), "-o", "comm="], {
        encoding: "utf8",
      }).trim() === binary
    );
  } catch {
    return false;
  }
}
function idle(after, checkSteps = true) {
  const chats = read(path.join(data, "chats.json"));
  return (
    (!after ||
      chats.some(
        (c) =>
          c.messages.at(-1)?.role === "assistant" &&
          c.messages.at(-1).at >= after,
      )) &&
    chats.every(
      (c) =>
        !c.queue?.length &&
        (!checkSteps ||
          !c.messages.at(-1)?.steps?.some((s) => s.status === "running")),
    )
  );
}
async function waitFor(check, timeout, message) {
  const deadline = Date.now() + timeout;
  do {
    const value = check();
    if (value) return value;
    await delay(250);
  } while (Date.now() < deadline);
  throw Error(message);
}
async function restart() {
  const old = owner();
  if (!isApp(old)) throw Error("No matching running FreeHand Code instance");
  if (process.argv[2] === "--after-reply") {
    const child = spawn(
      process.execPath,
      [__filename, "--worker", String(old), String(Date.now()), version],
      { cwd: root, detached: true, stdio: "ignore" },
    );
    child.unref();
    note("Scheduled after reply, worker " + child.pid);
    return;
  }
  const worker = process.argv[2] === "--worker";
  if (worker) {
    if (old !== Number(process.argv[3]) || version !== process.argv[5])
      throw Error("Target changed");
    await waitFor(
      () => idle(Number(process.argv[4]), false),
      1800000,
      "Reply or queue timeout",
    );
    await delay(1500);
  }
  if (!idle(0, !worker) || owner() !== old || !isApp(old))
    throw Error("Previous instance busy or changed");
  if (
    read(path.join(bundle, "Contents/Resources/app/package.json")).version !==
    version
  )
    throw Error("Rebuild required");
  execFileSync("/usr/bin/codesign", ["--verify", "--deep", bundle]);
  const marker = path.join(data, "upgrade-ready.json");
  const started = Date.now();
  note("Opening replacement for " + old);
  execFileSync("/usr/bin/open", [
    "-n",
    "--env",
    "FREEHAND_PREVIOUS_PID=" + old,
    bundle,
  ]);
  const next = await waitFor(
    () => {
      if (!fs.existsSync(marker) || fs.statSync(marker).mtimeMs < started - 1)
        return false;
      const r = read(marker);
      return (
        r.version === version &&
        r.previousPid === old &&
        r.pid !== old &&
        isApp(r.pid) &&
        r.pid
      );
    },
    25000,
    "No verified replacement window. Previous process retained",
  );
  await delay(1000);
  if (!isApp(next) || owner() !== old || !isApp(old) || !idle(0, !worker))
    throw Error("Handoff cancelled before closing previous process");
  note("Window ready " + next + ", closing " + old);
  try {
    fs.writeFileSync(
      path.join(data, "restart-quit.json"),
      JSON.stringify({ pid: old, at: Date.now() }),
    );
  } catch {}
  process.kill(old, "SIGTERM");
  await waitFor(
    () => !isApp(old) && owner() === next && isApp(next),
    15000,
    "Could not verify lock transfer",
  );
  await delay(1200);
  if (!isApp(next) || owner() !== next) throw Error("Replacement exited");
  note("SUCCESS previous=" + old + " active=" + next);
}
restart().catch((e) => {
  note("FAILED " + e.message);
  process.exitCode = 1;
});
