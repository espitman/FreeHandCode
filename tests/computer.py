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
    disabled = adapter["prepare"](ctl,body)["tools"][-1]["function"]
    assert disabled["name"] == "computer_use"
    assert "action" not in disabled["parameters"]["properties"]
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
        assert len(adapter["prepare"](ctl,body)["tools"]) == 2
        assert ctl.agent.tool_bash({"command":"npm test"},1) == "shell"
        assert json.loads(ctl.agent.tool_bash(args,1)) == {"items":[]}
        assert "error" in json.loads(ctl.agent.tool_bash({"command":"computer_use []"},1))
        assert ctl.agent.tool_bash({"command":"npm test"},1) == "shell"
        cfg.write_text("{}")
        assert "Auto" in ctl.agent.tool_bash(args,1)
        assert run.call_count == 2
    assert "Blocked" in ctl.agent.tool_bash({"command":"pwd"},1)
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
    cfg.write_text(json.dumps({"path":"/Applications/Test.app"}))
    adapter["prepare"](ctl, body)
    def action(name, **fields):
        return json.loads(ctl.agent.tool_bash({"command":"computer_use " + json.dumps(
            dict(action=name, **fields))}, 1))
    with patch("subprocess.run") as run:
        run.return_value.stdout = '{"error":"Full field text does not match"}'
        assert "error" in action("type", index=2, text="hello")
        for name in ["press", "key"]:
            assert "error" in action(name, key="return", index=3)
        assert run.call_count == 1
        run.return_value.stdout = '{"verified":true,"pid":99,"index":2}'
        expected = "SoundTap\n" + "سلام" * 250
        assert action("paste", index=2, text=expected)["verified"]
        run.return_value.stdout = '{"error":"Submission blocked"}'
        assert "error" in action("press", index=3, pending={"text":"wrong"})
        assert json.loads(run.call_args.kwargs["input"])["pending"] == dict(
            text=expected, index=2, pid=99)
        run.return_value.stdout = '{"performed":"press"}'
        action("press",index=3)
        assert not ctl.pending_inputs
        selection = dict(pid=99,window=42)
        run.return_value.stdout = json.dumps(dict(focused="First", selection=selection))
        action("focus_window", index=0, label="First")
        run.return_value.stdout = '{}'
        action("inspect", selection={"window":123})
        assert json.loads(run.call_args.kwargs["input"])["selection"] == selection
        run.return_value.stdout = '{"activated":"Test"}'
        action("activate")
        action("windows")
        assert "selection" not in json.loads(run.call_args.kwargs["input"])
        snap = dict(pid=99,window=42,title="First")
        run.return_value.stdout = json.dumps(dict(snapshot=snap,items=[dict(index=5,label="Draft",role="AXTextArea")]))
        action("inspect")
        run.return_value.stdout = '{"error":"No focus"}'
        action("type",index=5,text="Hello",snapshot={"window":78})
        sent = json.loads(run.call_args.kwargs["input"])
        assert sent["snapshot"] == snap and sent["label"] == "Draft" and sent["expectedRole"] == "AXTextArea"
        run.return_value.stdout = '{"sent":"tab"}'
        assert action("key",key="tab")["sent"] == "tab"
        assert "error" in action("key",key="return")
        run.return_value.stdout = json.dumps(dict(snapshot=dict(snap,window=43),items=[]))
        action("inspect")
        run.return_value.stdout = '{"performed":"press"}'
        assert action("press",label="OK")["performed"] == "press"
        run.side_effect = TimeoutError()
        assert "error" in action("inspect")
    history = dict(body,messages=[dict(raw["output"],role="assistant")])
    assert adapter["prepare"](ctl,history)["messages"][-1]["tool_calls"][0]["function"]["name"] == "computer_use"
    assert history["messages"][0]["tool_calls"][0]["function"]["name"] == "bash"
    assert "error" in json.loads(ctl.agent.tool_bash({"command":"computer_use []"},1))

    shell = {"type":"function","function":{"name":"bash","parameters":{"properties":{"command":{"type":"string"}}}}}
    for prompt in ("روی دکمه کلیک نکن", "Open Finder and select the file", "Abre la calculadora", "try again"):
        request = dict(body, tools=[shell], messages=[{"role":"user","content":prompt}])
        prepared = adapter["prepare"](ctl,request)
        assert [t["function"]["name"] for t in prepared["tools"]] == ["bash","computer_use"]
        assert prepared["messages"][-1]["content"] == prompt
        assert "source_url" in prepared["tools"][0]["function"]["parameters"]["properties"]
        assert "source_url" not in shell["function"]["parameters"]["properties"]
    cfg.write_text(json.dumps({"path":"/Applications/Test.app"}))
    adapter["prepare"](ctl,body)
    with patch("subprocess.run") as run:
        run.return_value.stdout = '{"items":[],"cursorAt":[50,100]}'
        assert "cursorAt" not in action("inspect",cursor=False)
        assert json.loads(run.call_args.kwargs["input"])["cursor"]
        action("inspect",cursorFrom=[10,20])
        assert json.loads(run.call_args.kwargs["input"])["cursorFrom"] == [50,100]
        cfg.write_text(json.dumps({"path":"/Applications/Test.app","cursor":False}))
        action("inspect",cursor=True)
        assert not json.loads(run.call_args.kwargs["input"])["cursor"]
