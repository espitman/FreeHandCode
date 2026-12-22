const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const skills = require("../core/skills");

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "fhc-skills-"));
try {
  const home = path.join(temp, "home");
  const project = path.join(temp, "project");
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, "utf8");
  };
  write(
    path.join(home, ".codex/skills/alpha/SKILL.md"),
    "---\nname: alpha\ndescription: User alpha\n---\nUser alpha body",
  );
  write(
    path.join(home, ".claude/skills/beta/SKILL.md"),
    "---\nname: beta\ndescription: >-\n  Beta folded\n  description\n---\nBeta body",
  );
  write(
    path.join(home, ".codex/skills/.system/gamma/SKILL.md"),
    '---\nname: gamma\ndescription: "Gamma quoted"\n---\nGamma body',
  );
  write(path.join(home, ".codex/skills/delta/SKILL.md"), "No frontmatter\nDelta body");
  write(
    path.join(project, ".claude/skills/alpha/SKILL.md"),
    "---\nname: alpha\ndescription: Project alpha\n---\nProject alpha body",
  );

  const found = skills.list(project, home);
  assert.deepStrictEqual(found.map((item) => item.name), ["alpha", "beta", "delta", "gamma"]);
  const alpha = found.find((item) => item.name === "alpha");
  assert.strictEqual(alpha.scope, "project");
  assert.strictEqual(alpha.description, "Project alpha");
  assert.strictEqual(found.find((item) => item.name === "beta").description, "Beta folded description");
  assert.strictEqual(found.find((item) => item.name === "gamma").description, "Gamma quoted");
  assert.strictEqual(skills.list("", home).find((item) => item.name === "alpha").description, "User alpha");
  assert.deepStrictEqual(skills.list(path.join(temp, "missing"), path.join(temp, "nohome")), []);
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
console.log("Skills JS passed");
