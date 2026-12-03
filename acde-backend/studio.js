const { Router } = require("express");
const { randomUUID } = require("node:crypto");
const URL = require("node:url");

const auth = require("../server/handlers/auth.handler");
const locals = require("../server/handlers/locals.handler");
const validators = require("../server/handlers/validators.handler");
const asyncHandler = require("../server/utils/asyncHandler");
const query = require("../server/queries");
const utils = require("../server/utils");
const knex = require("../server/knex");
const env = require("../server/env");

const TRACKING_PARAMS = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "fbclid",
  "gclid",
  "mc_cid",
  "mc_eid",
]);

function canonicalizeUrl(rawUrl, stripTracking = true) {
  try {
    const parsed = new globalThis.URL(rawUrl);
    parsed.protocol = parsed.protocol.toLowerCase();
    parsed.hostname = parsed.hostname.toLowerCase().replace(/^www\./, "");
    if (
      (parsed.protocol === "http:" && parsed.port === "80") ||
      (parsed.protocol === "https:" && parsed.port === "443")
    ) {
      parsed.port = "";
    }
    if (stripTracking) {
      for (const key of Array.from(parsed.searchParams.keys())) {
        if (TRACKING_PARAMS.has(key.toLowerCase())) {
          parsed.searchParams.delete(key);
        }
      }
    }
    const sortedParams = Array.from(parsed.searchParams.entries()).sort(([a], [b]) =>
      a.localeCompare(b)
    );
    parsed.search = "";
    for (const [k, v] of sortedParams) {
      parsed.searchParams.append(k, v);
    }
    let normalized = parsed.toString();
    if (parsed.pathname !== "/" && normalized.endsWith("/")) {
      normalized = normalized.slice(0, -1);
    } else if (parsed.pathname === "/" && !parsed.search && !parsed.hash) {
      normalized = normalized.replace(/\/$/, "");
    }
    return normalized;
  } catch {
    return String(rawUrl || "").trim().toLowerCase();
  }
}

function computeRewrittenTarget(oldTarget, findPrefix, replacePrefix, matchMode) {
  const mode = matchMode === "host" ? "host" : "prefix";
  if (mode === "host") {
    try {
      const parsed = new globalThis.URL(oldTarget);
      const sourceHost = findPrefix
        .trim()
        .replace(/^https?:\/\//i, "")
        .replace(/\/.*$/, "")
        .toLowerCase();
      if (!sourceHost || parsed.host.toLowerCase() !== sourceHost) {
        return null;
      }
      const cleanReplacement = replacePrefix.trim();
      if (/^https?:\/\//i.test(cleanReplacement)) {
        const rep = new globalThis.URL(cleanReplacement);
        parsed.protocol = rep.protocol;
        parsed.host = rep.host;
      } else {
        parsed.host = cleanReplacement.replace(/\/.*$/, "");
      }
      return parsed.toString();
    } catch {
      return null;
    }
  }

  if (!oldTarget.startsWith(findPrefix)) {
    return null;
  }
  return replacePrefix + oldTarget.slice(findPrefix.length);
}

const BLOCKED_PROBE_HOSTS = new Set([
  "169.254.169.254",
  "metadata.google.internal",
  "metadata.goog",
]);

function validateProbeUrl(rawUrl) {
  let parsed;
  try {
    parsed = new globalThis.URL(rawUrl);
  } catch {
    return { ok: false, error: "Malformed URL" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: `Unsupported protocol: ${parsed.protocol}` };
  }
  const hostLower = parsed.hostname.toLowerCase();
  if (BLOCKED_PROBE_HOSTS.has(hostLower) || hostLower.startsWith("169.254.")) {
    return { ok: false, error: `Blocked metadata host: ${hostLower}` };
  }
  return { ok: true, parsed };
}

async function probeTargetUrl(targetUrl, timeoutMs = 4000) {
  const start = Date.now();
  let currentUrl = targetUrl;
  let redirectHops = 0;
  const maxHops = 5;

  const initialCheck = validateProbeUrl(currentUrl);
  if (!initialCheck.ok) {
    return {
      status: "broken",
      http_status: null,
      latency_ms: Date.now() - start,
      redirect_hops: 0,
      final_url: targetUrl,
      error_message: initialCheck.error,
    };
  }

  const boundedTimeout = Math.max(500, Math.min(8000, Number(timeoutMs) || 4000));

  for (let hop = 0; hop <= maxHops; hop++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), boundedTimeout);
    try {
      let response = await fetch(currentUrl, {
        method: "HEAD",
        redirect: "manual",
        signal: controller.signal,
        headers: { "User-Agent": "Kutt-HealthAudit/1.0" },
      });

      if (response.status === 405 || response.status === 501) {
        response = await fetch(currentUrl, {
          method: "GET",
          redirect: "manual",
          signal: controller.signal,
          headers: { "User-Agent": "Kutt-HealthAudit/1.0" },
        });
      }

      if (response.body) {
        response.body.cancel().catch(() => {});
      }

      const code = response.status;
      if (code >= 300 && code < 400) {
        const loc = response.headers.get("location");
        if (loc && hop < maxHops) {
          const nextUrl = new globalThis.URL(loc, currentUrl).toString();
          const hopCheck = validateProbeUrl(nextUrl);
          if (!hopCheck.ok) {
            return {
              status: "broken",
              http_status: code,
              latency_ms: Date.now() - start,
              redirect_hops: redirectHops,
              final_url: nextUrl,
              error_message: hopCheck.error,
            };
          }
          currentUrl = nextUrl;
          redirectHops += 1;
          continue;
        }
        return {
          status: "redirected",
          http_status: code,
          latency_ms: Date.now() - start,
          redirect_hops: redirectHops,
          final_url: currentUrl,
          error_message: hop >= maxHops ? "Too many redirects (>5)" : null,
        };
      }

      if (code >= 200 && code < 300) {
        return {
          status: redirectHops > 0 ? "redirected" : "healthy",
          http_status: code,
          latency_ms: Date.now() - start,
          redirect_hops: redirectHops,
          final_url: currentUrl,
          error_message: null,
        };
      }

      return {
        status: "broken",
        http_status: code,
        latency_ms: Date.now() - start,
        redirect_hops: redirectHops,
        final_url: currentUrl,
        error_message: `HTTP ${code}`,
      };
    } catch (err) {
      const isAbort = err && (err.name === "AbortError" || /abort/i.test(String(err.message)));
      return {
        status: "unreachable",
        http_status: null,
        latency_ms: Date.now() - start,
        redirect_hops: redirectHops,
        final_url: currentUrl,
        error_message: isAbort
          ? `Timeout after ${boundedTimeout}ms`
          : String(err?.message || "Network unreachable").slice(0, 240),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    status: "broken",
    http_status: null,
    latency_ms: Date.now() - start,
    redirect_hops: redirectHops,
    final_url: currentUrl,
    error_message: "Redirect limit exceeded",
  };
}

function escapeCsvCell(value) {
  let str = String(value ?? "");
  // Neutralize spreadsheet formula injection
  if (/^[=+\-@\t\r]/.test(str)) {
    str = "'" + str;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function formatTopEntry(arr) {
  if (!Array.isArray(arr) || arr.length === 0) return "None";
  const top = arr.find((item) => item && item.value > 0);
  if (!top) return "None";
  return `${String(top.name).replace(/\[dot\]/g, ".")} (${top.value})`;
}

async function buildComparisonReport(userId, idsParam, periodKey) {
  const validPeriods = ["lastDay", "lastWeek", "lastMonth", "lastYear"];
  const period = validPeriods.includes(periodKey) ? periodKey : "lastMonth";

  let linksQuery = knex("links")
    .select(
      "links.id",
      "links.uuid",
      "links.address",
      "links.target",
      "links.visit_count",
      "links.password",
      "links.description",
      "links.created_at",
      "domains.address as domain"
    )
    .leftJoin("domains", "links.domain_id", "domains.id")
    .where("links.user_id", userId)
    .orderBy("links.visit_count", "desc")
    .orderBy("links.id", "desc");

  const requestedIds =
    typeof idsParam === "string" && idsParam.trim()
      ? idsParam
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, 20)
      : [];

  if (requestedIds.length > 0) {
    linksQuery = linksQuery.whereIn("links.uuid", requestedIds);
  } else {
    linksQuery = linksQuery.limit(10);
  }

  const links = await linksQuery;
  const totalAllVisits = links.reduce((sum, l) => sum + Number(l.visit_count || 0), 0);

  const items = [];
  for (const link of links) {
    const stats = await query.visit.find({ link_id: link.id }, link.visit_count);
    const periodBlock = stats[period] || stats.lastMonth;
    const short = utils.getShortURL(link.address, link.domain);
    const visits = Number(link.visit_count || 0);
    items.push({
      id: link.uuid,
      address: link.address,
      shortUrl: short.url,
      shortDisplay: short.link,
      target: link.target,
      description: link.description || "",
      hasPassword: Boolean(link.password),
      totalVisits: visits,
      periodVisits: Number(periodBlock?.total || 0),
      sharePercent:
        totalAllVisits > 0 ? Number(((visits / totalAllVisits) * 100).toFixed(1)) : 0,
      topReferrer: formatTopEntry(periodBlock?.stats?.referrer),
      topBrowser: formatTopEntry(periodBlock?.stats?.browser),
      topOs: formatTopEntry(periodBlock?.stats?.os),
      createdAt: utils.parseDatetime(link.created_at).toISOString(),
    });
  }

  const generatedAt = new Date().toISOString();
  const mdLines = [
    `# Kutt Link Performance Comparison Report`,
    ``,
    `- Period: \`${period}\``,
    `- Generated: ${generatedAt}`,
    `- Compared links: ${items.length}`,
    `- Combined total views: ${totalAllVisits}`,
    ``,
    `| Short Link | Target | Total Views | Period Views | Share | Top Referrer | Top Browser | Top OS | Protected |`,
    `| :--- | :--- | ---: | ---: | ---: | :--- | :--- | :--- | :--- |`,
    ...items.map(
      (item) =>
        `| ${item.shortDisplay} | ${item.target} | ${item.totalVisits} | ${item.periodVisits} | ${item.sharePercent}% | ${item.topReferrer} | ${item.topBrowser} | ${item.topOs} | ${item.hasPassword ? "Yes" : "No"} |`
    ),
  ];

  const csvHeader = [
    "short_link",
    "short_url",
    "target",
    "total_views",
    "period_views",
    "share_percent",
    "top_referrer",
    "top_browser",
    "top_os",
    "password_protected",
    "description",
  ].join(",");

  const csvRows = items.map((item) =>
    [
      item.shortDisplay,
      item.shortUrl,
      item.target,
      item.totalVisits,
      item.periodVisits,
      item.sharePercent,
      item.topReferrer,
      item.topBrowser,
      item.topOs,
      item.hasPassword ? "yes" : "no",
      item.description,
    ]
      .map(escapeCsvCell)
      .join(",")
  );

  return {
    period,
    generatedAt,
    totalCombinedVisits: totalAllVisits,
    items,
    markdown: mdLines.join("\n"),
    csv: [csvHeader, ...csvRows].join("\n"),
  };
}

// Page route: GET /studio
const studioPageRouter = Router();
studioPageRouter.get(
  "/",
  asyncHandler(auth.jwtPage),
  asyncHandler(locals.user),
  asyncHandler(async (_req, res) => {
    res.render("studio", {
      title: "Link Studio",
    });
  })
);

// API routes: /acde-api/studio/*
const studioApiRouter = Router();
studioApiRouter.use(asyncHandler(auth.jwt));

async function isTargetAllowed(nextTarget) {
  if (
    !utils.isValidTargetUrl(nextTarget) ||
    utils.removeWww(URL.parse(nextTarget).host) === env.DEFAULT_DOMAIN
  ) {
    return false;
  }
  const targetDomain = utils.removeWww(URL.parse(nextTarget).hostname);
  try {
    await Promise.all([
      validators.bannedDomain(targetDomain),
      validators.bannedHost(targetDomain),
    ]);
    return true;
  } catch {
    return false;
  }
}

// Feature 1: Batch Domain / URL Prefix Migration (Dry-Run, Apply, Undo)
studioApiRouter.post(
  "/rewrite/preview",
  asyncHandler(async (req, res) => {
    const findPrefix = String(req.body?.findPrefix || "").trim();
    const replacePrefix = String(req.body?.replacePrefix || "").trim();
    const matchMode = req.body?.matchMode === "host" ? "host" : "prefix";

    if (!findPrefix || !replacePrefix) {
      return res
        .status(400)
        .json({ error: "Both findPrefix and replacePrefix are required." });
    }
    if (findPrefix === replacePrefix) {
      return res
        .status(400)
        .json({ error: "Replacement must be different from the search pattern." });
    }

    const links = await knex("links")
      .select("id", "uuid", "address", "target", "description", "visit_count")
      .where({ user_id: req.user.id })
      .orderBy("id", "desc");

    const items = [];
    const invalid = [];
    for (const link of links) {
      const nextTarget = computeRewrittenTarget(
        link.target,
        findPrefix,
        replacePrefix,
        matchMode
      );
      if (!nextTarget || nextTarget === link.target) continue;
      const valid = await isTargetAllowed(nextTarget);
      if (!valid) {
        invalid.push({ id: link.uuid, address: link.address, oldTarget: link.target, newTarget: nextTarget });
      } else {
        items.push({
          id: link.uuid,
          address: link.address,
          oldTarget: link.target,
          newTarget: nextTarget,
          visitCount: Number(link.visit_count || 0),
        });
      }
    }

    return res.json({
      matchMode,
      findPrefix,
      replacePrefix,
      matchedCount: items.length,
      invalidCount: invalid.length,
      items,
      invalid,
    });
  })
);

studioApiRouter.post(
  "/rewrite/apply",
  asyncHandler(async (req, res) => {
    const findPrefix = String(req.body?.findPrefix || "").trim();
    const replacePrefix = String(req.body?.replacePrefix || "").trim();
    const matchMode = req.body?.matchMode === "host" ? "host" : "prefix";

    if (!findPrefix || !replacePrefix || findPrefix === replacePrefix) {
      return res.status(400).json({ error: "Valid findPrefix and replacePrefix are required." });
    }

    // Validate candidate targets BEFORE opening the single-connection SQLite transaction
    const existingLinks = await knex("links")
      .select("id", "uuid", "address", "target")
      .where({ user_id: req.user.id })
      .orderBy("id", "desc");

    const allowedTargets = new Map();
    for (const link of existingLinks) {
      const nextTarget = computeRewrittenTarget(
        link.target,
        findPrefix,
        replacePrefix,
        matchMode
      );
      if (!nextTarget || nextTarget === link.target) continue;
      if (!allowedTargets.has(nextTarget)) {
        allowedTargets.set(nextTarget, await isTargetAllowed(nextTarget));
      }
    }

    const result = await knex.transaction(async (trx) => {
      const links = await trx("links")
        .select("id", "uuid", "address", "target")
        .where({ user_id: req.user.id })
        .orderBy("id", "desc");

      const changes = [];
      for (const link of links) {
        const nextTarget = computeRewrittenTarget(
          link.target,
          findPrefix,
          replacePrefix,
          matchMode
        );
        if (!nextTarget || nextTarget === link.target) continue;
        if (!allowedTargets.get(nextTarget)) {
          continue;
        }
        changes.push({
          linkId: link.id,
          uuid: link.uuid,
          address: link.address,
          oldTarget: link.target,
          newTarget: nextTarget,
        });
      }

      if (changes.length === 0) {
        return { batchId: null, updatedCount: 0, changes: [] };
      }

      const nowStr = utils.dateToUTC(new Date());
      for (const change of changes) {
        await trx("links")
          .where({ id: change.linkId, user_id: req.user.id })
          .update({ target: change.newTarget, updated_at: nowStr });
      }

      const batchUuid = randomUUID();
      await trx("link_rewrite_batches").insert({
        batch_uuid: batchUuid,
        user_id: req.user.id,
        match_mode: matchMode,
        find_prefix: findPrefix,
        replace_prefix: replacePrefix,
        affected_count: changes.length,
        snapshot_json: JSON.stringify(changes),
      });

      return { batchId: batchUuid, updatedCount: changes.length, changes };
    });

    return res.json(result);
  })
);

studioApiRouter.post(
  "/rewrite/:batchId/undo",
  asyncHandler(async (req, res) => {
    const batchId = String(req.params.batchId || "").trim();
    const batch = await knex("link_rewrite_batches")
      .where({ batch_uuid: batchId, user_id: req.user.id })
      .first();

    if (!batch) {
      return res.status(404).json({ error: "Migration batch not found." });
    }
    if (batch.undone_at) {
      return res.status(409).json({ error: "This migration batch has already been undone." });
    }

    const changes = JSON.parse(batch.snapshot_json || "[]");
    const { restoredCount, skippedModifiedCount } = await knex.transaction(async (trx) => {
      const nowStr = utils.dateToUTC(new Date());
      let restored = 0;
      let skipped = 0;
      for (const change of changes) {
        // Fingerprint guard: only revert links whose target still equals the batch's newTarget
        const count = await trx("links")
          .where({
            id: change.linkId,
            user_id: req.user.id,
            target: change.newTarget,
          })
          .update({ target: change.oldTarget, updated_at: nowStr });
        if (Number(count || 0) > 0) {
          restored += Number(count || 0);
        } else {
          skipped += 1;
        }
      }
      await trx("link_rewrite_batches")
        .where({ id: batch.id })
        .update({ undone_at: nowStr });
      return { restoredCount: restored, skippedModifiedCount: skipped };
    });

    return res.json({
      batchId,
      restoredCount,
      skippedModifiedCount,
      undone: true,
    });
  })
);

studioApiRouter.get(
  "/rewrite/batches",
  asyncHandler(async (req, res) => {
    const rows = await knex("link_rewrite_batches")
      .where({ user_id: req.user.id })
      .orderBy("id", "desc")
      .limit(15);

    return res.json({
      batches: rows.map((row) => ({
        batchId: row.batch_uuid,
        matchMode: row.match_mode,
        findPrefix: row.find_prefix,
        replacePrefix: row.replace_prefix,
        affectedCount: Number(row.affected_count || 0),
        undone: Boolean(row.undone_at),
        undoneAt: row.undone_at,
        createdAt: row.created_at,
      })),
    });
  })
);

// Feature 2: Duplicate Target Detector & Consolidator
studioApiRouter.get(
  "/duplicates",
  asyncHandler(async (req, res) => {
    const stripUtm = req.query.stripUtm !== "false";
    const links = await knex("links")
      .select(
        "links.id",
        "links.uuid",
        "links.address",
        "links.target",
        "links.visit_count",
        "links.password",
        "links.description",
        "links.created_at",
        "domains.address as domain"
      )
      .leftJoin("domains", "links.domain_id", "domains.id")
      .where("links.user_id", req.user.id)
      .orderBy("links.visit_count", "desc")
      .orderBy("links.id", "asc");

    const buckets = new Map();
    for (const link of links) {
      const key = canonicalizeUrl(link.target, stripUtm);
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(link);
    }

    const groups = [];
    for (const [canonicalTarget, items] of buckets.entries()) {
      if (items.length < 2) continue;
      const totalVisits = items.reduce((sum, l) => sum + Number(l.visit_count || 0), 0);
      groups.push({
        canonicalTarget,
        count: items.length,
        totalVisits,
        recommendedKeepId: items[0].uuid,
        links: items.map((l) => ({
          id: l.uuid,
          address: l.address,
          shortUrl: utils.getShortURL(l.address, l.domain).url,
          shortDisplay: utils.getShortURL(l.address, l.domain).link,
          target: l.target,
          visitCount: Number(l.visit_count || 0),
          hasPassword: Boolean(l.password),
          description: l.description || "",
          createdAt: utils.parseDatetime(l.created_at).toISOString(),
        })),
      });
    }

    groups.sort((a, b) => b.count - a.count || b.totalVisits - a.totalVisits);

    return res.json({
      stripUtm,
      duplicateGroupCount: groups.length,
      redundantLinkCount: groups.reduce((sum, g) => sum + (g.count - 1), 0),
      groups,
    });
  })
);

studioApiRouter.post(
  "/duplicates/consolidate",
  asyncHandler(async (req, res) => {
    const keepId = String(req.body?.keepId || "").trim();
    const stripUtm = req.body?.stripUtm !== false;
    const removeIds = Array.isArray(req.body?.removeIds)
      ? req.body.removeIds.map((id) => String(id).trim()).filter((id) => id && id !== keepId)
      : [];

    if (!keepId || removeIds.length === 0) {
      return res
        .status(400)
        .json({ error: "Select a primary link to keep and at least one duplicate to remove." });
    }

    const result = await knex.transaction(async (trx) => {
      const kept = await trx("links")
        .where({ uuid: keepId, user_id: req.user.id })
        .first();
      if (!kept) {
        return { error: "Primary link to keep was not found.", status: 404 };
      }
      const keptCanonical = canonicalizeUrl(kept.target, stripUtm);
      const toRemove = await trx("links")
        .where({ user_id: req.user.id })
        .whereIn("uuid", removeIds);

      const validDuplicates = [];
      for (const dup of toRemove) {
        if (dup.id === kept.id) continue;
        // Guard against stale scans: verify current canonical target still matches
        if (canonicalizeUrl(dup.target, stripUtm) !== keptCanonical) {
          return {
            error: `Link /${dup.address} target changed since scan; re-scan before consolidating.`,
            status: 409,
          };
        }
        validDuplicates.push(dup);
      }

      const removedAddresses = [];
      let mergedVisits = 0;
      for (const dup of validDuplicates) {
        mergedVisits += Number(dup.visit_count || 0);
        removedAddresses.push(dup.address);
        // Preserve full hourly visit history by reassigning visits BEFORE cascading delete
        await trx("visits")
          .where({ link_id: dup.id })
          .update({ link_id: kept.id });
        await trx("links").where({ id: dup.id }).delete();
      }

      if (mergedVisits > 0) {
        await trx("links")
          .where({ id: kept.id })
          .increment("visit_count", mergedVisits)
          .update({ updated_at: utils.dateToUTC(new Date()) });
      }

      const refreshedKept = await trx("links").where({ id: kept.id }).first();
      return {
        status: 200,
        data: {
          kept: {
            id: refreshedKept.uuid,
            address: refreshedKept.address,
            visitCount: Number(refreshedKept.visit_count || 0),
          },
          removedCount: removedAddresses.length,
          removedAddresses,
          mergedVisits,
        },
      };
    });

    if (result.error) {
      return res.status(result.status).json({ error: result.error });
    }

    return res.json(result.data);
  })
);

// Feature 3: Link Destination Health & Redirect Audit
studioApiRouter.get(
  "/health",
  asyncHandler(async (req, res) => {
    const rows = await knex("links")
      .select(
        "links.id",
        "links.uuid",
        "links.address",
        "links.target",
        "links.visit_count",
        "domains.address as domain",
        "h.status as health_status",
        "h.http_status",
        "h.latency_ms",
        "h.redirect_hops",
        "h.final_url",
        "h.error_message",
        "h.checked_at"
      )
      .leftJoin("domains", "links.domain_id", "domains.id")
      .leftJoin("link_health_checks as h", "links.id", "h.link_id")
      .where("links.user_id", req.user.id)
      .orderBy("links.id", "desc")
      .limit(50);

    const summary = { healthy: 0, redirected: 0, broken: 0, unreachable: 0, unchecked: 0 };
    const items = rows.map((row) => {
      const status = row.health_status || "unchecked";
      if (status in summary) summary[status] += 1;
      const short = utils.getShortURL(row.address, row.domain);
      return {
        id: row.uuid,
        address: row.address,
        shortUrl: short.url,
        shortDisplay: short.link,
        target: row.target,
        visitCount: Number(row.visit_count || 0),
        status,
        httpStatus: row.http_status ?? null,
        latencyMs: row.latency_ms ?? null,
        redirectHops: Number(row.redirect_hops || 0),
        finalUrl: row.final_url || null,
        errorMessage: row.error_message || null,
        checkedAt: row.checked_at || null,
      };
    });

    return res.json({ summary, items });
  })
);

studioApiRouter.post(
  "/health/check",
  asyncHandler(async (req, res) => {
    const requestedIds = Array.isArray(req.body?.linkIds)
      ? req.body.linkIds.map((id) => String(id).trim()).filter(Boolean)
      : [];
    const timeoutMs = req.body?.timeoutMs;
    const offset = Math.max(0, Number(req.body?.offset) || 0);
    const limit = Math.max(1, Math.min(200, Number(req.body?.limit) || 100));

    let linksQuery = knex("links")
      .select("id", "uuid", "address", "target")
      .where({ user_id: req.user.id })
      .orderBy("id", "desc");

    if (requestedIds.length > 0) {
      linksQuery = linksQuery.whereIn("uuid", requestedIds.slice(0, 100));
    } else {
      linksQuery = linksQuery.offset(offset).limit(limit);
    }

    const links = await linksQuery;
    const results = [];

    for (const link of links) {
      const probe = await probeTargetUrl(link.target, timeoutMs);
      const checkedAt = utils.dateToUTC(new Date());
      const existing = await knex("link_health_checks").where({ link_id: link.id }).first();
      const record = {
        user_id: req.user.id,
        status: probe.status,
        http_status: probe.http_status,
        latency_ms: probe.latency_ms,
        redirect_hops: probe.redirect_hops,
        final_url: probe.final_url,
        error_message: probe.error_message,
        checked_at: checkedAt,
      };
      if (existing) {
        await knex("link_health_checks").where({ id: existing.id }).update(record);
      } else {
        await knex("link_health_checks").insert({ link_id: link.id, ...record });
      }
      results.push({
        id: link.uuid,
        address: link.address,
        target: link.target,
        ...probe,
        checkedAt,
      });
    }

    const summary = { healthy: 0, redirected: 0, broken: 0, unreachable: 0 };
    for (const item of results) {
      if (item.status in summary) summary[item.status] += 1;
    }

    return res.json({
      checkedCount: results.length,
      summary,
      results,
    });
  })
);

// Feature 4: Multi-Link Performance Comparison & Report Export
studioApiRouter.get(
  "/compare",
  asyncHandler(async (req, res) => {
    const report = await buildComparisonReport(
      req.user.id,
      req.query.ids,
      req.query.period
    );
    return res.json(report);
  })
);

studioApiRouter.get(
  "/compare/export",
  asyncHandler(async (req, res) => {
    const format = req.query.format === "csv" ? "csv" : "md";
    const report = await buildComparisonReport(
      req.user.id,
      req.query.ids,
      req.query.period
    );
    if (format === "csv") {
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", 'attachment; filename="kutt-comparison-report.csv"');
      return res.send(report.csv);
    }
    res.setHeader("Content-Type", "text/markdown; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="kutt-comparison-report.md"');
    return res.send(report.markdown);
  })
);

module.exports = {
  studioPageRouter,
  studioApiRouter,
};
