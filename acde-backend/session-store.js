const fs = require("node:fs");
const path = require("node:path");

let cachedSessionPath = null;
let cachedToken = undefined;

function getSessionPath() {
  if (cachedSessionPath) return cachedSessionPath;
  const dir =
    process.env.ACDE_APP_DATA ||
    (process.env.DB_FILENAME ? path.dirname(process.env.DB_FILENAME) : null) ||
    process.cwd();
  cachedSessionPath = path.join(dir, "session.json");
  return cachedSessionPath;
}

function setActiveToken(token) {
  if (!token || typeof token !== "string") return;
  cachedToken = token;
  const filePath = getSessionPath();
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify({ token }) + "\n", {
      encoding: "utf8",
      mode: 0o600,
    });
    fs.renameSync(tmpPath, filePath);
  } catch {
    // Non-fatal if disk write fails; in-memory token still serves this process
  }
}

function getActiveToken() {
  if (cachedToken !== undefined) return cachedToken;
  const filePath = getSessionPath();
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.token === "string" && parsed.token.length > 10) {
      cachedToken = parsed.token;
      return cachedToken;
    }
  } catch {
    // No active desktop session stored
  }
  cachedToken = null;
  return null;
}

function clearActiveToken() {
  cachedToken = null;
  const filePath = getSessionPath();
  try {
    fs.unlinkSync(filePath);
  } catch {
    // File may not exist
  }
}

module.exports = {
  setActiveToken,
  getActiveToken,
  clearActiveToken,
};
