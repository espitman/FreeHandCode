"""Model-selected workspace tools for the single-command Freehand runtime."""
import json
import os
import shlex
import stat
import subprocess
import tempfile
import threading
import time
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

PREFIX = "freehand_workspace "
TEXT = {"type": "string"}
NUMBER = {"type": "integer", "minimum": 1}
STRINGS = {"type": "array", "items": TEXT, "minItems": 1}
READ = {
    "path": {**TEXT, "description": "Relative file or directory within the project."},
    "start": {**NUMBER, "description": "First line or result, one-based."},
    "limit": NUMBER,
    "terms": {**STRINGS, "description": "Alternative literal search strings, case insensitive."},
    "context": {"type": "integer", "minimum": 0},
    "revision": {**TEXT, "description": "Previously read revision to check for changes to this range."},
    "refresh": {"type": "boolean"},
}
READERS = ("project_map", "code_search", "context_cache")


def schema(properties, required=()):
    return {"type": "object", "properties": properties, "required": list(required), "additionalProperties": False}


def spec(name, note, properties, required=()):
    return {"type": "function", "function": {"name": name, "description": note,
            "parameters": schema({"description": {**TEXT, "description": "Brief user-facing action in the user's language."},
                                  **properties}, required)}}


def fields(*keys):
    return {key: READ[key] for key in ("path", "start", "limit", *keys)}


TOOLS = [
    spec("project_map", "List project paths grouped by directory, respecting Git ignores. Optional subtree.",
         fields()),
    spec("code_search", "Search files for any literal terms with numbered surrounding lines. Prefer this to a chain of grep and file reads.",
         fields("terms", "context"), ["terms"]),
    spec("context_cache", "Read numbered lines with session cache and automatic invalidation. Pass revision for an unchanged check, refresh to bypass.",
         fields("revision", "refresh"), ["path"]),
    spec("parallel_tools", "Run independent map, search and cached reads concurrently in one call. Results follow request order.",
         {"requests": {"type": "array", "minItems": 1, "maxItems": 8, "items": schema(
             {"tool": {"type": "string", "enum": list(READERS)}, **READ}, ["tool"])}}, ["requests"]),
    spec("apply_patch", "Atomically edit one existing UTF-8 file. Each old string must occur exactly once. For a new file give one edit with empty old. No shell expansion.",
         {"path": TEXT, "edits": {"type": "array", "minItems": 1,
          "items": schema({"old": TEXT, "new": TEXT}, ["old", "new"])}}, ["path", "edits"]),
    spec("incremental_test", "Run just the tests you select for the affected behavior. Supply runner argv followed by target files, test selectors or names. Inspect actual exit status. Run broader checks if required.",
         {"runner": STRINGS, "targets": STRINGS, "timeout_s": NUMBER}, ["runner", "targets"]),
]
NAMES = {s["function"]["name"] for s in TOOLS}


def decode(command):
    if not isinstance(command, str) or not command.startswith(PREFIX):
        return None
    try:
        name, args = json.loads(command[len(PREFIX):])
        if isinstance(name, str) and name in NAMES and isinstance(args, dict):
            return name, args
    except (ValueError, TypeError):
        pass
    return None


def prepare(body):
    if not any(isinstance(t, dict) and t.get("function", {}).get("name") == "bash" for t in body.get("tools") or []):
        return body
    messages = []
    for msg in body["messages"]:
        if msg.get("tool_calls"):
            calls = []
            for call in msg["tool_calls"]:
                fn = call.get("function", {})
                if fn.get("name") == "bash":
                    try:
                        args = json.loads(fn.get("arguments") or "{}")
                        item = decode(args.get("command")) if isinstance(args, dict) else None
                    except (ValueError, TypeError):
                        item = None
                    if item:
                        name, values = item
                        call = {**call, "function": {**fn, "name": name, "arguments": json.dumps(values, ensure_ascii=False)}}
                calls.append(call)
            msg = {**msg, "tool_calls": calls}
        messages.append(msg)
    tools = []
    for tool in body["tools"]:
        fn = tool.get("function", {}) if isinstance(tool, dict) else {}
        if fn.get("name") == "bash":
            hint = ("Prefer focused workspace tools for source inspection and edits. "
                    "For investigation, describe the specific unanswered question blocking the next edit. "
                    "For a repeated check, describe what changed. Keep output focused to avoid truncation.")
            tool = {**tool, "function": {**fn, "description": hint + " " + (fn.get("description") or "")}}
        tools.append(tool)
    return {**body, "messages": messages, "tools": [*tools, *TOOLS]}


def translate(result):
    output = result.get("output") or result
    for call in (output.get("tool_calls") or []) if isinstance(output, dict) else []:
        fn = call.get("function", {})
        name = fn.get("name")
        if name not in NAMES:
            continue
        try:
            raw = fn.get("arguments")
            values = json.loads(raw) if isinstance(raw, str) else raw
            if not isinstance(values, dict):
                continue
        except ValueError:
            continue
        args = {"command": PREFIX + json.dumps([name, values], ensure_ascii=False),
                "description": values.get("description") or name}
        fn.update(name="bash", arguments=json.dumps(args, ensure_ascii=False))


def strings(items):
    if not isinstance(items, list) or not items or not all(isinstance(s, str) and s for s in items):
        raise ValueError("Expected a non-empty list of strings")
    return items


def stamp(info):
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


class Workspace:
    def __init__(self, root, check):
        self.root = Path(root).resolve()
        self.check = check
        self.cache = OrderedDict()
        self.lock = threading.Lock()
        self.size = 0

    def path(self, raw):
        if not isinstance(raw, str) or not raw or Path(raw).is_absolute():
            raise ValueError("Use a relative workspace path")
        path = self.root / raw
        if ".." in Path(raw).parts or ".git" in Path(raw).parts or path.resolve() != path:
            raise ValueError("Outside workspace, metadata or symlink")
        return path

    def files(self, base):
        if base.is_file():
            yield base
            return
        if not base.is_dir():
            raise ValueError("Missing directory")
        try:
            result = subprocess.run(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
                                    cwd=base, capture_output=True, timeout=5)
        except (OSError, subprocess.TimeoutExpired):
            result = None
        if result is not None and result.returncode == 0:
            for name in result.stdout.split(b"\0"):
                if not name:
                    continue
                self.check()
                path = base / os.fsdecode(name)
                if path.is_file() and path.resolve() == path:
                    yield path
            return
        for parent, dirs, names in os.walk(base):
            self.check()
            dirs[:] = sorted(d for d in dirs if not d.startswith("."))
            for name in sorted(names):
                path = Path(parent) / name
                if not name.startswith(".") and not path.is_symlink() and path.is_file():
                    yield path

    def read(self, path, refresh=False):
        info = path.stat()
        if not stat.S_ISREG(info.st_mode) or info.st_size > 2_000_000:
            raise ValueError("Not a regular text file under 2 MB")
        key = stamp(info)
        with self.lock:
            entry = self.cache.get(path)
            if not refresh and entry and entry[0] == key:
                self.cache.move_to_end(path)
                return key, entry[1]
        raw = path.read_bytes()
        if b"\0" in raw or stamp(path.stat()) != key:
            raise ValueError("Binary or concurrently modified file")
        text = raw.decode("utf-8")
        with self.lock:
            previous = self.cache.pop(path, None)
            if previous:
                self.size -= previous[0][2]
            self.cache[path] = key, text
            self.size += info.st_size
            while self.size > 8_000_000 or len(self.cache) > 256:
                self.size -= self.cache.popitem(last=False)[1][0][2]
        return key, text

    def project_map(self, base, offset, limit, budget):
        # Keep full relative paths so a returned entry is also a valid tool argument.
        page = []
        previous = None
        used = 0
        count = 0
        for count, path in enumerate(self.files(base), 1):
            if count <= offset:
                continue
            relative = path.relative_to(self.root)
            label = str(relative)
            if count > limit + offset or used + len(label) > budget:
                page.append(f"More at start={count}")
                break
            if previous is not None and previous != relative.parent:
                page.append("")
            previous = relative.parent
            page.append(label)
            used += len(label) + 1
        return "\n".join(page) or "No files in this range"

    def inspect(self, name, args, budget):
        self.check()
        base = self.path(args.get("path", "."))
        offset = max(0, int(args.get("start", 1)) - 1)
        limit = min(300, max(1, int(args.get("limit", 100))))
        if name == "context_cache":
            key, text = self.read(base, args.get("refresh"))
            revision = "-".join(map(str, (*key, offset, limit)))
            if not args.get("refresh") and args.get("revision") == revision:
                return "Unchanged " + revision
            lines = text.splitlines()
            page = [f"revision {revision}, {len(lines)} lines"]
            for i in range(offset, min(offset + limit, len(lines))):
                row = f"{i+1}: {lines[i]}"
                if sum(map(len, page)) + len(row) > budget:
                    page.append(f"Continue at line {i+1} (use shell for very long lines)")
                    break
                page.append(row)
            return "\n".join(page)
        if name not in READERS:
            raise ValueError("Parallel requests must be read-only")
        if name == "project_map":
            return self.project_map(base, offset, limit, budget)
        terms = [t.casefold() for t in strings(args.get("terms"))]
        pad = min(10, max(0, int(args.get("context", 2))))
        rows, used, count, skipped = [], 0, 0, 0
        for path in self.files(base):
            label = str(path.relative_to(self.root))
            try:
                lines = self.read(path)[1].splitlines()
            except (OSError, ValueError):
                skipped += 1
                continue
            last = -1
            for i, line in enumerate(lines):
                if i % 256 == 0:
                    self.check()
                folded = line.casefold()
                if not any(term in folded for term in terms):
                    continue
                count += 1
                if count <= offset:
                    continue
                end = min(i + pad + 1, len(lines))
                row = "\n".join(f"{label}:{j+1}: {lines[j][:350]}" for j in range(max(i-pad, last+1), end))
                last = end - 1
                if count > offset + limit or used + len(row) > budget:
                    return "\n".join(rows + [f"More at start={count}. Narrow path or reduce context."])
                if row:
                    rows.append(row)
                    used += len(row) + 1
        return "\n".join(rows + [f"{count} results, {skipped} unreadable or excluded files"])

    def patch(self, args):
        path = self.path(args["path"])
        edits = args["edits"]
        if not isinstance(edits, list) or not edits:
            raise ValueError("Missing edits")
        exists = path.exists()
        key, original = self.read(path, True) if exists else (None, "")
        text = original
        for edit in edits:
            old, new = edit["old"], edit["new"]
            if not isinstance(old, str) or not isinstance(new, str):
                raise ValueError("Expected text edits")
            if not old:
                if exists or len(edits) != 1:
                    raise ValueError("Empty old only creates a new file")
                text = new
            elif not exists or text.count(old) != 1:
                raise ValueError("Old text must match exactly once. Read the current range.")
            else:
                text = text.replace(old, new, 1)
        if exists and text == original:
            raise ValueError("No change")
        self.check()
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
            temp = Path(tmp.name)
            try:
                tmp.write(text.encode("utf-8"))
                tmp.close()
                self.check()
                if exists:
                    info = path.stat()
                    if stamp(info) != key or path.resolve() != path:
                        raise ValueError("File changed during edit")
                    temp.chmod(stat.S_IMODE(info.st_mode) & 0o777)
                    os.replace(temp, path)
                else:
                    os.link(temp, path)
            finally:
                temp.unlink(missing_ok=True)
        return f"Updated {args['path']} ({len(edits)} edits)"

    def safely(self, request, budget):
        try:
            return self.inspect(request["tool"], request, budget)
        except (ValueError, TypeError, KeyError, OSError) as exc:
            return f"Error: {exc}"

    def execute(self, name, args):
        if name == "apply_patch":
            return self.patch(args)
        if name == "parallel_tools":
            requests = args["requests"]
            if not isinstance(requests, list) or not 1 <= len(requests) <= 8:
                raise ValueError("Supply 1 to 8 read requests")
            with ThreadPoolExecutor(max_workers=min(4, len(requests))) as pool:
                results = list(pool.map(lambda req: self.safely(req, 12000 // len(requests)), requests))
            combined = "\n".join(f"[{i+1}] {result}" for i, result in enumerate(results))
            if all(result.startswith("Error: ") for result in results):
                raise ValueError(combined)
            return combined
        return self.inspect(name, args, 9000)


def install(ctl):
    agent = ctl.agent
    original = agent.tool_bash
    ws = Workspace(ctl.cwd, agent._check_cancel)

    def dispatch(args, k):
        command = str(args.get("command", "")).strip()
        if not command.startswith(PREFIX):
            return original(args, k)
        agent._check_cancel()
        if getattr(ctl, "permission_stop", None):
            return "Permission required\n[exit 1, 0.0s]"
        start = time.monotonic()
        try:
            name, values = decode(command) or (None, {})
            if name is None:
                raise ValueError("Invalid workspace call")
            if name == "incremental_test":
                argv = strings(values["runner"]) + strings(values["targets"])
                return original({**args, "command": shlex.join(argv), "timeout_s": values.get("timeout_s")}, k)
            gate = agent.tools_gate
            while gate is not None and not gate.wait(0.2):
                agent._check_cancel()
            output = ws.execute(name, values)
            code = 0
        except (OSError, KeyError, TypeError, ValueError) as exc:
            output, code = str(exc), 1
        return f"{output}\n[exit {code}, {time.monotonic()-start:.1f}s]"

    agent.tool_bash = dispatch
