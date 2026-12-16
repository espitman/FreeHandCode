const { credentials } = require("./usage");
async function classify(prompt, hasImages, signal) {
  const { token } = await credentials();
  const res = await fetch(
    "https://opencode.ai/inference/go/systemone/v1/systemone",
    {
      method: "POST",
      redirect: "error",
      signal,
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
        "User-Agent": "FreeHand/0.1.5",
      },
      body: JSON.stringify({
        model: "jev-1.14",
        state: JSON.stringify({ request: prompt.slice(0, 6000), hasImages }),
        questions: {
          simple: {
            type: "noul",
            instructions:
              "Is this a simple localized edit, short answer, or routine command?",
          },
          hard: {
            type: "noul",
            instructions:
              "Does this require substantial architecture, complex reasoning, deep debugging, or a broad refactor?",
          },
        },
      }),
    },
  );
  if (!res.ok) throw Error("Decision unavailable");
  const { answers } = await res.json();
  const hard = answers?.hard?.noul,
    simple = answers?.simple?.noul;
  if (![hard, simple].every((x) => Number.isFinite(x) && x >= 0 && x <= 1))
    throw Error("Invalid decision");
  return hard >= 0.65 ? "hard" : simple >= 0.6 ? "simple" : "normal";
}
const order = {
  simple: ["deepseek-v4.1-flash", "glm-5.3-flash", "minimax-m3.1-flash"],
  normal: ["glm-5.4", "glm-5.3", "deepseek-v4.1-flash"],
  hard: ["deepseek-v4-pro", "kimi-k3.1-pro", "minimax-m4"],
};
async function route(
  models,
  { model, effort, prompt = "", images },
  signal,
  decide = classify,
) {
  const auto = model === "auto";
  const hasImages = !!images?.length;
  const candidates = models.filter((m) =>
    auto
      ? !m.training &&
        (!hasImages || m.vision) &&
        (!effort || effort === "auto" || m.efforts?.includes(effort))
      : m.id === model,
  );
  if (!candidates.length)
    throw Error(
      "No compatible model. Try Auto effort or choose a model manually.",
    );
  let tier = "normal",
    fallback = false;
  try {
    tier = await decide(
      prompt,
      hasImages,
      AbortSignal.any([signal, AbortSignal.timeout(4500)]),
    );
  } catch {
    fallback = true;
  }
  signal.throwIfAborted();
  const preferred = fallback ? order.simple : order[tier];
  const selected =
    preferred.map((id) => candidates.find((m) => m.id === id)).find(Boolean) ||
    candidates[0];
  const levels = selected.efforts || [];
  const wanted =
    tier === "simple"
      ? ["low", "medium", "high", "off"]
      : tier === "hard"
        ? ["max", "xhigh", "high", "on"]
        : ["high", "medium", "on", "low"];
  const resolved =
    effort === "auto" || !effort
      ? wanted.find((v) => levels.includes(v)) || levels[0] || ""
      : effort;
  return { model: selected.id, effort: resolved, fallback };
}
module.exports = { route };
