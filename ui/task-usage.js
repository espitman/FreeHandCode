"use strict";

function quotaChange(before, after) {
  const change = {};
  for (const key of ["rolling", "weekly", "monthly"]) {
    const start = before?.usage?.[key], end = after?.usage?.[key];
    const reset = Date.parse(start?.resetsAt);
    if (!start || !end || before.account?.email !== after.account?.email ||
        before.account?.orgName !== after.account?.orgName ||
        !(before.at <= after.at && after.at < reset) ||
        reset !== Date.parse(end.resetsAt) || end.percent < start.percent) {
      change[key] = null;
    } else {
      const diff = end.percent - start.percent;
      change[key] = Number.isFinite(diff) ? Number(diff.toFixed(2)) : null;
    }
  }
  return change;
}

// https://opencode.ai/docs/console/go/ — allowance is in monthly plan dollars.
function planUsage(charges) {
  if (!charges.length) return null;
  let monthly = 0;
  for (const {source, allowance} of charges) {
    if (source === "free" || source === "balance") continue;
    const limit = source === "go-plus" ? 40 : source === "go" ? 10 : 0;
    if (!limit || !Number.isFinite(allowance) || allowance < 0) return null;
    monthly += allowance * 100 / limit;
  }
  return { rolling: monthly * 5, weekly: monthly * 2, monthly, direct: true };
}

function quotaLabel(value, direct = false) {
  if (direct && Number.isFinite(value)) {
    if (!value) return "0%";
    const digits = Math.min(8, Math.max(2, 1 - Math.floor(Math.log10(value))));
    return "≈" + value.toFixed(digits) + "%";
  }
  if (value == null) return "—";
  return value === 0 ? "<1%" : "≈" + value + "%";
}

function taskUsageNote(change) {
  const note = document.createElement("span");
  note.className = "task-usage";
  note.textContent = "·  5h usage " + quotaLabel(change.rolling, change.direct)
    + "  ·  Weekly " + quotaLabel(change.weekly, change.direct);
  note.title = [
    change.direct ? "Task usage · main agent requests" : "Estimated account usage during this task",
    "5-hour: " + quotaLabel(change.rolling, change.direct),
    "Weekly: " + quotaLabel(change.weekly, change.direct),
    "Monthly: " + quotaLabel(change.monthly, change.direct),
    change.direct ? "Excludes routing and progress reports." : "Includes concurrent activity. Reporting may be delayed.",
    change.direct ? "Based on reported plan charges." : "<1% means no visible change. — means unavailable or reset.",
  ].join("\n");
  return note;
}

if (typeof module !== "undefined") module.exports = { quotaChange, quotaLabel, planUsage };
