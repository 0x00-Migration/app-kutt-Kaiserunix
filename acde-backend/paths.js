const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

function isAppRoot(dir) {
  if (!dir) return false;
  return (
    fs.existsSync(path.join(dir, "server", "views", "layout.hbs")) &&
    fs.existsSync(path.join(dir, "static", "css", "styles.css"))
  );
}

function resolveAppRoot(callerDir) {
  const candidates = [
    process.env.KUTT_APP_ROOT,
    callerDir ? path.resolve(callerDir, "..") : null,
    callerDir ? path.resolve(callerDir, "../..") : null,
    path.resolve(__dirname, ".."),
    path.resolve(__dirname, "../.."),
    process.cwd(),
  ].filter(Boolean);

  for (const dir of candidates) {
    if (isAppRoot(dir)) {
      return dir;
    }
  }
  return path.resolve(__dirname, "..");
}

function resolveAppDataDir(appRoot) {
  const baseDir =
    process.env.ACDE_APP_DATA ||
    process.env.KUTT_DATA_DIR ||
    path.join(appRoot, "db");
  fs.mkdirSync(baseDir, { recursive: true });
  return baseDir;
}

function ensureJwtSecret(appDataDir) {
  if (process.env.JWT_SECRET && process.env.JWT_SECRET.trim().length >= 16) {
    return process.env.JWT_SECRET.trim();
  }
  const configPath = path.join(appDataDir, "config.json");
  const candidate = { jwtSecret: crypto.randomBytes(48).toString("hex") };
  try {
    fs.writeFileSync(configPath, JSON.stringify(candidate, null, 2) + "\n", {
      encoding: "utf8",
      mode: 0o600,
      flag: "wx",
    });
    return candidate.jwtSecret;
  } catch (err) {
    if (err && err.code !== "EEXIST") {
      throw err;
    }
  }

  try {
    const raw = fs.readFileSync(configPath, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.jwtSecret === "string" && parsed.jwtSecret.length >= 16) {
      return parsed.jwtSecret;
    }
  } catch {
    // Fall through and repair atomically
  }

  const tmpPath = `${configPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(candidate, null, 2) + "\n", {
    encoding: "utf8",
    mode: 0o600,
  });
  fs.renameSync(tmpPath, configPath);
  return candidate.jwtSecret;
}

module.exports = {
  resolveAppRoot,
  resolveAppDataDir,
  ensureJwtSecret,
};
