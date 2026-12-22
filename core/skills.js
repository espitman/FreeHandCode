const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOTS = [".codex/skills", ".claude/skills", ".agents/skills"];
const MAX_DEPTH = 3;
const MAX_DIRS = 2000;
const MAX_SKILLS = 500;
const MAX_META_BYTES = 128 * 1024;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function unquote(value) {
  if (value.length >= 2) {
    const q = value[0];
    if ((q === '"' || q === "'") && value.endsWith(q))
      return value.slice(1, -1).replaceAll("\\" + q, q);
  }
  return value;
}

function parseFrontmatter(text, fallback) {
  const lines = String(text || "").replace(/^\uFEFF/, "").split(/\r?\n/);
  const meta = {};
  if (!lines.length || lines[0].trim() !== "---") return { name: fallback, description: "" };
  const end = lines.findIndex((line, i) => i > 0 && line.trim() === "---");
  if (end < 0) return { name: fallback, description: "" };
  let i = 1;
  while (i < end) {
    const match = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(lines[i]);
    if (!match) {
      i += 1;
      continue;
    }
    const key = match[1];
    const raw = match[2].trim();
    i += 1;
    let value;
    if ([">", ">-", "|-", "|", ">+", "|+"].includes(raw)) {
      const style = raw[0];
      const chunks = [];
      while (i < end && (!lines[i].trim() || /^\s/.test(lines[i]))) {
        chunks.push(lines[i].trim());
        i += 1;
      }
      value = chunks.join(style === "|" ? "\n" : " ").trim();
    } else if (raw.startsWith('"') || raw.startsWith("'")) {
      const q = raw[0];
      let buf = raw.slice(1);
      if (buf.endsWith(q)) {
        value = unquote(raw);
      } else {
        while (i < end) {
          const part = lines[i].trim();
          i += 1;
          if (part.endsWith(q)) {
            buf += (buf ? " " : "") + part.slice(0, -1);
            break;
          }
          buf += (buf ? " " : "") + part;
        }
        value = buf.replaceAll("\\" + q, q);
      }
    } else {
      value = raw;
      while (i < end && /^\s/.test(lines[i]) && lines[i].trim()) {
        value = (value + " " + lines[i].trim()).trim();
        i += 1;
      }
    }
    while (i < end && /^\s/.test(lines[i])) i += 1;
    if ((key === "name" || key === "description") && value)
      meta[key] = value.replace(/\s+/g, " ").trim();
  }
  let name = meta.name || fallback;
  if (!NAME_RE.test(name)) name = fallback;
  return { name: NAME_RE.test(name) ? name : "", description: meta.description || "" };
}

function scanRoot(root, scope, out, seenNames, seenDirs, counter) {
  const fullRoot = path.resolve(root);
  let rootStat;
  try {
    rootStat = fs.statSync(fullRoot);
  } catch {
    return;
  }
  if (!rootStat.isDirectory()) return;
  const stack = [{ dir: fullRoot, depth: 0 }];
  while (stack.length && out.length < MAX_SKILLS) {
    const { dir, depth } = stack.pop();
    if (counter.dirs >= MAX_DIRS) break;
    counter.dirs += 1;
    let real;
    try {
      real = fs.realpathSync(dir);
    } catch {
      continue;
    }
    if (seenDirs.has(real)) continue;
    seenDirs.add(real);
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      continue;
    }
    const subdirs = [];
    let skillFile = "";
    for (const entry of entries) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      const full = path.join(dir, entry.name);
      let isDir = entry.isDirectory();
      let isFile = entry.isFile();
      if (entry.isSymbolicLink()) {
        try {
          const stat = fs.statSync(full);
          isDir = stat.isDirectory();
          isFile = stat.isFile();
        } catch {
          continue;
        }
      }
      if (isDir) {
        if (depth < MAX_DEPTH) subdirs.push({ dir: full, depth: depth + 1 });
      } else if (isFile && entry.name === "SKILL.md" && depth >= 1) {
        skillFile = full;
      }
    }
    if (skillFile) {
      let text = "";
      try {
        const stat = fs.statSync(skillFile);
        if (stat.isFile() && stat.size <= 2 * 1024 * 1024) {
          const fd = fs.openSync(skillFile, "r");
          try {
            const size = Math.min(stat.size, MAX_META_BYTES);
            const buf = Buffer.alloc(size);
            const n = fs.readSync(fd, buf, 0, size, 0);
            text = buf.toString("utf8", 0, n);
          } finally {
            fs.closeSync(fd);
          }
        }
      } catch {}
      const parsed = parseFrontmatter(text, path.basename(dir));
      if (parsed.name && !seenNames.has(parsed.name)) {
        seenNames.add(parsed.name);
        out.push({
          name: parsed.name,
          description: parsed.description.slice(0, 600),
          scope,
        });
      }
    }
    for (let i = subdirs.length - 1; i >= 0; i -= 1) stack.push(subdirs[i]);
  }
}

function list(cwd = "", home = os.homedir()) {
  const roots = [];
  if (typeof cwd === "string" && cwd && path.isAbsolute(cwd))
    for (const rel of ROOTS) roots.push({ root: path.join(cwd, rel), scope: "project" });
  if (typeof home === "string" && home)
    for (const rel of ROOTS) roots.push({ root: path.join(home, rel), scope: "user" });
  const out = [];
  const seenNames = new Set();
  const seenDirs = new Set();
  const counter = { dirs: 0 };
  for (const { root, scope } of roots) scanRoot(root, scope, out, seenNames, seenDirs, counter);
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

module.exports = { list, parseFrontmatter, ROOTS };
