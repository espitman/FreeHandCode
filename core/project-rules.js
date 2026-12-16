const fs = require("node:fs");
const path = require("node:path");

function ensureProjectRules(folder) {
  const file = path.join(folder, "AGENTS.md");
  try {
    fs.writeFileSync(
      file,
      "# Project instructions\n\n<!-- Add project-specific instructions here. -->\n",
      { flag: "wx" },
    );
  } catch (error) {
    if (!["EEXIST", "EROFS", "EACCES", "EPERM"].includes(error.code))
      throw error;
  }
}
module.exports = { ensureProjectRules };
