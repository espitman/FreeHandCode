import os, json, runpy, tempfile
from pathlib import Path
from unittest.mock import patch
from types import SimpleNamespace

with tempfile.TemporaryDirectory() as folder:
    os.environ["HOME"] = folder
    cfg = Path(folder)/"computer.json"
    os.environ["FREEHAND_COMPUTER_SETTINGS"] = str(cfg)
    bridge = runpy.run_path(str(Path(__file__).resolve().parents[1]/"core/bridge.py"))
    computer = bridge["computer"]
    prompt = "اپ happ رو باز کن\nاسم همه کانفیگ‌هاش رو بهم بگو"
    assert computer["ui_request"](prompt)
    assert computer["ui_request"]("Open Calculator and multiply two numbers")
    assert not computer["ui_request"]("Fix the settings panel in this project")
    assert not computer["ui_request"]("فایل پروژه رو باز کن")
    for text, lang in [("Open Calculator and inspect the window","en"), (prompt,"fa"),
                       ("افتح تطبيق الآلة الحاسبة واقرأ النتيجة","ar"),
                       ("Ouvre la calculatrice et regarde le résultat","fr")]:
        assert computer["local_notice"](text) == computer["NOTICES"][lang], lang
    for permission, lang in [("Accessibility","fa"),("Screen Recording","fa"),("Accessibility","es")]:
        if lang == "es":
            prompt = "Abre la calculadora y lee el resultado"
        cfg.write_text(json.dumps({"path":"/Applications/Test.app", "screen":True,"vision":["test"]}))
        ctl = bridge["new_session"](folder,"deepseek-v4.1-flash","low")
        events = []
        ctl.listeners[:] = [events.append]
        def model():
            body = computer["prepare"](ctl,{"model":"test","messages":[],"tools":[{"type":"function","function":{"name":"bash"}}]})
            assert body["tools"][-1]["function"]["name"] == "computer_use"
            if lang == "fa": assert len(body["tools"]) == 1
            call = {"id":"call_1","type":"function","function":{"name":"computer_use","arguments":json.dumps({
                "action":"inspect" if permission=="Accessibility" else "screenshot","description":"Inspect test window","permission_hint":computer["NOTICES"][lang]})}}
            result = {"status":"completed","usage":{},"output":{"role":"assistant","content":"","tool_calls":[call]}}
            computer["translate"](result)
            return result
        class Helper:
            @staticmethod
            def run(*args,**kwargs):
                return SimpleNamespace(stdout=json.dumps({"error":"Enable "+permission+" for FreeHand Code"}))
        with patch.dict(computer["install"].__globals__, {"subprocess":Helper}), \
             patch.object(ctl.agent,"call_model",side_effect=model) as calls:
            ctl.work(prompt,[])
        final = [e for e in events if e["type"]=="turn_end"][-1]
        print(calls.call_count,final["status"],final["summary"][:150])
        assert calls.call_count==1 and final["status"]=="error"
        assert permission.split()[0] in final["summary"] and computer["NOTICES"][lang] in final["summary"]
        assert events[-1]["type"]=="idle"
