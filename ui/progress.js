"use strict";

// Only use a bounded, finalized tool result. Never forward the live stdout buffer.
function excerpt(value, limit) {
  const clean = String(value || "")
    .replace(/-----BEGIN [^-]+-----[\s\S]*?(?:-----END [^-]+-----|$)/gi, "[redacted]")
    .replace(/(?:\b(?:authorization|cookie|set-cookie|password|passwd|secret|token|api[_-]?key|credential|private[_-]?key)\b|\b[\w-]+(?:token|secret|password|api_key))["']?\s*[:=]\s*[^\r\n]*/gi, "[redacted]")
    .replace(/\b[a-z][\w+.-]*:\/\/\S+|\bBearer\s+\S+|[\w+/=-]{32,}/gi, "[redacted]")
    .trim();
  if (clean.length <= limit) return clean;
  const half = Math.floor(limit / 2);
  return clean.slice(0,half) + " … " + clean.slice(-half);
}

function progressEvidence(step) {
  // Retain basenames across languages and file types without copying command arguments.
  const files = [...new Set(excerpt(step.command, 4000).match(/(?<![\p{L}\p{N}_.-])[\p{L}\p{N}_-][\p{L}\p{N}_.-]*\.[\p{L}][\p{L}\p{N}_-]*(?=$|[\s"'\x60,;)])/gu))].slice(0,8);
  return {
    tool: step.name, files, status: step.status,
    purpose: excerpt(step.description, 240),
    result: step.status === "error" && step.finalOutput ? excerpt(step.output, 600) : undefined,
  };
}

function taskProgress(chat, now) {
  const reply = chat?.messages.at(-1), request = chat?.messages.at(-2);
  if (reply?.role !== "assistant" || reply.at || request?.role !== "user" || !request.at) return;
  if (now - request.at < 120000 || now - (reply.progressCheckedAt || reply.progress?.at || 0) < 90000) return;
  const steps = reply.steps || [];
  const tools = steps.filter(s => s.kind === "tool");
  const phase = steps.findLast(s => s.status === "running")?.kind;
  const recent = tools.slice(-10).map(progressEvidence);
  const since = reply.progress?.at || 0;
  const changes = tools.filter(s => (s.endedAt || s.at) > since);
  const newProblem = steps.some(s => s.kind === "retry" && s.at > since);
  return {
    at: now,
    context: {
      request: excerpt(request.text, 1600), phase, recent,
      update: excerpt(reply.text, 800),
      previous: reply.progress?.text,
      newActivity: changes.length, newProblem,
    },
  };
}

if (typeof module !== "undefined") module.exports = taskProgress;
