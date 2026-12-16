"use strict";

function progressEvidence(step) {
  const cmd = step.command || "";
  const result = step.output || "";
  const activity = [
    [/\b(npm (run )?test|pytest|vitest|jest|cargo test|go test|node tests\/)/, "test"],
    [/\b(npm run build|swift build|cargo build|xcodebuild)/, "build"],
    [/^(write|edit|apply_patch|patch)\b/i, "edit"],
    [/^(read|grep|find|search|ls|cat|sed -n|rg|head|tail)\b/i, "inspect"],
  ].find(([pattern]) => pattern.test(step.name || "") || pattern.test(cmd))?.[1];
  const files = [...new Set(cmd.split("\n")[0].match(/[\w.-]+\.(?:[cm]?[jt]sx?|css|html|py|go|rs|swift|md|json|vue|sql)\b/gi))].slice(0, 4);
  const diagnostics = result.match(/\b(?:[0-9]+ (?:passed|failed|skipped)|[A-Za-z]+Error|ENOENT|EACCES|ECONNREFUSED|ETIMEDOUT|EADDRINUSE|build (?:failed|succeeded))\b/gi);
  return {
    activity, files, status: step.status,
    purpose: step.description?.slice(0, 180),
    signals: [...new Set(diagnostics)].slice(0, 5),
  };
}

function taskProgress(chat, now) {
  const reply = chat?.messages.at(-1), request = chat?.messages.at(-2);
  if (reply?.role !== "assistant" || reply.at || request?.role !== "user" || !request.at) return;
  if (now - request.at < 120000 || now - (reply.progress?.at || 0) < 90000) return;
  const steps = reply.steps || [];
  const tools = steps.filter(s => s.kind === "tool");
  const phase = steps.findLast(s => s.status === "running")?.kind;
  const recent = tools.slice(-10).map(progressEvidence);
  const since = reply.progress?.at || 0;
  const changes = tools.filter(s => (s.endedAt || s.at) > since);
  const newProblem = steps.some(s => s.kind === "retry" && s.at > since);
  const last = recent.findLast(s => s.activity && s.status === "done");
  const fa = /[\u0600-\u06ff]/.test(request.text);
  const labels = {
    inspect: ["بررسی فایل‌ها", "File inspection"], edit: ["ویرایش فایل‌ها", "File edit"],
    test: ["اجرای تست‌ها", "Test run"], build: ["ساخت برنامه", "Build"],
  };
  const i = fa ? 0 : 1;
  const subject = s => [labels[s.activity][i], ...s.files].join(" ");
  const parts = [];
  if (last && changes.length) parts.push(subject(last) + (fa ? " تموم شد." : " finished."));
  const current = recent.findLast(s => s.status === "running");
  if (phase === "retry") parts.push(fa ? "درخواست قبلی نتیجه نداد و دارم دوباره تلاش می‌کنم." : "Retrying after a failed request.");
  else if (changes.at(-1)?.status === "error") parts.push(fa ? "آخرین تلاش با خطا روبه‌رو شد." : "The last attempt failed.");
  else if (current?.activity) parts.push(subject(current) + (fa ? " در جریانه." : " in progress."));
  else if (phase === "waiting") parts.push(fa ? "هنوز منتظر پاسخ سرویس هستم." : "Still waiting for the service to respond.");
  else parts.push(fa ? "هنوز نتیجهٔ تازه‌ای برای گزارش ندارم." : "No new result to report yet.");
  return {
    at: now, text: parts.join(" "),
    context: {
      request: request.text?.slice(0, 1200), phase, recent,
      previous: reply.progress?.text,
      newActivity: changes.length, newProblem,
    },
  };
}

if (typeof module !== "undefined") module.exports = taskProgress;
