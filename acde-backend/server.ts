import fs from "node:fs";
import path from "node:path";

const {
  resolveAppRoot,
  resolveAppDataDir,
  ensureJwtSecret,
} = require("./paths");

// 1. Configure Dopame OS runtime environment BEFORE loading Kutt modules
const APP_ROOT = resolveAppRoot(import.meta.dir);
const APP_DATA_DIR = resolveAppDataDir(APP_ROOT);
const PORT = Number(process.env.ACDE_PORT || process.env.PORT || 3000);
const HOST = process.env.ACDE_HOST || "127.0.0.1";

process.env.PORT = String(PORT);
process.env.SITE_NAME = process.env.SITE_NAME || "Kutt";
process.env.DEFAULT_DOMAIN = process.env.DEFAULT_DOMAIN || "acde.local";
process.env.SITE_PROTOCOL = process.env.SITE_PROTOCOL || "http";
process.env.COOKIE_SECURE = process.env.COOKIE_SECURE || "false";
process.env.DB_CLIENT = "better-sqlite3";
process.env.DB_FILENAME =
  process.env.DB_FILENAME || path.join(APP_DATA_DIR, "kutt.sqlite");
process.env.REDIS_ENABLED = "false";
process.env.MAIL_ENABLED = "false";
process.env.OIDC_ENABLED = "false";
process.env.DISALLOW_ANONYMOUS_LINKS =
  process.env.DISALLOW_ANONYMOUS_LINKS || "true";
process.env.DISALLOW_REGISTRATION =
  process.env.DISALLOW_REGISTRATION || "true";
process.env.ENABLE_RATE_LIMIT = process.env.ENABLE_RATE_LIMIT || "false";
process.env.TRUST_PROXY = "true";
process.env.JWT_SECRET = ensureJwtSecret(APP_DATA_DIR);

// 2. Now load Kutt modules with the configured environment
const cookieParser = require("cookie-parser");
const passport = require("passport");
const express = require("express");
const helmet = require("helmet");
const hbs = require("hbs");

const knex = require("../server/knex");
const { runMigrations } = require("./migrations");
const cron = require("../server/cron");
const helpers = require("../server/handlers/helpers.handler");
const renders = require("../server/handlers/renders.handler");
const asyncHandler = require("../server/utils/asyncHandler");
const locals = require("../server/handlers/locals.handler");
const links = require("../server/handlers/links.handler");
const routes = require("../server/routes");
const utils = require("../server/utils");
const actionsApiRouter = require("./actions-api");
const { studioPageRouter, studioApiRouter } = require("./studio");

require("../server/passport");

function createApp() {
  const app = express();

  app.set("trust proxy", true);
  app.use(helmet({ contentSecurityPolicy: false }));
  app.use(cookieParser());
  app.use(express.json({ limit: "2mb" }));
  app.use(express.urlencoded({ extended: true, limit: "2mb" }));

  // Serve static assets from resolved APP_ROOT (works in source tree AND bundled .acde/)
  const customImagesDir = path.join(APP_ROOT, "custom", "images");
  const customCssDir = path.join(APP_ROOT, "custom", "css");
  const staticDir = path.join(APP_ROOT, "static");
  if (fs.existsSync(customImagesDir)) {
    app.use("/images", express.static(customImagesDir));
  }
  if (fs.existsSync(customCssDir)) {
    app.use("/css", express.static(customCssDir, { extensions: ["css"] }));
  }
  app.use(express.static(staticDir));

  app.use(passport.initialize());
  app.use(locals.isHTML);
  app.use(locals.config);

  app.engine("hbs", hbs.__express);
  app.set("view engine", "hbs");
  app.set("views", [
    path.join(APP_ROOT, "custom", "views"),
    path.join(APP_ROOT, "server", "views"),
  ]);
  utils.loadCustomCSSFileNames(APP_ROOT);
  utils.registerHandlebarsHelpers(APP_ROOT);

  // Built-in local health & cookie-only session probe (for libacde cold-restart cookie rehydration)
  app.get("/acde-api/health", (_req, res) => {
    res.json({ ok: true, app: "kutt", domain: process.env.DEFAULT_DOMAIN });
  });
  app.get(
    "/acde-api/session",
    asyncHandler(require("../server/handlers/auth.handler").jwtLoose),
    (req: any, res) => {
      res.set("Cache-Control", "no-store");
      res.json({ authenticated: Boolean(req.user) });
    }
  );

  // Dopame OS acde:actions + Link Studio APIs
  app.use("/acde-api/actions", actionsApiRouter);
  app.use("/acde-api/studio", studioApiRouter);

  // Custom domain homepage redirect
  app.use(asyncHandler(links.redirectCustomDomainHomepage));

  // Kutt Link Studio page (/studio)
  app.use("/studio", studioPageRouter);

  // Upstream Kutt HTML pages
  app.use("/", routes.render);

  // Upstream Kutt REST APIs
  app.use("/api/v2", routes.api);
  app.use("/api", routes.api);

  // Short link redirect (must come after reserved/app routes)
  app.get(
    "/:id",
    asyncHandler(require("../server/handlers/auth.handler").jwtLoosePage),
    asyncHandler(locals.user),
    asyncHandler(links.redirect)
  );

  // 404 fallback
  app.get("*", renders.notFound);

  // Centralized error handler
  app.use(helpers.error);

  return app;
}

async function boot() {
  await runMigrations(knex);
  const app = createApp();
  cron.startCron();

  const server = app.listen(PORT, HOST, () => {
    console.log(`[kutt] Ready on http://${HOST}:${PORT} (data: ${APP_DATA_DIR})`);
  });

  let shuttingDown = false;
  async function shutdown(signal: string) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[kutt] Received ${signal}, shutting down cleanly...`);
    cron.stopCron();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      setTimeout(resolve, 1500);
    });
    try {
      await knex.destroy();
    } catch (err) {
      console.error("[kutt] Error closing SQLite pool:", err);
    }
    process.exit(0);
  }

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

boot().catch((err) => {
  console.error("[kutt] Fatal startup error:", err);
  process.exit(1);
});
