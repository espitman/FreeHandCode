import json
import runpy
import subprocess
import tempfile
import threading
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

tools = runpy.run_path(str(Path(__file__).resolve().parents[1] / "core/workspace.py"))
shell = {"type":"function", "function":{"name":"bash"}}
body = {"messages":[], "tools":[shell]}
prepared = tools["prepare"](body)
assert "specific unanswered question" in prepared["tools"][0]["function"]["description"]
assert "description" not in shell["function"]
assert len(prepared["tools"]) == 7 and len(body["tools"]) == 1
assert tools["prepare"]({"messages":[]}) == {"messages":[]}

with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp).resolve()
    subprocess.run(["git", "init", "-q"], cwd=root, check=True)
    (root / ".gitignore").write_text("ignored\n")
    (root / "ignored").write_text("target")
    src = root / "sample"
    src.write_text("before\nTarget\nafter\n")
    src.chmod(0o755)
    (root / "link").symlink_to("/etc/hosts")
    ws = tools["Workspace"](root, lambda: None)
    mapped = ws.execute("project_map", {})
    assert "sample" in mapped and "ignored" not in mapped and "link" not in mapped
    assert "sample:2: Target" in ws.execute("code_search", {"terms":["target"]})
    read = {"path":"sample","start":2,"limit":1}
    page = ws.execute("context_cache", read)
    revision = page.split()[1].rstrip(",")
    assert "2: Target" in page and "after" not in page
    assert "Unchanged" in ws.execute("context_cache", dict(read, revision=revision))
    assert "Target" in ws.execute("context_cache", dict(read, start=1, limit=3, revision=revision))
    src.write_text("before\nEdited\nafter\n")
    assert "Edited" in ws.execute("context_cache", dict(read, revision=revision))
    barrier = threading.Barrier(2, timeout=3)
    inspect = ws.inspect
    def together(*args):
        barrier.wait()
        return inspect(*args)
    with patch.object(ws, "inspect", side_effect=together):
        output = ws.execute("parallel_tools", {"requests":[{"tool":"project_map"},dict(read,tool="context_cache")]})
    assert output.index("[1]") < output.index("[2]") < output.index("Edited")
    for path in ["../outside", "link", ".git/config", "/etc/passwd"]:
        assert ws.safely({"tool":"context_cache","path":path},500).startswith("Error")
    assert "Error" in ws.execute("parallel_tools",{"requests":[{"tool":"apply_patch","path":"sample"},{"tool":"project_map"}]})
    def bash(args, k):
        proc = subprocess.run(args["command"],shell=True,cwd=root,capture_output=True,text=True)
        return proc.stdout + f"[exit {proc.returncode}, 0.1s]"
    agent = SimpleNamespace(tool_bash=bash, tools_gate=None, _check_cancel=lambda:None)
    tools["install"](SimpleNamespace(cwd=root,agent=agent))
    def call(name, values):
        fn = {"name":name, "arguments":json.dumps(values)}
        calls = [{"id":"t","function":fn}]
        tools["translate"]({"output":{"tool_calls":calls}})
        assert fn["name"] == "bash"
        sent = tools["prepare"]({**body,"messages":[{"role":"assistant","tool_calls":calls}]})
        restored = sent["messages"][0]["tool_calls"][0]["function"]
        assert restored["name"] == name and json.loads(restored["arguments"]) == values
        assert fn["name"] == "bash"
        return agent.tool_bash(json.loads(fn["arguments"]), 1)
    assert "Edited" in call("context_cache",read)
    assert "exit 0" in call("apply_patch", {"path":"sample","edits":[{"old":"Edited","new":"Changed"}]})
    assert "Changed" in call("context_cache",read)
    assert src.stat().st_mode & 0o777 == 0o755
    assert "exit 1" in call("apply_patch",{"path":"sample","edits":[{"old":"Changed","new":"oops"},{"old":"e","new":"!"}]})
    assert "Changed" in src.read_text()
    assert "exit 0" in call("apply_patch",{"path":"tests/check.py","edits":[{"old":"","new":"from pathlib import Path\nassert 'Changed' in Path('sample').read_text()"}]})
    assert "exit 0" in call("incremental_test",{"runner":["python3"],"targets":["tests/check.py"]})
    assert "exit 1" in call("incremental_test",{"runner":["false"],"targets":["x; touch side-effect"]})
    assert not (root/"side-effect").exists()
    assert "sample" in call("parallel_tools",{"requests":[{"tool":"code_search","terms":["Changed"]}]})
print("Workspace tools passed")
