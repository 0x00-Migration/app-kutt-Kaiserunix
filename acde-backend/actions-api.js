const { Router } = require("express");
const { addMilliseconds } = require("date-fns");
const URL = require("node:url");
const ms = require("ms");

const auth = require("../server/handlers/auth.handler");
const validators = require("../server/handlers/validators.handler");
const asyncHandler = require("../server/utils/asyncHandler");
const query = require("../server/queries");
const utils = require("../server/utils");
const knex = require("../server/knex");
const env = require("../server/env");

const router = Router();

async function resolveActionUser(req) {
  return req.user || null;
}

async function findLinkByIdOrAddress(idOrAddress, user) {
  const raw = String(idOrAddress || "").trim();
  if (!raw) return { link: null, ambiguous: false };

  const scope = user && !user.admin ? { user_id: user.id } : {};

  // 1. Exact UUID lookup first
  const byUuid = await query.link.find({ uuid: raw, ...scope });
  if (byUuid) return { link: byUuid, ambiguous: false };

  // 2. Full URL with explicit host (e.g. http://custom.example/slug)
  let requestedDomain = null;
  let cleanedSlug = raw.replace(/^\/+/, "");
  if (/^https?:\/\//i.test(raw)) {
    try {
      const parsed = new globalThis.URL(raw);
      requestedDomain = utils.removeWww(parsed.host);
      cleanedSlug = parsed.pathname.replace(/^\/+/, "");
    } catch {
      // Fall back to slug matching
    }
  }

  if (requestedDomain) {
    if (requestedDomain === env.DEFAULT_DOMAIN) {
      const link = await query.link.find({ address: cleanedSlug, domain_id: null, ...scope });
      return { link: link || null, ambiguous: false };
    }
    const domain = await query.domain.find({ address: requestedDomain });
    if (!domain) return { link: null, ambiguous: false };
    const link = await query.link.find({ address: cleanedSlug, domain_id: domain.id, ...scope });
    return { link: link || null, ambiguous: false };
  }

  // 3. Bare slug: check all matches under user scope to avoid cross-domain ambiguity
  const rows = await knex("links")
    .select("links.*", "domains.address as domain")
    .leftJoin("domains", "links.domain_id", "domains.id")
    .where({ "links.address": cleanedSlug, ...(scope.user_id ? { "links.user_id": scope.user_id } : {}) });

  if (rows.length === 0) return { link: null, ambiguous: false };
  if (rows.length === 1) return { link: rows[0], ambiguous: false };

  const defaultDomainRow = rows.find((r) => r.domain_id === null);
  if (defaultDomainRow) return { link: defaultDomainRow, ambiguous: false };
  return { link: null, ambiguous: true };
}

function serializeActionLink(link) {
  const short = utils.getShortURL(link.address, link.domain);
  return {
    id: link.uuid,
    address: link.address,
    shortUrl: short.url,
    shortDisplay: short.link,
    target: link.target,
    visitCount: Number(link.visit_count || 0),
    hasPassword: Boolean(link.password),
    description: link.description || "",
    expireIn: link.expire_in || null,
    createdAt: utils.parseDatetime(link.created_at).toISOString(),
  };
}

function sendActionError(res, status, code, message) {
  return res.status(status).json({ ok: false, error: { code, message } });
}

router.use(asyncHandler(auth.jwtLoose));

router.post(
  "/list_short_links",
  asyncHandler(async (req, res) => {
    const user = await resolveActionUser(req);
    if (!user) {
      return res.json({
        ok: true,
        output: { total: 0, links: [], initialized: false },
      });
    }

    const search =
      typeof req.body?.search === "string" && req.body.search.trim()
        ? req.body.search.trim()
        : undefined;
    const rawLimit = Number(req.body?.limit);
    const limit = Number.isFinite(rawLimit)
      ? Math.max(1, Math.min(50, Math.floor(rawLimit)))
      : 20;
    const rawSkip = Number(req.body?.skip);
    const skip = Number.isFinite(rawSkip) ? Math.max(0, Math.floor(rawSkip)) : 0;

    const match = { user_id: user.id };
    const [rows, total] = await Promise.all([
      query.link.get(match, { limit, skip, search }),
      query.link.total(match, { search }),
    ]);

    return res.json({
      ok: true,
      output: {
        total,
        limit,
        skip,
        links: rows.map(serializeActionLink),
      },
    });
  })
);

router.post(
  "/create_short_link",
  asyncHandler(async (req, res) => {
    const user = await resolveActionUser(req);
    if (!user) {
      return sendActionError(
        res,
        401,
        "NOT_INITIALIZED",
        "No Kutt user account exists yet. Create the admin account first."
      );
    }

    const rawTarget = String(req.body?.target || "").trim();
    if (!rawTarget || rawTarget.length > 2040) {
      return sendActionError(res, 400, "INVALID_TARGET", "Target URL is required (max 2040 chars).");
    }
    const target = utils.addProtocol(rawTarget);
    if (!utils.isValidTargetUrl(target)) {
      return sendActionError(res, 400, "INVALID_TARGET", "Target URL is not valid.");
    }
    const targetHost = utils.removeWww(URL.parse(target).host);
    if (targetHost === env.DEFAULT_DOMAIN) {
      return sendActionError(
        res,
        400,
        "INVALID_TARGET",
        `${env.DEFAULT_DOMAIN} URLs are not allowed as target.`
      );
    }

    let customurl =
      typeof req.body?.customurl === "string" ? req.body.customurl.trim() : "";
    if (customurl) {
      if (customurl.length > 64 || (!utils.customAddressRegex.test(customurl) && !utils.customAlphabetRegex.test(customurl))) {
        return sendActionError(res, 400, "INVALID_SLUG", "Custom URL slug is not valid.");
      }
      if (utils.preservedURLs.some((p) => p.toLowerCase() === customurl.toLowerCase())) {
        return sendActionError(res, 400, "RESERVED_SLUG", "This custom URL slug is reserved.");
      }
      const existing = await query.link.find({ address: customurl, domain_id: null });
      if (existing) {
        return sendActionError(res, 409, "SLUG_IN_USE", "Custom URL is already in use.");
      }
    }

    let password =
      typeof req.body?.password === "string" && req.body.password.length > 0
        ? req.body.password
        : undefined;
    if (password && (password.length < 3 || password.length > 64)) {
      return sendActionError(res, 400, "INVALID_PASSWORD", "Password length must be between 3 and 64.");
    }

    const description =
      typeof req.body?.description === "string" && req.body.description.trim()
        ? req.body.description.trim().slice(0, 2040)
        : undefined;

    let expire_in;
    if (typeof req.body?.expire_in === "string" && req.body.expire_in.trim()) {
      let durationMs;
      try {
        durationMs = ms(req.body.expire_in.trim());
      } catch {
        durationMs = undefined;
      }
      if (!durationMs || durationMs < ms("1m")) {
        return sendActionError(
          res,
          400,
          "INVALID_EXPIRE",
          "Expire format is invalid or less than 1 minute (e.g. '2 hours', '7 days')."
        );
      }
      expire_in = utils.dateToUTC(addMilliseconds(new Date(), durationMs));
    }

    const targetDomain = utils.removeWww(URL.parse(target).hostname);
    await Promise.all([
      validators.bannedDomain(targetDomain),
      validators.bannedHost(targetDomain),
    ]);

    const address = customurl || (await utils.generateId(query, null));
    let link;
    try {
      link = await query.link.create({
        address,
        target,
        password,
        description,
        expire_in,
        domain_id: null,
        user_id: user.id,
      });
    } catch (err) {
      if (/UNIQUE constraint failed/i.test(String(err?.message || ""))) {
        return sendActionError(res, 409, "SLUG_IN_USE", "Custom URL is already in use.");
      }
      throw err;
    }

    return res.status(201).json({
      ok: true,
      output: serializeActionLink(link),
    });
  })
);

router.post(
  "/update_short_link",
  asyncHandler(async (req, res) => {
    const user = await resolveActionUser(req);
    if (!user) {
      return sendActionError(res, 401, "UNAUTHENTICATED", "Sign in to Kutt first.");
    }

    const found = await findLinkByIdOrAddress(req.body?.id, user);
    if (found.ambiguous) {
      return sendActionError(res, 409, "AMBIGUOUS_SLUG", "Multiple domains share this slug; pass the link UUID instead.");
    }
    const link = found.link;
    if (!link) {
      return sendActionError(res, 404, "NOT_FOUND", "Short link was not found.");
    }

    const updates = {};

    if (typeof req.body?.target === "string" && req.body.target.trim()) {
      const target = utils.addProtocol(req.body.target.trim());
      if (!utils.isValidTargetUrl(target)) {
        return sendActionError(res, 400, "INVALID_TARGET", "Target URL is not valid.");
      }
      if (utils.removeWww(URL.parse(target).host) === env.DEFAULT_DOMAIN) {
        return sendActionError(res, 400, "INVALID_TARGET", `${env.DEFAULT_DOMAIN} URLs are not allowed.`);
      }
      const targetDomain = utils.removeWww(URL.parse(target).hostname);
      await Promise.all([
        validators.bannedDomain(targetDomain),
        validators.bannedHost(targetDomain),
      ]);
      updates.target = target;
    }

    if (typeof req.body?.address === "string" && req.body.address.trim()) {
      const address = req.body.address.trim();
      if (address !== link.address) {
        if (address.length > 64 || (!utils.customAddressRegex.test(address) && !utils.customAlphabetRegex.test(address))) {
          return sendActionError(res, 400, "INVALID_SLUG", "Custom URL slug is not valid.");
        }
        if (utils.preservedURLs.some((p) => p.toLowerCase() === address.toLowerCase())) {
          return sendActionError(res, 400, "RESERVED_SLUG", "This custom URL slug is reserved.");
        }
        const existing = await query.link.find({ address, domain_id: link.domain_id || null });
        if (existing) {
          return sendActionError(res, 409, "SLUG_IN_USE", "Custom URL is already in use.");
        }
        updates.address = address;
      }
    }

    if (req.body?.description !== undefined) {
      const desc = String(req.body.description).trim();
      updates.description = desc.length > 0 ? desc.slice(0, 2040) : null;
    }

    if (req.body?.password !== undefined) {
      const pwd = String(req.body.password);
      if (pwd === "") {
        updates.password = null;
      } else if (pwd.length < 3 || pwd.length > 64) {
        return sendActionError(res, 400, "INVALID_PASSWORD", "Password length must be between 3 and 64.");
      } else {
        updates.password = pwd;
      }
    }

    if (Object.keys(updates).length === 0) {
      return sendActionError(res, 400, "NO_CHANGES", "Provide at least one field to update.");
    }

    const [updated] = await query.link.update({ id: link.id }, updates);
    return res.json({
      ok: true,
      output: serializeActionLink(updated),
    });
  })
);

router.post(
  "/delete_short_link",
  asyncHandler(async (req, res) => {
    const user = await resolveActionUser(req);
    if (!user) {
      return sendActionError(res, 401, "UNAUTHENTICATED", "Sign in to Kutt first.");
    }

    const found = await findLinkByIdOrAddress(req.body?.id, user);
    if (found.ambiguous) {
      return sendActionError(res, 409, "AMBIGUOUS_SLUG", "Multiple domains share this slug; pass the link UUID instead.");
    }
    const link = found.link;
    if (!link) {
      return sendActionError(res, 404, "NOT_FOUND", "Short link was not found.");
    }

    const { isRemoved, error } = await query.link.remove({ id: link.id });
    if (!isRemoved) {
      return sendActionError(res, 500, "DELETE_FAILED", error || "Could not delete the link.");
    }

    return res.json({
      ok: true,
      output: {
        deleted: true,
        id: link.uuid,
        address: link.address,
      },
    });
  })
);

router.post(
  "/get_link_stats",
  asyncHandler(async (req, res) => {
    const user = await resolveActionUser(req);
    if (!user) {
      return sendActionError(res, 401, "UNAUTHENTICATED", "Sign in to Kutt first.");
    }

    const found = await findLinkByIdOrAddress(req.body?.id, user);
    if (found.ambiguous) {
      return sendActionError(res, 409, "AMBIGUOUS_SLUG", "Multiple domains share this slug; pass the link UUID instead.");
    }
    const link = found.link;
    if (!link) {
      return sendActionError(res, 404, "NOT_FOUND", "Short link was not found.");
    }

    const stats = await query.visit.find({ link_id: link.id }, link.visit_count);
    const short = utils.getShortURL(link.address, link.domain);

    return res.json({
      ok: true,
      output: {
        id: link.uuid,
        address: link.address,
        shortUrl: short.url,
        target: link.target,
        visitCount: Number(link.visit_count || 0),
        lastDay: stats.lastDay,
        lastWeek: stats.lastWeek,
        lastMonth: stats.lastMonth,
        lastYear: stats.lastYear,
        updatedAt: stats.updatedAt,
      },
    });
  })
);

router.use((err, _req, res, _next) => {
  const status = err?.statusCode || 500;
  const message = err?.message || "Action execution failed.";
  return res.status(status).json({
    ok: false,
    error: {
      code: status >= 500 ? "INTERNAL_ERROR" : "ACTION_ERROR",
      message,
    },
  });
});

module.exports = router;
