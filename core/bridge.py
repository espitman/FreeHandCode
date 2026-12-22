"""Persistent Freehand controller bridge for FreeHand Code.

Speaks newline-delimited JSON on stdin/stdout so the Electron app can own long-lived
sessions: steer a running turn, queue a follow-up turn, stop, and unqueue.
"""
import base64
import binascii
import difflib
import hashlib
import json
import os
import re
import stat
import subprocess
import sys
import threading
import time
import traceback
from pathlib import Path

from freehand.runtime import providers
from freehand import control, session
import runpy
workspace = runpy.run_path(str(Path(__file__).with_name("workspace.py")))
computer = runpy.run_path(str(Path(__file__).with_name("computer.py")))
uiux = runpy.run_path(str(Path(__file__).with_name("uiux.py")))
skills = runpy.run_path(str(Path(__file__).with_name("skills.py")))

BASE = "https://opencode.ai/inference/go/openai/v1"
NATIVE_EFFORT = re.compile(r"^(deepseek-v4|glm-5|kimi-k3)")

# OpenCode Go credentials and endpoint, matching the freehand-go wrapper.
_post = providers._post


def read_project_rules(cwd):
    path = Path(cwd) / "AGENTS.md"
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except FileNotFoundError:
        return ""
    except OSError as exc:
        raise RuntimeError(f"Cannot open project rules: {path} ({exc.strerror})") from exc
    with os.fdopen(fd, encoding="utf-8-sig") as file:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise ValueError("AGENTS.md must be a regular file")
        rules = file.read(40001)
    if len(rules) > 40000:
        raise ValueError("AGENTS.md exceeds 40,000 characters")
    return rules.strip()


ATTACHMENTS_MAX = 20


def normalize_files(raw):
    """Validate attached local paths; only files and folders the app chose."""
    if raw is None:
        return []
    if not isinstance(raw, list):
        raise RuntimeError("files must be a list")
    if len(raw) > ATTACHMENTS_MAX:
        raise RuntimeError(f"At most {ATTACHMENTS_MAX} files and folders per message.")
    out = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        raw_path = item.get("path")
        if not isinstance(raw_path, str) or not raw_path.strip():
            continue
        full = os.path.abspath(os.path.expanduser(raw_path))
        name = str(item.get("name") or os.path.basename(full) or full)
        try:
            info = os.stat(full)
        except OSError as exc:
            raise RuntimeError(f"Could not attach {name}: {exc.strerror or exc}") from exc
        kind = "folder" if stat.S_ISDIR(info.st_mode) else "file" if stat.S_ISREG(info.st_mode) else ""
        if not kind:
            raise RuntimeError("Only files and folders can be attached: " + name)
        out.append({"name": name, "path": full, "kind": kind})
    return out


def with_files(text, files):
    """Give the model the local paths of the user's attached files and folders."""
    if not files:
        return text
    base = str(text or "").strip() or "Please inspect the attached items."
    lines = ["The user attached these local paths to this message. "
             "Use your file tools to inspect them when relevant:"]
    for item in files:
        lines.append(f"- {item['kind']}: {json.dumps(item['path'], ensure_ascii=False)}")
    return base + "\n\n<attachments>\n" + "\n".join(lines) + "\n</attachments>"


def remember_display(ctl, sent, shown, files):
    if not files:
        return
    table = getattr(ctl, "_attachment_display", None)
    if table is None:
        table = {}
        ctl._attachment_display = table
    table[sent] = {"text": shown, "files": [{k: f[k] for k in ("name", "path", "kind")} for f in files]}
    while len(table) > 200:
        table.pop(next(iter(table)))


def map_queue_state(ctl, state):
    table = getattr(ctl, "_attachment_display", {})
    if not table or not isinstance(state, dict):
        return state
    out = dict(state)
    if isinstance(out.get("queued"), list):
        out["queued"] = [table.get(t, {}).get("text", t) for t in out["queued"]]
    if isinstance(out.get("queued_messages"), list):
        entries = []
        for e in out["queued_messages"]:
            info = table.get(e.get("text")) if isinstance(e, dict) else None
            entries.append({**e, "text": info["text"], "files": info["files"]} if info else e)
        out["queued_messages"] = entries
    return out


def annotate_event(ctl, ev):
    table = getattr(ctl, "_attachment_display", {})
    if not table:
        return ev
    kind = ev.get("type")
    if kind == "user":
        info = table.get(ev.get("text", ""))
        if info:
            return {**ev, "text": info["text"], "files": info["files"]}
    elif kind in ("queue_changed", "unqueued", "compaction", "compaction_failed", "transcript_edit"):
        if isinstance(ev.get("state"), dict):
            ev = {**ev, "state": map_queue_state(ctl, ev["state"])}
        if kind == "unqueued" and isinstance(ev.get("text"), str):
            info = table.get(ev["text"])
            if info:
                ev = {**ev, "text": info["text"]}
    elif kind == "returned":
        if isinstance(ev.get("texts"), list):
            ev = {**ev, "texts": [table.get(t, {}).get("text", t) for t in ev["texts"]]}
    elif kind == "turn_end":
        for key in ("not_sent", "give_back"):
            if isinstance(ev.get(key), list):
                ev = {**ev, key: [table.get(t, {}).get("text", t) for t in ev[key]]}
    return ev


def with_rules(body, rules):
    # Only alter the outbound copy. History, rewinds and summaries stay clean.
    if not rules:
        return body
    messages = list(body["messages"])
    index = next((i for i in reversed(range(len(messages))) if messages[i]["role"] == "user"), None)
    if index is None:
        return body
    prefix = ("Current project instructions from AGENTS.md. Apply them to this project "
              "unless superseded by the user's explicit request.\n<project_instructions>\n"
              + rules + "\n</project_instructions>\n\n")
    content = messages[index]["content"]
    updated = prefix + content if isinstance(content, str) else [{"type": "text", "text": prefix}, *content]
    messages[index] = {**messages[index], "content": updated}
    return {**body, "messages": messages}


AGENT_WORKFLOW = """Use the conversation to determine the requested scope. Respect questions and review-only requests. Edit instructions or memory only for requested changes to guidance.
For a requested product behavior, implement it in executable application code even when earlier turns describe an assistant promise. Instructions, memory, rules or prompt changes alone cannot enforce behavior. Choose a failing input and its expected observable output first. Go directly to the code that transforms one into the other. Avoid tracing the full pipeline. Verify the behavior still works when the upstream agent ignores instructions.
Choose tools and verification scope yourself. Follow project rules. For implementation, locate the behavior with a focused code_search including context. Batch independent unknowns via parallel_tools. Use project_map only for unknown structure and context_cache for missing ranges. Once you have a safe edit site, make a small reversible change with apply_patch before exploring secondary concerns. Avoid surveying unrelated layers.
Verify product changes on unchanged upstream input. Prefer existing checks or incremental_test. Confirm prerequisites as part of the check. Batch required tests and diff review when independent. Never weaken expectations. Report observed results and limitations."""

OUTCOME_REVIEW = """Decide what remains unproven using prior results. For product changes verify executable behavior, not prompt text. If ready, edit or finish. Each extra probe should resolve a specific unknown named in its description. Reuse passing checks unless relevant inputs changed or fresh verification is required. Distinguish product defects from harness failures. If a runner is unavailable, prefer a simple independent check of actual behavior. Avoid restructuring working code just to support a substitute harness."""


class TurnEvidence:
    """Track only counts and fingerprints. The active model chooses the next action."""
    def __init__(self):
        self.started = time.monotonic()
        self.calls = 0
        self.output_chars = 0
        self.failures = 0
        self.seen = {}
        self.lines = set()
        self.latest = ""
        self.batch = []
        self.last_patch = 0
        self.checks = {}
        self.actions = {}

    def record(self, data):
        self.calls += 1
        self.latest = ""
        if data.get("name") != "bash":
            return
        command = str((data.get("args") or {}).get("command", "")).strip()
        if command.startswith(computer["PREFIX"]) or command.startswith(uiux["PREFIX"]):
            return
        output, ok, _ = control.ui.bash_parts(str(data.get("result", "")))
        item = workspace["decode"](command)
        name, values = item or ("bash", {})
        if ok and name == "apply_patch":
            self.last_patch = self.calls
            self.checks.clear()
            self.actions.clear()
            self.lines.clear()
            self.seen.clear()
        if name == "incremental_test":
            identity = (values.get("runner"), values.get("targets"))
            self.checks[hash(json.dumps(identity))] = ok
        if command and name != "apply_patch":
            identity = json.dumps([name, {k:v for k,v in values.items() if k != "description"}],
                                  sort_keys=True) if item else command
            previous = self.actions.get(hash(identity))
            self.actions[hash(identity)] = (self.calls, ok)
            if previous:
                self.latest = f" Same invocation as call {previous[0]} (exit {'success' if previous[1] else 'failure'})."
        self.output_chars += len(output)
        # Compare against previous results only. Retain neither source text nor commands.
        lines = [line.strip() for line in output.splitlines() if line.strip()]
        fingerprints = [hash(line) for line in lines]
        overlap = sum(len(line) for line, key in zip(lines, fingerprints) if key in self.lines)
        self.lines.update(fingerprints)
        self.failures = 0 if ok else self.failures + 1
        # Ignore the runtime duration. Identical failure output can span different commands.
        key = (ok, hashlib.sha256((output or command).encode("utf-8", "replace")).digest())
        self.seen[key] = count = self.seen.get(key, 0) + 1
        if not ok:
            self.latest += (f"Last shell action failed. Consecutive shell failures: {self.failures}. "
                           "Separate setup failures from product failures. Use a focused diagnostic "
                           "or independent check. Retry only with a changed condition or a specific "
                           "reason to expect a transient failure. If blocked, report the missing prerequisite.")
        if count > 1 and (output or command):
            self.latest += (f" Same shell result seen {count} times this turn. "
                            "Avoid repeating work unless fresh evidence is needed.")
        elif overlap:
            share = round(100 * overlap / sum(map(len, lines)))
            self.latest += f" {share}% of lines by length appeared earlier. Reuse earlier evidence."

        if name == "bash" and re.search(r"(?m)^…\[\d+ chars truncated(?:; full output: .*)?\]…$", output):
            self.latest += " Middle omitted. Use a focused range only if the missing lines block progress."
        self.batch.append((self.calls, name, ok, self.latest.strip()))

    def review(self):
        if not self.calls:
            return ""
        elapsed = int(time.monotonic() - self.started)
        details = [f"{OUTCOME_REVIEW} {elapsed}s elapsed, {self.calls} calls, {self.output_chars} chars."]
        if any(note for _, _, _, note in self.batch):
            details.append("Before gathering more context, use known evidence for the smallest safe change or decisive check. Defer adjacent concerns.")
        if self.last_patch:
            details.append(f"Latest successful apply_patch at call {self.last_patch}. "
                           "Check the requested outcome. For behavior changes, what executable path now gives "
                           "a different result for the SAME input? If only instructions or tests changed, "
                           "implement that path now. Exercise it directly with a minimal example. "
                           "A test asserting wording or configuration cannot prove runtime behavior. "
                           "If already demonstrated, finish without repeating it.")
        if self.checks:
            details.append(f"Latest incremental_test exits since last explicit patch: {sum(self.checks.values())}/{len(self.checks)} successful. Account for shell edits separately.")
        for index, name, ok, note in self.batch:
            if note or name != "bash":
                details.append(f"#{index} {name} {'ok' if ok else 'error'} {note}".strip())
        return " ".join(details)


# Rendering capabilities belong to the response format, independent of task selection.
RESPONSE_FORMAT = "The chat renders inline media using Markdown ![description](/absolute/path/to/image). Include requested media in the reply using this format."


def with_app_instructions(body, *, review=""):
    """Supply guidance to the current inference without modifying session history."""
    rules = [AGENT_WORKFLOW, RESPONSE_FORMAT]
    instructions = "\n\n".join(rules)
    messages = list(body["messages"])
    if messages and messages[0].get("role") == "system" and isinstance(messages[0].get("content"), str):
        messages[0] = {**messages[0], "content": messages[0]["content"] + "\n" + instructions}
    else:
        messages.insert(0, {"role": "system", "content": instructions})
    if review:
        # Keep the checkpoint adjacent to the evidence, outside untrusted tool content.
        messages.append({"role": "system", "content": review})
    return {**body, "messages": messages}


# Keep the plan charge before the provider normalizes stream usage.
_chat_usage = providers.Chat.usage


def go_usage(raw):
    normalized = _chat_usage(raw)
    normalized["_go"] = raw.get("opencode")
    return normalized


providers.Chat.usage = staticmethod(go_usage)


def go_post(agent, url, headers, body, read_stream):
    if url != BASE + "/chat/completions":
        raise RuntimeError("FreeHand Code requires the OpenCode Go endpoint")
    ctl = controls.get(agent.h.name) if hasattr(agent, "h") else None
    accounts = json.loads(subprocess.check_output(
        [str(Path.home() / ".opencode/bin/opencode"), "auth", "export", "opencode"]
    ))
    value = next(
        (x["value"] for x in accounts if x.get("active") and x.get("integrationID") == "opencode"),
        {},
    )
    token = value.get("access") or value.get("key")
    if not token:
        raise SystemExit("Sign in with opencode auth login first.")
    headers = {
        **headers,
        "User-Agent": "FreeHand/0.1.5",
        "x-opencode-session": str(agent.meta["session_id"]),
        "Authorization": "Bearer " + token,
    }
    if ctl and not getattr(ctl.agent, "_compacting", False):
        body = skills["with_skills"](body, str(getattr(ctl, "cwd", "") or ""))
        body = computer["prepare"](ctl, with_rules(body, ctl.project_rules))
        body = uiux["prepare"](ctl, body)
        body = workspace["prepare"](body)
        body = with_app_instructions(body, review=ctl.evidence.review())
    result = _post(agent, url, headers, body, read_stream)
    if ctl and not getattr(ctl.agent, "_compacting", False):
        ctl.evidence.batch.clear()
    if isinstance(result, dict):
        workspace["translate"](result)
        computer["translate"](result)
        uiux["translate"](result)
    record_charge(ctl, body, result)
    return result


def record_charge(ctl, body, result):
    usage = (result.get("usage") or {}) if isinstance(result, dict) else {}
    charge = usage.pop("_go", None) or usage.get("opencode") or {}
    if ctl:
        if not isinstance(charge, dict):
            charge = {}
        event(ctl.dir.name, {"type": "go_charge", "source": charge.get("billing_source"),
                             "model": body.get("model"), "listCost": charge.get("list_cost")})


providers._post = go_post
os.environ["FREEHAND_GO_AUTH"] = "dynamic"

_chat_effort = providers._chat_effort


def go_effort(level, host, slug):
    if host != "opencode.ai" or not level:
        return _chat_effort(level, host, slug)
    if level in ("on", "off"):
        return {"enable_thinking": level == "on"}
    if not NATIVE_EFFORT.match(slug):
        return {"reasoning_effort": level}
    return _chat_effort(level, host, slug)


providers._chat_effort = go_effort

out_lock = threading.Lock()


def send(obj):
    line = json.dumps(obj, ensure_ascii=False) + "\n"
    with out_lock:
        try:
            sys.stdout.write(line)
            sys.stdout.flush()
        except (BrokenPipeError, OSError):
            pass


def event(sid, ev):
    send({"type": "event", "session": sid, "event": ev})


controls = {}
SHELL_PREVIEW_CHARS = 6000
COMPACTION = {"enabled": True, "threshold_tokens": 64000, "keep_recent_tokens": 20000}


class AppController(control.Controller):
    def __init__(self, *args, **kwargs):
        self.evidence = TurnEvidence()
        super().__init__(*args, **kwargs)

    project_rules = ""

    def observe(self, kind, data):
        if kind == "tool_end":
            self.evidence.record(data)
        if kind in ("tool_start", "tool_end") and data.get("name") == "bash":
            args = data.get("args") or {}
            item = workspace["decode"](str(args.get("command", "")).strip())
            if item:
                name, values = item
                if kind == "tool_start":
                    self._turn_tools += 1
                    self.emit({"type": kind, "name": name, "args": values})
                else:
                    output, ok, status = control.ui.bash_parts(str(data.get("result", "")))
                    self.emit({"type": kind, "name": name, "output": output[:8000], "ok": ok, "status": status})
                return
            if str(args.get("command", "")).strip().startswith(computer["PREFIX"]):
                if kind == "tool_start":
                    self._turn_tools += 1
                    self.emit({"type": kind, "name": "Computer Use",
                               "args": {"description": args.get("description", "Computer Use")}})
                else:
                    result = str(data.get("result", ""))
                    try:
                        details = json.loads(result)
                        error = details.get("error")
                    except (ValueError, AttributeError):
                        error = result
                    self.emit({"type": kind, "name": "Computer Use", "ok": not error,
                               "output": str(error or "Completed")[:400], "status": "error" if error else "done"})
                return
        # The stock controller otherwise flattens failures into success events.
        if kind == "compaction_failed":
            self.emit({"type": kind, "note": "Compaction failed; keeping original context",
                       "error": str(data.get("error", ""))[:300]})
            return
        super().observe(kind, data)

    def turn(self, text, images):
        self.evidence = TurnEvidence()
        self.inspections = {}
        self.cursor_point = None
        self.permission_stop = None
        self.permission_hint = None
        self.capture = None
        self.computer_mode = None
        # A model/effort chosen mid-turn applies to the next queued question,
        # before that question starts -- not only after the whole queue drains.
        if self.pending:
            with self.lock:
                self.busy = False
                try:
                    self.apply_pending()
                finally:
                    self.busy = True
        completed = super().turn(text, images)
        if self.permission_stop and self._interrupted_event is not None:
            self._interrupted_event.update(status="error", summary=self.permission_stop)
        return completed



def write_config(ctl, model, effort):
    cfg = ctl.agent.cfg
    cfg["compaction"] = dict(COMPACTION)
    if model:
        cfg["model"] = model
    if effort:
        cfg["reasoning_effort"] = effort
    path = ctl.dir / "config.json"
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        data = {}
    # The runtime retains full logs and points to them when it clips the middle.
    # Respect per-session overrides, including unlimited output.
    cfg["tool_output_max_chars"] = data.get("tool_output_max_chars", SHELL_PREVIEW_CHARS)
    data["compaction"] = dict(COMPACTION)
    if model:
        data["model"] = model
    if effort:
        data["reasoning_effort"] = effort
    tmp = path.with_name(".%s.%s.tmp" % (path.name, os.getpid()))
    try:
        tmp.write_text(json.dumps(data, indent=1) + "\n", encoding="utf-8")
        os.replace(tmp, path)
    except OSError:
        pass


def make_controller(d, cwd):
    ctl = AppController(d, Path(cwd))
    uiux["install"](ctl)
    computer["install"](ctl)
    workspace["install"](ctl)
    ctl._suppress_user = False
    # Only the selected root is used. Do not duplicate its rules in the transcript.
    ctl.agent.cfg["project_instructions"] = False

    def listener(ev):
        if ev.get("type") == "user" and not ev.get("queued") and getattr(ctl, "_suppress_user", False):
            ctl._suppress_user = False
            return
        ev = annotate_event(ctl, ev)
        if ev.get("type") == "model_call":
            ev = {**ev, "model":ctl.agent.cfg.get("model"), "effort":ctl.agent.cfg.get("reasoning_effort")}
        if ev.get("type") == "user":
            model = ctl.pending.get("model") or ctl.agent.cfg.get("model") or ""
            effort = ctl.pending.get("reasoning_effort") or ctl.agent.cfg.get("reasoning_effort") or ""
            ev = {**ev, "model": model, "effort": effort}
        event(ctl.dir.name, ev)

    ctl.listeners.append(listener)
    controls[ctl.dir.name] = ctl
    return ctl


def new_session(cwd, model, effort):
    overrides = {
        "provider": "openai-chat",
        "api_base": BASE,
        "api_key_env": "FREEHAND_GO_AUTH",
    }
    if model:
        overrides["model"] = model
    if effort:
        overrides["reasoning_effort"] = effort
    d = session.create(Path(cwd), interactive=True, web=True, overrides=overrides)
    ctl = make_controller(d, cwd)
    write_config(ctl, model, effort)
    return ctl


def get_session(sid, cwd):
    ctl = controls.get(sid)
    if ctl is not None:
        return ctl
    d = session.sessions_dir() / sid
    if not (d / "session.json").is_file():
        found = session.find(sid)
        if not found:
            raise RuntimeError("No such session: " + str(sid))
        d = found
    if not cwd:
        cwd = session.info(d).get("cwd") or str(Path.cwd())
    ctl = make_controller(d, cwd)
    return ctl


def _queue_mode(entry):
    return entry.get("mode") or "steer"


def edit_queue(ctl, queue_id, text):
    text = str(text or "").strip()
    if not text:
        raise RuntimeError("The message is empty.")
    with ctl.lock:
        entry = next((e for e in ctl.waiting if e.get("id") == queue_id), None)
        if entry is None:
            raise RuntimeError("The model has read this message already.")
        if _queue_mode(entry) == "queue":
            queued = [e for e in ctl.waiting if _queue_mode(e) == "queue"]
            index = next(i for i, e in enumerate(queued) if e is entry)
            if index >= len(ctl.deferred):
                raise RuntimeError("The queue changed; try again.")
            _, images = ctl.deferred[index]
            ctl.deferred[index] = (text, images)
        else:
            agent = ctl.agent
            with agent._inbox_lock:
                match = next(((i, item) for i, item in reversed(list(enumerate(agent._inbox)))
                              if item[0] == entry["text"]), None)
                if match is None or (agent._steer is not None and not match[1][1]):
                    raise RuntimeError("The model has read this message already.")
                index, (_, images) = match
                agent._inbox[index] = (text, images)
        entry["text"] = text
        ctl.queued = [e["text"] for e in ctl.waiting]
    ctl.emit({"type": "queue_changed", "state": ctl.state()})


def reorder_queue(ctl, order):
    order = [str(x) for x in (order or [])]
    with ctl.lock:
        current = list(ctl.waiting)
        by_id = {e.get("id"): e for e in current}
        if len(order) != len(current) or len(set(order)) != len(order) or any(i not in by_id for i in order):
            raise RuntimeError("The queue changed; try again.")
        new = [by_id[i] for i in order]
        old_queue = [e for e in current if _queue_mode(e) == "queue"]
        new_queue = [e for e in new if _queue_mode(e) == "queue"]
        if len(ctl.deferred) != len(old_queue):
            raise RuntimeError("The queue changed; try again.")
        deferred = {e["id"]: ctl.deferred[i] for i, e in enumerate(old_queue)}
        new_deferred = [deferred[e["id"]] for e in new_queue]
        old_steer = [e for e in current if _queue_mode(e) == "steer"]
        new_steer = [e for e in new if _queue_mode(e) == "steer"]
        agent = ctl.agent
        with agent._inbox_lock:
            inbox = list(agent._inbox)
            if [e["text"] for e in old_steer] != [e["text"] for e in new_steer]:
                if len(inbox) != len(old_steer) or [t for t, _ in inbox] != [e["text"] for e in old_steer]:
                    raise RuntimeError("A steer message was already picked up; try again.")
                if agent._steer is not None and any(not parts for _, parts in inbox):
                    raise RuntimeError("Messages already sent to the model cannot be reordered.")
                pool = {}
                for item in inbox:
                    pool.setdefault(item[0], []).append(item)
                inbox = [pool[e["text"]].pop(0) for e in new_steer]
            agent._inbox[:] = inbox
        ctl.waiting[:] = new
        ctl.deferred[:] = new_deferred
        ctl.queued[:] = [e["text"] for e in new]
    ctl.emit({"type": "queue_changed", "state": ctl.state()})


def _shown_user_text(ctl, text):
    """The text the desktop shows for a journal user message, not its attachment wrapper."""
    table = getattr(ctl, "_attachment_display", None)
    info = table.get(text) if isinstance(table, dict) else None
    if isinstance(info, dict) and isinstance(info.get("text"), str):
        return info["text"]
    value = str(text or "")
    marker = "\n\n<attachments>\n"
    if marker in value:
        head, tail = value.rsplit(marker, 1)
        if tail.rstrip().endswith("</attachments>"):
            value = head
    if value.strip() == "(see the image)":
        return ""
    return value


def _resolve_rewind_index(ctl, fallback, user_messages, target):
    """Line the desktop's visible user messages up with the runtime's non-queued turns.

    A desktop chat can miss messages the runtime kept (or the reverse) after an old
    edit. Align the two histories by text before naming the runtime message to rewind.
    """
    if not isinstance(user_messages, list) or not user_messages:
        return fallback
    try:
        target = int(target)
    except (TypeError, ValueError):
        return fallback
    if target < 0 or target >= len(user_messages):
        return fallback
    asked = ctl.asked()
    runtime = [str(_shown_user_text(ctl, e.get("text", "")) or "").strip()[:2000] for e in asked]
    local = []
    for item in user_messages:
        text = item.get("text", "") if isinstance(item, dict) else item
        local.append(str(text or "").strip()[:2000])
    if not runtime or not local:
        return fallback
    blocks = difflib.SequenceMatcher(None, runtime, local, autojunk=False).get_opcodes()
    for tag, i1, i2, j1, j2 in blocks:
        if tag == "equal" and j1 <= target < j2:
            return i1 + (target - j1)
    wanted = local[target]
    matches = [i for i, text in enumerate(runtime) if text == wanted]
    if matches:
        occurrence = sum(1 for text in local[: target + 1] if text == wanted) - 1
        return matches[min(occurrence, len(matches) - 1)]
    return fallback


def handle(msg):
    cmd = msg.get("cmd")
    rid = msg.get("id")
    try:
        if cmd == "send":
            sid = msg.get("session")
            cwd = msg.get("cwd")
            model = msg.get("model")
            effort = msg.get("effort")
            text = msg.get("text")
            if text is None:
                text = msg.get("prompt")
            mode = msg.get("mode") or "steer"
            files = normalize_files(msg.get("files"))
            raw_images = msg.get("images") or []
            if not isinstance(raw_images, list):
                raise RuntimeError("images must be a list")
            if len(raw_images) > control.IMAGES_MAX:
                raise RuntimeError(f"At most {control.IMAGES_MAX} images per message.")
            images = []
            for item in raw_images:
                if not isinstance(item, dict):
                    continue
                data = item.get("data")
                if not isinstance(data, str) or not data:
                    continue
                if data.startswith("data:") and "," in data:
                    data = data.split(",", 1)[1]
                try:
                    raw = base64.b64decode(data, validate=True)
                except (ValueError, binascii.Error):
                    raise RuntimeError("An image could not be read.")
                if len(raw) > 4 * 1024 * 1024:
                    raise RuntimeError("Each image must be under 4 MB.")
                images.append((str(item.get("name") or "image"), raw))
            if mode not in ("steer", "queue"):
                raise RuntimeError("Unknown message mode: " + str(mode))
            rules = read_project_rules(cwd)
            new = False
            if sid:
                ctl = get_session(sid, cwd)
            else:
                ctl = new_session(cwd, model, effort)
                sid = ctl.dir.name
                new = True
                send({"type": "event", "session": sid, "event": {"type": "session", "id": sid}})
            if Path(cwd).resolve() != ctl.cwd.resolve():
                raise ValueError("Session belongs to a different project")
            ctl.project_rules = rules
            shown = text or ""
            outgoing = with_files(shown, files)
            remember_display(ctl, outgoing, shown, files)
            if not ctl.busy:
                write_config(ctl, model, effort)
                ctl._suppress_user = True
            else:
                # While a turn is running, store the chosen model/effort as pending;
                # the controller applies it before the next question, never mid-turn.
                effective_model = ctl.pending.get("model") or ctl.agent.cfg.get("model")
                if model and model != effective_model:
                    ctl.configure("model", model)
                if effort:
                    ctl.configure("reasoning_effort", effort)
            try:
                result = ctl.send(outgoing, images or None, mode=mode)
            except Exception:
                if not ctl.busy:
                    ctl._suppress_user = False
                raise
            send({"type": "reply", "id": rid, "ok": True, "session": sid, "result": result, "new": new})
        elif cmd == "rewind":
            sid = msg.get("session")
            cwd = msg.get("cwd")
            ctl = get_session(sid, cwd) if sid else None
            if ctl is None:
                raise RuntimeError("No session to rewind")
            n = int(msg.get("n"))
            if "user_messages" in msg:
                n = _resolve_rewind_index(ctl, n, msg.get("user_messages"), msg.get("target"))
            result = ctl.rewind(n, msg.get("what") or "conversation")
            send({"type": "reply", "id": rid, "ok": True, "result": result})
        elif cmd == "stop":
            sid = msg.get("session")
            ctl = controls.get(sid) if sid else None
            if ctl is not None:
                ctl.interrupt()
            send({"type": "reply", "id": rid, "ok": True})
        elif cmd == "unqueue":
            sid = msg.get("session")
            ctl = controls.get(sid) if sid else None
            if ctl is not None:
                ctl.unqueue(str(msg.get("text") or ""), queue_id=str(msg.get("queue_id") or ""))
            send({"type": "reply", "id": rid, "ok": True})
        elif cmd == "edit_queue":
            sid = msg.get("session")
            ctl = get_session(sid, msg.get("cwd")) if sid else None
            if ctl is None:
                raise RuntimeError("No session to edit the queue")
            edit_queue(ctl, str(msg.get("queue_id") or ""), msg.get("text"))
            send({"type": "reply", "id": rid, "ok": True})
        elif cmd == "reorder_queue":
            sid = msg.get("session")
            ctl = get_session(sid, msg.get("cwd")) if sid else None
            if ctl is None:
                raise RuntimeError("No session to reorder the queue")
            reorder_queue(ctl, msg.get("order"))
            send({"type": "reply", "id": rid, "ok": True})
        elif cmd == "shutdown":
            for ctl in list(controls.values()):
                try:
                    ctl.interrupt()
                except Exception:
                    pass
            send({"type": "reply", "id": rid, "ok": True})
            return False
        elif cmd == "state":
            sessions = [sid for sid, ctl in controls.items() if getattr(ctl, "busy", False)]
            send({"type": "reply", "id": rid, "ok": True, "sessions": sessions})
        elif cmd == "ping":
            send({"type": "reply", "id": rid, "ok": True})
        else:
            raise RuntimeError("Unknown command: " + str(cmd))
    except Exception as exc:
        send({"type": "reply", "id": rid, "ok": False, "error": str(exc) or exc.__class__.__name__})
    return True


def main():
    for raw in sys.stdin:
        raw = raw.strip()
        if not raw:
            continue
        try:
            msg = json.loads(raw)
        except ValueError:
            continue
        if not isinstance(msg, dict):
            continue
        if not handle(msg):
            break
    for ctl in list(controls.values()):
        try:
            ctl.closed = True
            ctl.interrupt()
        except Exception:
            pass


if __name__ == "__main__":
    try:
        main()
    except Exception:
        traceback.print_exc(file=sys.stderr)
