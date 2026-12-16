const { execFile } = require("child_process");
const { promisify } = require("util");
const os = require("os");
const path = require("path");

const run = promisify(execFile);
const endpoint = "https://opencode.ai/inference/go/v1/usage";
const opencode = path.join(os.homedir(), ".opencode", "bin", "opencode");

async function credentials() {
  const { stdout } = await run(opencode, ["auth", "export", "opencode"], {
    timeout: 6000,
    maxBuffer: 1024 * 1024,
  });
  const accounts = JSON.parse(stdout);
  const account = accounts.find(
    (item) => item?.active && item?.integrationID === "opencode",
  );
  const token = account?.value?.access || account?.value?.key;
  if (!token) throw Error("Sign in with opencode auth login first.");
  const metadata = account?.value?.metadata || {};
  return {
    token,
    email: typeof metadata.email === "string" ? metadata.email : "",
    orgName: typeof metadata.orgName === "string" ? metadata.orgName : "",
  };
}
function accountInfo(account) {
  if (!account?.email) return null;
  return { email: account.email, orgName: account.orgName || "" };
}

function meter(value, label) {
  if (!value || typeof value !== "object") return null;
  const percent = Number(value.percent);
  if (!Number.isFinite(percent)) return null;
  return {
    label,
    status: value.status === "rate-limited" ? "rate-limited" : "ok",
    percent: Math.max(0, Math.min(100, percent)),
    resetsAt: typeof value.resetsAt === "string" ? value.resetsAt : null,
  };
}

async function get() {
  let account = null;
  try {
    const creds = await credentials();
    account = accountInfo(creds);
    const response = await fetch(endpoint, {
      headers: {
        Authorization: "Bearer " + creds.token,
        "User-Agent": "FreeHand/0.1.5",
      },
      signal: AbortSignal.timeout(8000),
      redirect: "error",
    });
    if (!response.ok) throw Error("Usage request failed (" + response.status + ")");
    const body = await response.json();
    const usage = body?.usage;
    const rolling = meter(usage?.rolling, "5-hour");
    const weekly = meter(usage?.weekly, "Weekly");
    const monthly = meter(usage?.monthly, "Monthly");
    if (!rolling || !weekly || !monthly) throw Error("Usage response was incomplete");
    return { usage: { rolling, weekly, monthly }, account, at: Date.now() };
  } catch (error) {
    return {
      error: error?.name === "TimeoutError" ? "Usage request timed out" : String(error?.message || error),
      account,
      at: Date.now(),
    };
  }
}

module.exports = { get, credentials };
