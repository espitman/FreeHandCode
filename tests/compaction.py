"""Exercise the installed compactor without sending a large history to the service."""
import os
import runpy
import tempfile
from pathlib import Path
from unittest.mock import patch

with tempfile.TemporaryDirectory() as folder:
    os.environ["HOME"] = folder
    bridge = runpy.run_path(str(Path(__file__).resolve().parents[1] / "core/bridge.py"))
    ctl = bridge["new_session"](folder, "deepseek-v4.1-flash", "low")
    agent = ctl.agent
    events = []
    ctl.listeners[:] = [lambda e: events.append(e["type"])]
    agent.load_config()
    assert agent.cfg["compaction"] == bridge["COMPACTION"]
    assert not agent.compact_context()
    agent.items = [agent.provider.user([{"type":"input_text","text":str(i)+" abc"*3000}]) for i in range(40)]
    agent.save_transcript()
    original = list(agent.items)
    with patch.object(agent, "call_model", side_effect=ValueError("test failure")):
        assert not agent.compact_context()
    assert agent.items == original and events[-1] == "compaction_failed"
    with patch.object(agent, "call_model", return_value={"status":"completed"}), \
         patch.object(agent, "account"), patch.object(agent.provider, "digest", return_value=([], [], "Summary")):
        assert agent.compact_context()
    assert agent.items[-1] == original[-1] and len(agent.items)<len(original)
    print(len(original),len(agent.items),events)
