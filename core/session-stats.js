const fs = require("fs");
const os = require("os");
const path = require("path");

const n = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function recentCalls(file, limit = 42) {
  let text = "";
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const lines = text.split("\n");
  const calls = [];
  for (const line of lines) {
    if (!line.includes('"kind": "model_call"') && !line.includes('"kind":"model_call"')) continue;
    let item;
    try {
      item = JSON.parse(line);
    } catch {
      continue;
    }
    if (!item || item.kind !== "model_call" || item.status !== "completed") continue;
    calls.push({
      at: Math.round(n(item.ts) * 1000),
      model: String(item.model || ""),
      input: n(item.input_tokens),
      cached: n(item.cached_tokens),
      output: n(item.output_tokens),
      reasoning: n(item.reasoning_tokens),
      latency: n(item.latency_s),
    });
  }
  return calls.slice(-limit);
}

function chatStats(session) {
  const id = String(session || "");
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) return { error: "Invalid session" };
  const dir = path.join(os.homedir(), ".freehand", "sessions", id);
  const metaFile = path.join(dir, ".state", "meta.json");
  const meta = readJson(metaFile, null);
  if (!meta || typeof meta !== "object") return { error: "No usage recorded for this chat yet" };
  let updatedAt = 0;
  try {
    updatedAt = fs.statSync(metaFile).mtimeMs;
  } catch {}
  const calls = recentCalls(path.join(dir, "log", "journal.jsonl"));
  const input = n(meta.input_tokens);
  const cached = Math.min(input, n(meta.cached_tokens));
  const output = n(meta.output_tokens);
  return {
    session: id,
    status: String(meta.status || ""),
    turn: n(meta.turn),
    updatedAt,
    startedAt: Math.round(n(meta.t0) * 1000),
    input,
    cached,
    uncached: Math.max(0, input - cached),
    output,
    reasoning: n(meta.reasoning_tokens),
    costUsd: n(meta.cost_usd),
    costKnown: meta.cost_known !== false,
    context: n(meta.last_context_tokens),
    elapsedMs: Math.round(n(meta.elapsed_s) * 1000),
    modelCalls: n(meta.model_calls),
    toolCalls: n(meta.tool_calls),
    bashCalls: n(meta.bash_calls),
    modelLatencyS: n(meta.model_latency_s),
    throttleWaits: n(meta.throttle_waits),
    patches: n(meta.patches),
    calls,
    lastModel: calls.at(-1)?.model || "",
  };
}

module.exports = { chatStats };
