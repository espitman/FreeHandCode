"""Supply Go reasoning settings for models without native FreeHand mapping."""
import runpy
import sys
from freehand.runtime import providers

_, wrapper, effort, *args = sys.argv
original = providers._chat_effort

def go_effort(level, host, slug):
    if host != "opencode.ai":
        return original(level, host, slug)
    if effort in ("on", "off"):
        return {"enable_thinking": effort == "on"}
    return {"reasoning_effort": effort}

providers._chat_effort = go_effort
sys.argv = [wrapper, *args]
runpy.run_path(wrapper, run_name="__main__")
