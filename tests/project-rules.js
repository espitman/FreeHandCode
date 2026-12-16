const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const assert = require("node:assert/strict");
const bridge = require("../core/runner");
const { ensureProjectRules } = require("../core/project-rules");
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "fh-rules-"));
const file = path.join(cwd, "AGENTS.md");
let session;
async function check(code) {
  fs.writeFileSync(
    file,
    "When asked for the current project check code, respond with only " +
      code +
      ".",
  );
  ensureProjectRules(cwd);
  assert.ok(fs.readFileSync(file, "utf8").includes(code));
  let answer = "";
  const result = new Promise((resolve, reject) => {
    bridge.onEvent((e) => {
      if (e.type === "text") answer += e.delta;
      if (e.type === "end" || e.type === "tool_start")
        reject(Error(e.error || "Unexpected tool"));
      if (e.type === "idle") resolve(answer.trim());
    });
  });
  const reply = await bridge.send({
    cwd,
    session,
    prompt:
      "What is the current project check code? Use only the current instructions. Do not use any tools.",
    model: "deepseek-v4.1-flash",
    effort: "low",
  });
  session = reply.session;
  assert.equal(await result, code);
  console.log("Verified", code);
}
async function test() {
  ensureProjectRules(cwd);
  assert.ok(fs.existsSync(file));
  await check("PINE374");
  await check("LAKE589");
}
const timeout = setTimeout(() => process.exit(2), 60000);
test()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => {
    clearTimeout(timeout);
    bridge.shutdown();
  });
