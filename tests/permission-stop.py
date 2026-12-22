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
    persian = "اپ happ رو باز کن\nاسم همه کانفیگ‌هاش رو بهم بگو"
    notices = {"fa":"برای ادامه این مجوز را فعال کن.", "es":"Activa este permiso para continuar."}
    for permission, lang in [("Accessibility","fa"),("Screen Recording","fa"),("Accessibility","es"),("Auto","fa")]:
        prompt = persian
        if lang == "es":
            prompt = "Abre la calculadora y lee el resultado"
        cfg.write_text(json.dumps({"path":"/Applications/Test.app", "screen":True,"vision":["test"]}))
        if permission == "Auto": cfg.write_text("{}")
        ctl = bridge["new_session"](folder,"deepseek-v4.1-flash","low")
        events = []
        ctl.listeners[:] = [events.append]
        def model():
            body = computer["prepare"](ctl,{"model":"test","messages":[],"tools":[{"type":"function","function":{"name":"bash"}}]})
            assert body["tools"][-1]["function"]["name"] == "computer_use"
            assert len(body["tools"]) == 2
            call = {"id":"call_1","type":"function","function":{"name":"computer_use","arguments":json.dumps({
                "action":"inspect" if permission=="Accessibility" else "screenshot","description":"Inspect test window","permission_hint":notices[lang]})}}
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
        assert permission.split()[0] in final["summary"] and notices[lang] in final["summary"]
        assert events[-1]["type"]=="idle"
