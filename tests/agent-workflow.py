"""Check the guidance seen by the active model without contacting a provider."""
import json
import runpy
import tempfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

bridge = runpy.run_path(str(Path(__file__).resolve().parents[1] / "core/bridge.py"))
post = bridge["go_post"]
env = post.__globals__
controller = bridge["AppController"]
ctl = object.__new__(controller)
ctl.pending = None
ctl.evidence = bridge["TurnEvidence"]()
ctl.agent = SimpleNamespace(h=SimpleNamespace(name="test"), meta={"session_id": "test"})
ctl.project_rules = "Keep the public API stable."
body = {"messages": [{"role": "system", "content": "base"}, {"role": "user", "content": "بررسی کن"}]}
auth = b'[{"active":true,"integrationID":"opencode","value":{"key":"test"}}]'


def request():
    before = send.call_count
    post(ctl.agent, env["BASE"] + "/chat/completions", {}, body, None)
    assert send.call_count == before + 1
    return send.call_args.args[3]


with patch.dict(env["controls"], test=ctl), patch.dict(env["computer"], prepare=lambda _, b: dict(b, tools=["test"])), \
        patch.dict(env["uiux"], prepare=lambda _, b: b), \
        patch.dict(env["skills"], with_skills=lambda b, *_: b), \
        patch("subprocess.check_output", return_value=auth), patch.dict(env, record_charge=lambda *_: None), \
        patch.dict(env, _post=Mock(return_value=None)), \
        patch.object(controller.__base__, "observe"), patch.object(controller.__base__, "turn"):
    send = env["_post"]
    initial = request()
    system, user = initial["messages"]
    assert system["content"].startswith("base") and env["AGENT_WORKFLOW"] in system["content"]
    assert env["OUTCOME_REVIEW"] not in system["content"]
    assert ctl.project_rules in user["content"] and user["content"].endswith("بررسی کن")
    assert initial["tools"] == ["test"]
    tool = {"role": "tool", "tool_call_id": "test", "content": "failed"}
    body["messages"].append(tool)
    def shell(command, result):
        ctl.observe("tool_end", {"name": "bash", "args": {"command": command}, "result": result})
        outgoing = request()["messages"]
        assert outgoing[:-1] == [system, user, tool]
        assert outgoing[-1]["role"] == "system"
        review = outgoing[-1]["content"]
        assert review.startswith(env["OUTCOME_REVIEW"])
        assert "private-output" not in review and command not in review
        return review

    first = shell("probe-A", "private-output\n[exit 1, 0.1s]")
    assert "14 chars" in first
    with patch.object(env["time"], "monotonic", return_value=ctl.evidence.started + 17):
        assert "17s elapsed" in ctl.evidence.review()
    assert "failures: 1" in first and "seen" not in first
    second = shell("probe-B", "private-output\n[exit 1, 9.0s]")
    assert "failures: 2" in second and "seen 2 times" in second
    success = shell("probe-C", "private-output\n[exit 0, 0.1s]")
    assert "failed" not in success and "seen" not in success
    assert "seen 2 times" in shell("probe-C", "private-output\n[exit 0, 1.2s]")
    assert "seen" not in shell("probe-C", "changed\n[exit 0, 1.2s]")
    assert "failed" in shell("probe-D", "[killed after 30s timeout]")
    ctl.observe("tool_end", {"name": "other", "result": "arbitrary"})
    assert "failed" not in ctl.evidence.review()
    assert ctl.evidence.calls == 7
    assert "appeared" not in shell("probe-E", "alpha\nalpha\n[exit 0, 0.1s]")
    overlap = shell("probe-F", "  alpha\nbravo\n[exit 0, 0.1s]")
    assert "50%" in overlap and "alpha" not in overlap
    assert "appeared" not in shell("probe-G", "delta\n[exit 0, 0.1s]")
    truncated = shell("probe-H", "start\n…[150 chars truncated; full output: private-output]…\nend\n[exit 0, 0.1s]")
    assert "Middle omitted" in truncated
    # A later success in the same model round must not hide an earlier error.
    def workspace_result(name, args, code=0):
        command = env["workspace"]["PREFIX"] + json.dumps([name, args])
        ctl.evidence.record({"name": "bash", "args": {"command": command},
                             "result": f"private-output-{name}-{code}\n[exit {code}, 0.1s]"})

    target = {"runner": ["private-runner"], "targets": ["private-test"]}
    workspace_result("incremental_test", target, 1)
    workspace_result("code_search", {"terms": ["private-term"]})
    review = request()["messages"][-1]["content"]
    assert "incremental_test error" in review and "code_search ok" in review
    assert "private-" not in review and "0/1 successful" in review
    assert "incremental_test error" not in request()["messages"][-1]["content"]
    workspace_result("incremental_test", dict(target, description="changed"), 0)
    review = request()["messages"][-1]["content"]
    assert "Same invocation" in review and "1/1 successful" in review
    workspace_result("apply_patch", {}, 1)
    assert "1/1 successful" in request()["messages"][-1]["content"]
    workspace_result("apply_patch", {})
    workspace_result("incremental_test", target)
    review = request()["messages"][-1]["content"]
    assert "SAME input" in review and "SAME input" not in initial["messages"][0]["content"]
    assert "Latest successful apply_patch" in review and "Same invocation" not in review
    assert "seen" not in review
    ctl.agent._compacting = True
    assert request() == body
    ctl.agent._compacting = False
    assert body["messages"].pop() == tool
    ctl.turn("next", [])
    assert request() == initial
    assert not ctl.evidence.lines and not ctl.evidence.output_chars
    del env["controls"]["test"]
    assert request() == body
    assert [m["content"] for m in body["messages"]] == ["base", "بررسی کن"]

# Configuration applies to both new and resumed chats without rewriting user preferences.
with tempfile.TemporaryDirectory() as directory:
    ctl.dir = Path(directory)
    ctl.agent.cfg = {}
    config = ctl.dir / "config.json"
    bridge["write_config"](ctl, None, None)
    assert ctl.agent.cfg["tool_output_max_chars"] == bridge["SHELL_PREVIEW_CHARS"]
    assert "tool_output_max_chars" not in json.loads(config.read_text())
    for limit in (1234, -1):
        config.write_text(json.dumps({"tool_output_max_chars": limit}))
        bridge["write_config"](ctl, None, None)
        assert ctl.agent.cfg["tool_output_max_chars"] == limit
        assert json.loads(config.read_text())["tool_output_max_chars"] == limit
print("Agent workflow passed")
