"use strict";

function progressEvidence(step) {
  const cmd = step.command || "";
  const result = step.output || "";
  const files = [...new Set(cmd.split("\n")[0].match(/[\w.-]+\.(?:[cm]?[jt]sx?|css|html|py|go|rs|swift|md|json|vue|sql)\b/gi))].slice(0, 4);
  const diagnostics = result.match(/\b(?:[0-9]+ (?:passed|failed|skipped)|[A-Za-z]+Error|ENOENT|EACCES|ECONNREFUSED|ETIMEDOUT|EADDRINUSE|build (?:failed|succeeded))\b/gi);
  return {
    tool: step.name, files, status: step.status,
    purpose: step.description?.slice(0, 180),
    signals: [...new Set(diagnostics)].slice(0, 5),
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
      request: request.text?.slice(0, 1200), phase, recent,
      previous: reply.progress?.text,
      newActivity: changes.length, newProblem,
    },
  };
}

if (typeof module !== "undefined") module.exports = taskProgress;
