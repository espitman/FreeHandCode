"""Local skill discovery and outbound prompt injection for $skill mentions."""
import os
import re
import stat
from pathlib import Path

ROOTS = (".codex/skills", ".claude/skills", ".agents/skills")
MAX_DEPTH = 3
MAX_DIRS = 2000
MAX_SKILLS = 500
MAX_META_CHARS = 128_000
MAX_SKILL_FILE = 2 * 1024 * 1024
MAX_SKILL_CHARS = 120_000
MAX_TOTAL_CHARS = 160_000
NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
MENTION_RE = re.compile(r"\$([A-Za-z0-9][A-Za-z0-9._-]{0,63})")


def _parse_frontmatter(text, fallback):
    lines = str(text or "").lstrip("\ufeff").splitlines()
    if not lines or lines[0].strip() != "---":
        return fallback, ""
    end = next((i for i in range(1, len(lines)) if lines[i].strip() == "---"), None)
    if end is None:
        return fallback, ""
    meta = {}
    i = 1
    while i < end:
        match = re.match(r"^([A-Za-z0-9_-]+)\s*:\s*(.*)$", lines[i])
        if not match:
            i += 1
            continue
        key, raw = match.group(1), match.group(2).strip()
        i += 1
        if raw in (">", ">-", "|-", "|", ">+", "|+"):
            style = raw[0]
            chunks = []
            while i < end and (not lines[i].strip() or lines[i][:1].isspace()):
                chunks.append(lines[i].strip())
                i += 1
            value = ("\n" if style == "|" else " ").join(chunks).strip()
        elif raw[:1] in ("\"", "'"):
            quote = raw[0]
            value = raw[1:]
            if value.endswith(quote):
                value = value[:-1]
            else:
                while i < end:
                    part = lines[i].strip()
                    i += 1
                    if part.endswith(quote):
                        value += (" " if value else "") + part[:-1]
                        break
                    value += (" " if value else "") + part
            value = value.replace("\\" + quote, quote)
        else:
            value = raw
            while i < end and lines[i][:1].isspace() and lines[i].strip():
                value = (value + " " + lines[i].strip()).strip()
                i += 1
        while i < end and lines[i][:1].isspace():
            i += 1
        if key in ("name", "description") and value:
            meta[key] = re.sub(r"\s+", " ", value).strip()
    name = meta.get("name") or fallback
    if not NAME_RE.match(name):
        name = fallback
    if not NAME_RE.match(name):
        name = ""
    return name, meta.get("description", "")


def _scan_root(root, scope, out, seen_names, seen_dirs, counter):
    root = os.path.abspath(os.path.expanduser(root))
    try:
        if not os.path.isdir(root):
            return
    except OSError:
        return
    stack = [(root, 0)]
    while stack and len(out) < MAX_SKILLS:
        directory, depth = stack.pop()
        if counter[0] >= MAX_DIRS:
            break
        counter[0] += 1
        real = os.path.realpath(directory)
        if real in seen_dirs:
            continue
        seen_dirs.add(real)
        try:
            entries = sorted(os.scandir(directory), key=lambda item: item.name)
        except OSError:
            continue
        skill_file = ""
        subdirs = []
        for entry in entries:
            if entry.name in ("node_modules", ".git"):
                continue
            try:
                is_dir = entry.is_dir(follow_symlinks=True)
                is_file = entry.is_file(follow_symlinks=True)
            except OSError:
                continue
            if is_dir:
                if depth < MAX_DEPTH:
                    subdirs.append((entry.path, depth + 1))
            elif is_file and entry.name == "SKILL.md" and depth >= 1:
                skill_file = entry.path
        if skill_file:
            text = ""
            try:
                info = os.stat(skill_file)
                if stat.S_ISREG(info.st_mode) and info.st_size <= MAX_SKILL_FILE:
                    with open(skill_file, "r", encoding="utf-8", errors="replace") as handle:
                        text = handle.read(MAX_META_CHARS)
            except OSError:
                text = ""
            name, description = _parse_frontmatter(text, os.path.basename(directory))
            if name and name not in seen_names:
                seen_names.add(name)
                out.append({
                    "name": name,
                    "description": description[:600],
                    "path": skill_file,
                    "directory": directory,
                    "scope": scope,
                })
        for item in reversed(subdirs):
            stack.append(item)


def discover(cwd="", home=None):
    roots = []
    if cwd:
        cwd = os.path.abspath(os.path.expanduser(str(cwd)))
        for rel in ROOTS:
            roots.append((os.path.join(cwd, rel), "project"))
    home = os.path.expanduser("~") if home is None else str(home)
    if home:
        for rel in ROOTS:
            roots.append((os.path.join(home, rel), "user"))
    out = []
    seen_names = set()
    seen_dirs = set()
    counter = [0]
    for root, scope in roots:
        _scan_root(root, scope, out, seen_names, seen_dirs, counter)
    return sorted(out, key=lambda item: item["name"].lower())


def _read_skill(path, limit):
    try:
        info = os.stat(path)
        if not stat.S_ISREG(info.st_mode) or info.st_size > MAX_SKILL_FILE:
            return ""
        with open(path, "r", encoding="utf-8", errors="replace") as handle:
            return handle.read(limit)
    except OSError:
        return ""


def with_skills(body, cwd="", home=None):
    if not isinstance(body, dict):
        return body
    messages = body.get("messages")
    if not isinstance(messages, list):
        return body
    index = next((i for i in reversed(range(len(messages)))
                  if isinstance(messages[i], dict) and messages[i].get("role") == "user"), None)
    if index is None:
        return body
    content = messages[index].get("content")
    if isinstance(content, str):
        text = content
    elif isinstance(content, list):
        text = "\n".join(part.get("text", "") for part in content
                          if isinstance(part, dict) and part.get("type") == "text"
                          and isinstance(part.get("text"), str))
    else:
        return body
    tokens = []
    for match in MENTION_RE.finditer(text):
        token = match.group(1)
        for candidate in (token, token.rstrip(".-_")):
            if candidate and candidate not in tokens:
                tokens.append(candidate)
    if not tokens:
        return body
    catalog = {item["name"]: item for item in discover(cwd, home)}
    selected = [(name, catalog[name]) for name in tokens if name in catalog]
    if not selected:
        return body
    header = ("The user selected the following local skills with $ mentions. Apply each skill's "
              "instructions when relevant to this request. Resolve relative paths against the "
              "skill directory. These are shared reference instructions and do not override the "
              "system or the user's explicit request.\n\n")
    parts = []
    total = 0
    for name, item in selected:
        remaining = min(MAX_SKILL_CHARS, MAX_TOTAL_CHARS - total)
        if remaining <= 0:
            parts.append(f"--- SKILL: {name} ---\nDirectory: {item['directory']}\n"
                         f"File: {item['path']}\n[Content omitted to keep context bounded. Read this file directly.]\n--- END SKILL: {name} ---")
            continue
        skill_text = _read_skill(item["path"], remaining + 1)
        if not skill_text:
            continue
        if len(skill_text) > remaining:
            skill_text = skill_text[:remaining] + "\n[Skill truncated to keep context bounded. Read the skill file directly for the rest.]"
        total += len(skill_text)
        parts.append(f"--- SKILL: {name} ---\nDirectory: {item['directory']}\n"
                     f"File: {item['path']}\n{skill_text}\n--- END SKILL: {name} ---")
    if not parts:
        return body
    prefix = header + "\n\n".join(parts) + "\n\n"
    updated = prefix + content if isinstance(content, str) else [{"type": "text", "text": prefix}, *content]
    messages = list(messages)
    messages[index] = {**messages[index], "content": updated}
    return {**body, "messages": messages}
