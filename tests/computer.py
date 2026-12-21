import json
import os
import runpy
import tempfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

adapter = runpy.run_path(str(Path(__file__).resolve().parents[1] / "core/computer.py"))
with tempfile.TemporaryDirectory() as folder:
    cfg = Path(folder) / "computer.json"
    os.environ["FREEHAND_COMPUTER_SETTINGS"] = str(cfg)
    ctl = SimpleNamespace(agent=SimpleNamespace(cancel=lambda:None, tool_bash=lambda args,k:"shell", _check_cancel=lambda:None))
    adapter["install"](ctl)
    body = {"model":"test", "tools":[{"type":"function"}], "messages":[]}
    assert adapter["prepare"](ctl,body) == body
    cfg.write_text(json.dumps({"path":"/Applications/Test.app","screen":False}))
    tool = adapter["prepare"](ctl,body)["tools"][-1]["function"]
    assert tool["name"] == "computer_use"
    assert "screenshot" not in tool["parameters"]["properties"]["action"]["enum"]
    raw = {"output":{"tool_calls":[{"function":{"name":"computer_use","arguments":'{"action":"inspect"}'}}]}}
    adapter["translate"](raw)
    args = json.loads(raw["output"]["tool_calls"][0]["function"]["arguments"])
    with patch("subprocess.run",return_value=SimpleNamespace(stdout='{"items":[]}')) as run:
        assert json.loads(ctl.agent.tool_bash(args,1)) == {"items":[]}
        assert json.loads(run.call_args.kwargs["input"])["path"] == "/Applications/Test.app"
        cfg.write_text("{}")
        assert "Auto" in ctl.agent.tool_bash(args,1)
        assert run.call_count == 2
    assert "Blocked" in ctl.agent.tool_bash({"command":"pwd"},1)
    ctl.ui_only = False
    ctl.permission_stop = None
    assert ctl.agent.tool_bash({"command":"pwd"},1) == "shell"
    cfg.write_text(json.dumps({"path":"/Applications/Test.app","screen":True,"vision":["test"]}))
    ctl.capture = ("/Applications/Test.app","dummy")
    assert len(adapter["prepare"](ctl,body)["messages"]) == 2
    assert len(adapter["prepare"](ctl,body)["messages"]) == 1
    cfg.write_text(json.dumps({"auto":True}))
    spec = adapter["prepare"](ctl,body)["tools"][-1]["function"]
    assert "app" in spec["parameters"]["required"]
    import plistlib
    resolve = adapter["resolve_app"]
    roots = [Path(folder)]
    for sub in ["One", "Two"]:
        bundle = Path(folder)/sub/"Demo.app"/"Contents"
        bundle.mkdir(parents=True)
        (bundle/"Info.plist").write_bytes(plistlib.dumps({"CFBundlePackageType":"APPL","CFBundleIdentifier":"test."+sub}))
    assert "Ambiguous" in resolve("Demo",roots)[1]
    assert resolve("test.One",roots)[0].endswith("One/Demo.app")
    assert not resolve("/tmp/Demo.app",roots)[0]
    assert not resolve("Unknown",roots)[0]
