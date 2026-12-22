"""Check the local UI/UX Pro Max tool adapter and its bridge wiring."""
import json
import runpy
import subprocess
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

root = Path(__file__).resolve().parents[1]
adapter = runpy.run_path(str(root / "core/uiux.py"))
ctl = SimpleNamespace(agent=SimpleNamespace(tool_bash=lambda args, k: "shell"))
adapter["install"](ctl)

body = {"model": "test", "tools": [{"type": "function"}],
        "messages": [{"role": "system", "content": "base"},
                     {"role": "user", "content": "design a dashboard"}]}
prepared = adapter["prepare"](ctl, body)
tool = prepared["tools"][-1]["function"]
assert tool["name"] == "ui_ux_search"
assert tool["parameters"]["required"] == ["query"]
assert "domain" in tool["parameters"]["properties"]
assert "stack" in tool["parameters"]["properties"]
assert adapter["RULE"] in prepared["messages"][0]["content"]
assert len(adapter["prepare"](ctl, body)["tools"]) == 2
assert adapter["prepare"](ctl, {"messages": []}) == {"messages": []}

history = {"messages": [{"role": "assistant", "tool_calls": [{"function": {
    "name": "bash", "arguments": json.dumps({
        "command": "ui_ux_search " + json.dumps({"query": "dashboard"})})}}]}]}
restored = adapter["prepare"](ctl, history)["messages"][0]["tool_calls"][0]["function"]
assert restored["name"] == "ui_ux_search"
assert json.loads(restored["arguments"]) == {"query": "dashboard"}

raw = {"output": {"tool_calls": [{"function": {
    "name": "ui_ux_search", "arguments": json.dumps({
        "query": "glassmorphism dashboard", "domain": "style", "max_results": 1})}}]}}
adapter["translate"](raw)
args = json.loads(raw["output"]["tool_calls"][0]["function"]["arguments"])
assert args["command"].startswith("ui_ux_search ")
result = json.loads(ctl.agent.tool_bash(args, 1))
assert "error" not in result and result["results"]
assert result["domain"] == "style"

auto = json.loads(ctl.agent.tool_bash({"command": "ui_ux_search " + json.dumps(
    {"query": "glassmorphism dashboard", "max_results": 1})}, 1))
assert "error" not in auto and auto["results"]
stack = json.loads(ctl.agent.tool_bash({"command": "ui_ux_search " + json.dumps(
    {"query": "button accessibility", "stack": "react", "max_results": 1})}, 1))
assert "error" not in stack and stack["results"]
for bad in ({"query": ""}, {"query": "x" * 501}, {"query": "x", "domain": "nope"},
            {"query": "x", "stack": "nope"}, {"query": "x", "domain": "style", "stack": "react"},
            {"query": "x", "max_results": 0}, {"query": "x", "max_results": "x"}):
    assert "error" in json.loads(ctl.agent.tool_bash(
        {"command": "ui_ux_search " + json.dumps(bad)}, 1))
for malformed in ("ui_ux_search []", "ui_ux_search {", "ui_ux_search null"):
    assert "error" in json.loads(ctl.agent.tool_bash({"command": malformed}, 1))
assert ctl.agent.tool_bash({"command": "echo ok"}, 1) == "shell"

# The bridge must expose the tool, restore history calls, and translate results.
bridge = runpy.run_path(str(root / "core/bridge.py"))
post = bridge["go_post"]
env = post.__globals__
controller = bridge["AppController"]
bctl = object.__new__(controller)
bctl.pending = None
bctl.evidence = bridge["TurnEvidence"]()
bctl.project_rules = ""
bctl.agent = SimpleNamespace(h=SimpleNamespace(name="test"), meta={"session_id": "test"})
request_body = {"model": "test", "messages": [{"role": "user", "content": "hi"}],
                "tools": [{"type": "function", "function": {"name": "bash"}}]}
reply = {"output": {"tool_calls": [{"function": {
    "name": "ui_ux_search", "arguments": json.dumps({"query": "dashboard"})}}]}}
auth = b'[{"active":true,"integrationID":"opencode","value":{"key":"test"}}]'
with patch.dict(env["controls"], test=bctl), \
        patch.dict(env["computer"], prepare=lambda _, b: b, translate=lambda _: None), \
        patch("subprocess.check_output", return_value=auth), \
        patch.dict(env, record_charge=lambda *_: None), \
        patch.dict(env, _post=Mock(return_value=reply)):
    returned = post(bctl.agent, env["BASE"] + "/chat/completions", {}, request_body, None)
    sent = env["_post"].call_args.args[3]
    assert any(t.get("function", {}).get("name") == "ui_ux_search" for t in sent["tools"])
    assert any(adapter["RULE"] in str(m.get("content", "")) for m in sent["messages"])
    assert returned["output"]["tool_calls"][0]["function"]["name"] == "bash"
    assert json.loads(returned["output"]["tool_calls"][0]["function"]["arguments"])["command"].startswith("ui_ux_search ")
print("UI/UX tool passed")
