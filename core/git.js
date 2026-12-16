"use strict";
const { execFile } = require("child_process");
const fs = require("fs/promises");
const path = require("path");

function run(cwd, args) {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      args,
      { cwd, timeout: 5000, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
      (error, stdout) => {
        if (error) reject(error);
        else resolve(String(stdout || ""));
      },
    );
  });
}

function parseNumstat(numstat) {
  let additions = 0;
  let deletions = 0;
  const files = [];
  for (const line of String(numstat || "").split("\n")) {
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    const [added, removed] = parts;
    const name = parts.slice(2).join("\t");
    if (!name) continue;
    const add = /^\d+$/.test(added || "") ? Number(added) : 0;
    const del = /^\d+$/.test(removed || "") ? Number(removed) : 0;
    additions += add;
    deletions += del;
    files.push({ path: name, additions: add, deletions: del });
  }
  return { additions, deletions, files };
}

function count(numstat) {
  const { additions, deletions } = parseNumstat(numstat);
  return { additions, deletions };
}

async function status(cwd) {
  try {
    const root = (await run(cwd, ["rev-parse", "--show-toplevel"])).trim();
    if (!root) throw Error("Not a Git repository");
    let branch = "";
    try {
      branch = (await run(cwd, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
    } catch {}
    if (!branch || branch === "HEAD") {
      try {
        branch = (await run(cwd, ["rev-parse", "--short", "HEAD"])).trim();
      } catch {
        branch = "main";
      }
    }
    let numstat = "";
    try {
      numstat = await run(cwd, ["diff", "--numstat", "HEAD"]);
    } catch {
      // A repository with no commits yet has no HEAD; include staged and unstaged files.
      numstat =
        (await run(cwd, ["diff", "--numstat"]).catch(() => "")) +
        (await run(cwd, ["diff", "--cached", "--numstat"]).catch(() => ""));
    }
    const { additions, deletions, files: trackedFiles } = parseNumstat(numstat);
    let untracked = [];
    try {
      untracked = (await run(cwd, ["ls-files", "--others", "--exclude-standard", "-z"]))
        .split("\0")
        .filter(Boolean);
    } catch {}
    let untrackedLines = 0;
    const untrackedFiles = [];
    for (const rel of untracked.slice(0, 200)) {
      try {
        const full = path.resolve(root, rel);
        if (!full.startsWith(root + path.sep)) continue;
        const stat = await fs.stat(full);
        if (!stat.isFile() || stat.size > 1024 * 1024) continue;
        const buf = await fs.readFile(full);
        if (buf.includes(0)) continue;
        const text = buf.toString("utf8");
        if (!text) continue;
        const lines = text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
        untrackedLines += lines;
        untrackedFiles.push({ path: rel, additions: lines, deletions: 0, untracked: true });
      } catch {}
    }
    return {
      repo: path.basename(root),
      branch,
      additions: additions + untrackedLines,
      deletions,
      untracked: untracked.length,
      files: [...trackedFiles, ...untrackedFiles].slice(0, 200),
    };
  } catch {
    return { repo: "", branch: "", additions: 0, deletions: 0, untracked: 0, files: [], error: "Not a Git repository" };
  }
}

function parsePatch(patch) {
  const rows = [];
  let inHunk = false;
  let oldNo = 0;
  let newNo = 0;
  for (const raw of String(patch || "").split("\n")) {
    if (raw.startsWith("@@")) {
      const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
      if (!match) continue;
      const nextOld = Number(match[1]);
      const nextNew = Number(match[2]);
      const gap = inHunk ? nextOld - oldNo : nextOld - 1;
      if (gap > 0) rows.push({ type: "gap", count: gap });
      oldNo = nextOld;
      newNo = nextNew;
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;
    if (raw.startsWith("\\")) continue;
    if (raw.startsWith("+")) {
      rows.push({ type: "add", newNumber: newNo++, text: raw.slice(1) });
    } else if (raw.startsWith("-")) {
      rows.push({ type: "del", oldNumber: oldNo++, text: raw.slice(1) });
    } else if (raw.startsWith(" ")) {
      rows.push({ type: "ctx", oldNumber: oldNo++, newNumber: newNo++, text: raw.slice(1) });
    }
  }
  return rows;
}

async function diff(cwd, file) {
  if (typeof file !== "string" || !file || file.includes("\0")) throw Error("Invalid file");
  const root = (await run(cwd, ["rev-parse", "--show-toplevel"])).trim();
  if (!root) throw Error("Not a Git repository");
  const full = path.resolve(root, file);
  if (full !== root && !full.startsWith(root + path.sep)) throw Error("Invalid file");
  let patch = "";
  try {
    patch = await run(cwd, ["diff", "--no-color", "--unified=3", "HEAD", "--", file]);
  } catch {
    patch =
      (await run(cwd, ["diff", "--no-color", "--unified=3", "--", file]).catch(() => "")) +
      (await run(cwd, ["diff", "--no-color", "--unified=3", "--cached", "--", file]).catch(() => ""));
  }
  let lines = parsePatch(patch);
  if (!lines.length) {
    try {
      const stat = await fs.stat(full);
      if (stat.isFile() && stat.size <= 1024 * 1024) {
        const buf = await fs.readFile(full);
        if (!buf.includes(0)) {
          const text = buf.toString("utf8");
          const parts = text.split("\n");
          if (parts.length && parts[parts.length - 1] === "") parts.pop();
          lines = parts.map((value, index) => ({ type: "add", newNumber: index + 1, text: value }));
        }
      }
    } catch {}
  }
  let additions = 0;
  let deletions = 0;
  for (const line of lines) {
    if (line.type === "add") additions++;
    else if (line.type === "del") deletions++;
  }
  return { path: file, additions, deletions, lines };
}

module.exports = { status, count, diff };
