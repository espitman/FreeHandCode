const assert = require("node:assert/strict");
const { route } = require("../core/auto");
const models = [
  { id: "deepseek-v4.1-flash", efforts: ["low", "high", "max"] },
  { id: "deepseek-v4-pro", efforts: ["high", "max"] },
  { id: "beam", training: true, efforts: ["medium"], vision: true },
  { id: "minimax-m4", efforts: ["low", "medium", "high", "max"], vision: true },
];
async function test() {
  const pick = (data, tier) =>
    route(
      models,
      { model: "auto", effort: "auto", ...data },
      new AbortController().signal,
      async () => tier,
    );
  assert.equal((await pick({}, "hard")).model, "deepseek-v4-pro");
  assert.equal((await pick({ effort: "low" }, "hard")).effort, "low");
  assert.equal(
    (await pick({ model: "minimax-m4" }, "simple")).model,
    "minimax-m4",
  );
  assert.equal((await pick({ images: [{}] }, "simple")).model, "minimax-m4");
  assert.equal(
    (await pick({ effort: "medium" }, "simple")).model,
    "minimax-m4",
  );
  const failure = async () => {
    throw Error("offline");
  };
  const input = { model: "auto", effort: "auto" };
  assert.deepEqual(
    await route(models, input, new AbortController().signal, failure),
    { model: "deepseek-v4.1-flash", effort: "high", fallback: true },
  );
  await assert.rejects(route(models, input, AbortSignal.abort(), failure));
  await assert.rejects(pick({ effort: "unsupported" }, "hard"));
}
test().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
