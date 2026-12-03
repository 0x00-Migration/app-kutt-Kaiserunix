# Kutt for Dopame OS

Local-first port of [Kutt](https://github.com/thedevs-network/kutt) (`v3.2.6`, MIT) — the modern open-source URL shortener — packaged for **Dopame OS** (`acdev 1.2.3`, Bun + `bun:sqlite`, zero native `.node` addons, zero external Redis/DB/CDN dependencies).

## Architecture & Dopame OS Adaptations

- **Embedded `bun:sqlite` Knex Client (`acde-backend/knex-bun-sqlite.js`)**: Replaces native C++ `better-sqlite3` (and unused `pg`/`mysql2`/`ioredis`/`bull`/`geoip-lite`) with a pure-JS Knex dialect backed directly by Bun's built-in `bun:sqlite` (`WAL`, `busy_timeout=5000`, `PRAGMA foreign_keys=ON`, `RETURNING *`, and `_stream()` support for stats aggregation). All data persists under `ACDE_APP_DATA/kutt.sqlite` across cold restarts.
- **Bundled Static Migrations & Sync Partials (`acde-backend/migrations.js`, `acde-backend/server.ts`)**: All 10 upstream Kutt migrations plus the Link Studio schema migration are bundled statically and executed automatically on cold start; Handlebars templates/partials and static assets are resolved relative to the packaged app root (`backend.files: ["server/views", "static", "custom"]`) and registered synchronously before listening.
- **Dopame OS HTTP & Single-Window UX Fixes**:
  - Race-safe persistent `JWT_SECRET` in `ACDE_APP_DATA/config.json`, `DEFAULT_DOMAIN=acde.local`, `http://acde.local/<slug>` URL generation, and non-`Secure` `HttpOnly` `SameSite=Lax` cookies so sessions work reliably on `http://acde.local` even under `NODE_ENV=production`.
  - Fixed upstream `user.queries.js:add()` missing `id` on first-admin insert so creating the admin account immediately signs the user in and redirects straight to the authenticated homepage.
  - Replaced legacy `passport-localapikey-update` (`pkginfo`) with a clean inline pure-JS API-key Passport strategy for clean single-file Bun bundling.
  - Deterministic visit tracking: `redirect` and `redirectProtected` await in-process visit persistence before redirecting, and crawler filtering preserves clicks from Dopame OS `acde/` and desktop WebViews.
  - Added `static/scripts/acde-shims.js` (`XPathEvaluator` / `XPathResult` shim for HTMX `hx-on:*` scanning in `libacde`) and a same-origin soft navigation bridge (`kuttAcdeNavigate` in `static/scripts/main.js` + cookie-only `/acde-api/session` probe) so pure `HttpOnly` JWT cookies stay active across `/`, `/studio`, `/stats`, `/settings`, `/admin`, and cold restarts while clearing cleanly on `/logout` and rejecting unauthenticated API requests with `401`.
  - Added shared SSRF destination guard (`acde-backend/safe-fetch.js`) used by both redirect preview and Link Studio health probes: validates DNS-resolved IPv4/IPv6 addresses on every hop and blocks loopback, RFC1918, CGNAT, link-local/metadata, ULA, and credentialed URLs.
  - CORS-safe redirect handling for Dopame OS (`server/views/redirect.hbs` & `partials/protected/unlocked.hbs`): non-HTML HTTP clients still receive standard `302 Location: <target>`, regular browsers redirect immediately, and `libacde` displays a live server-fetched destination preview (HTTP status, final URL, page title, excerpt) with **Open in Browser**, **View Stats**, and **← Back to homepage** instead of failing on `libacde` cross-origin 302 CORS checks.
  - Same-window short link navigation (`href="/<slug>"`) plus an in-app **Open Short Link** launcher bar (since Dopame OS windows have no browser address bar).
  - Offline-resilient link validation: skips blocking DNS lookups when no banned hosts exist and allows `http(s)://` targets (including local test hosts) while blocking `javascript:`/`data:`/`vbscript:` and `acde.local` redirect loops.

---

## Core Features Verification

All 5 official core flows work out of the box on a fresh Dopame OS instance (`http://acde.local`):

1. **First-run admin creation & login**: Opening Kutt for the first time redirects to `/create-admin`. Enter an email + password (8+ chars) and click **Create admin account** to create the admin and immediately sign into the homepage (logout & `/login` re-authentication also verified).
2. **Shorten long URL & open in-app redirect**: Paste any long URL into the shortener input and submit (**Shorten URL**). Click the generated short link (or its **Open** button / table link) inside Kutt — it navigates to `/<slug>`, records a visit, and returns a `302` redirect to the original destination URL.
3. **Custom slug & password protection**: Check **Show advanced options**, enter a custom slug (e.g. `vip-secret`) and a password (3–64 chars), and create the link. Open `/vip-secret` (by clicking it or using the **Open Short Link** bar): Kutt shows the password gate, rejects wrong passwords with `"Password is not correct."`, and redirects to the destination upon entering the right password.
4. **View, edit, and delete short links**: All created links appear in the homepage table with live search & pagination. Click **Edit** (`pencil`) to update target, slug, description, expiration, or password inline, and click **Delete** (`trash`) to remove a link via an accessible in-page confirmation modal.
5. **Visit count statistics**: Click the **Stats** (`chart`) button on any opened short link to view `/stats?id=<uuid>`: displays exact **Total views**, period totals (Day / Week / Month / Year), interactive Chart.js charts, and an accessible text breakdown of Referrers, Browsers, and Operating Systems.

---

## Dopame OS Bonus Capabilities

### 1. Semantic-Tree Accessibility (`+10` — 总管能操作)
- Explicit `aria-label` and `title` attributes on all icon-only controls (`Shorten URL`, `Copy short URL`, `Open short link`, `View stats for <slug>`, `QR code for <slug>`, `Edit <slug>`, `Delete <slug>`).
- In-app **Open Short Link** launcher and `← Back to homepage` navigation on the password gate so every workflow completes without a browser URL bar.
- Accessible `<div role="dialog" aria-modal="true">` modals with Escape-to-close (zero `window.alert`/`confirm`/`prompt`).
- Structured **Visit Summary Breakdown** rendered as semantic HTML text alongside Chart.js canvases so stats numbers are directly readable in the accessibility tree.

### 2. Supervisor Callable Actions (`+15` — 总管能调用)
Declared in `acde.config.jsonc` (`actions[]` with `inputSchema`, `outputSchema`, `annotations`) and registered via `import("acde:actions")` in `static/scripts/acde-actions.js`:

| Action | Risk | Summary |
| :--- | :--- | :--- |
| `create_short_link` | `risky` | Create a short link with optional custom slug, password, description, and expiration |
| `list_short_links` | `readOnly` | List and search saved short links with visit counts and metadata |
| `update_short_link` | `risky` | Update target URL, slug, description, or password by UUID or slug |
| `delete_short_link` | `risky` (`destructive: true`) | Permanently delete a short link and its visit records by UUID or slug |
| `get_link_stats` | `readOnly` | Fetch total views and Day/Week/Month/Year analytics breakdown for a link |

Verify live with `acdev 1.2.3`:
```bash
acdev action kutt list_short_links '{}'
acdev action kutt create_short_link '{"target":"https://example.com","customurl":"demo","description":"Demo"}'
```

### 3. Four Non-Duplicate New Features (`+20` — Kutt Link Studio `/studio`)
Click **Studio** in the top navigation bar (none of these exist in upstream Kutt v3.2.6):

1. **Batch Domain & URL Prefix Migration (Dry-Run, Apply & One-Click Undo)**: Match saved links by URL prefix or hostname, inspect a before/after diff table before mutating, apply updates atomically inside a SQLite transaction, and revert any batch via persisted snapshots (`link_rewrite_batches`).
2. **Duplicate Target Detector & Consolidator**: Canonicalizes destination URLs (scheme/host/trailing-slash normalization plus optional UTM/tracking parameter stripping) to find duplicate short links pointing to the same destination, lets you pick a primary slug, removes redundant duplicates, and merges their click counts.
3. **Link Destination Health & Redirect Audit**: Runs server-side HTTP probes (`HEAD` with `GET` fallback and up to 5 redirect hops) to record HTTP status, redirect hop count, final URL, latency, and health badge (`healthy`, `redirected`, `broken`, `unreachable`) into `link_health_checks` SQLite storage with status filters.
4. **Multi-Link Performance Comparison & Report Export**: Compares selected links side-by-side (total views, period views, click share %, top referrer, top browser, top OS) with live Markdown preview, clipboard copy, and one-click `.md` / `.csv` report downloads.

---

## Development, Build & Verification

```bash
# Install dependencies (zero native .node addons)
bun install --frozen-lockfile

# Check Dopame OS Linux target & build .acde bundle (acdev 1.2.3)
acdev check --platform linux
acdev build

# Run end-to-end automated tests (Core 1-5 + Semantic Controls + 5 Actions + 4 Studio Features)
acdev test
```

## AI Tools Disclosure

This migration was developed and verified with AI-assisted coding and auditing tools (Antigravity / Codex). All upstream Kutt functionality remains under the original MIT license (see [LICENSE](./LICENSE)).
