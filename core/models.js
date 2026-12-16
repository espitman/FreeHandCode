const base = "https://opencode.ai/inference/go/openai/v1";
const fallback = { id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash" };
const levels = ["none", "low", "medium", "high", "xhigh", "max"];
function effortsFor(reasoning) {
  if (!reasoning?.supported) return [];
  if (reasoning.toggle && !reasoning.effort?.length) return ["off", "on"];
  return levels.filter((level) => reasoning.effort?.includes(level));
}
let models = [fallback];
async function list(read, write) {
  const cached = read("go-models", []);
  if (Array.isArray(cached) && cached.length) models = cached;
  try {
    const response = await fetch(base + "/models", {
      signal: AbortSignal.timeout(6000),
      redirect: "error",
    });
    if (!response.ok) throw Error("Catalog unavailable");
    const { data } = await response.json();
    const choices = data
      .filter(
        (m) =>
          m.type === "chat" &&
          m.api?.["chat-completions"]?.base_url === base &&
          m.capabilities?.tools?.supported &&
          m.go &&
          /^[a-z0-9._-]+$/i.test(m.id),
      )
      .map((m) => ({
        id: m.id,
        name: m.name || m.id,
        monthlyUsage: m.go.monthly_usage,
        training: !!m.go.training,
        vision:
          m.modalities?.input?.some((x) => x.startsWith("image/")) || false,
        efforts: effortsFor(m.capabilities.reasoning),
      }));
    if (!choices.length) throw Error("Empty catalog");
    models = choices;
    write("go-models", models);
    return { models, cached: false };
  } catch {
    return { models, cached: true };
  }
}
module.exports = {
  available: () => models,
  list,
  valid: (id, effort) =>
    models.some((m) => m.id === id && (!effort || m.efforts?.includes(effort))),
};
