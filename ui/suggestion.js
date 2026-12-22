// A suggestion belongs to one completed turn. Only Tab turns it into a draft.
function createSuggestion(input, badge, request, cancel, eligible, direction) {
  const placeholder = input.placeholder;
  let active;
  function hide() {
    input.placeholder = placeholder;
    input.dir = direction(input.value);
    badge.hidden = true;
    input.classList.remove("has-suggestion");
  }
  function show(text) {
    input.placeholder = text;
    input.dir = direction(text);
    input.classList.add("has-suggestion");
    badge.hidden = false;
  }
  function sync() {
    if (active?.text && !input.value) show(active.text);
    else hide();
  }
  function clear() {
    const old = active;
    active = null;
    if (old?.pending) cancel();
    hide();
  }
  function stage(chat, reply, saved) {
    clear();
    if (!eligible(chat, reply) || !reply.text?.trim()) return;
    const user = chat.messages.findLast(m => m.role === "user");
    if (!user?.text?.trim()) return;
    active = {chat, reply, saved, user};
  }
  async function idle(chat) {
    const item = active;
    if (!item || item.chat !== chat || item.started) return;
    item.started = true;
    const valid = () => item === active && eligible(chat, item.reply);
    try {
      await item.saved;
      if (!valid()) return;
      item.pending = true;
      const text = await request({
        session: chat.session, model: item.reply.model || chat.model,
        request: item.user.text, reply: item.reply.text,
      });
      if (!valid() || !text) return;
      item.text = text;
      sync();
    } catch {
      // Suggestions are optional. A failed request must not affect the completed turn.
    } finally {
      item.pending = false;
      if (active === item && !item.text) clear();
    }
  }
  input.addEventListener("input", sync);
  input.addEventListener("compositionstart", hide);
  input.addEventListener("keydown", e => {
    if (!active || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.key === "Escape") {
      clear();
      return;
    }
    if (e.key !== "Tab" || !active.text || input.value) return;
    if (!eligible(active.chat, active.reply)) return clear();
    e.preventDefault();
    const text = active.text;
    clear();
    input.value = text;
    input.setSelectionRange(text.length, text.length);
    input.dispatchEvent(new Event("input", {bubbles:true}));
  });
  return {stage, idle, clear};
}
if (typeof module !== "undefined") module.exports = createSuggestion;
