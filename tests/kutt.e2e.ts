import { test, expect, type AppWindow } from "acdev/test";

function startLocalTargetServer() {
  const host = "127.0.0.2";
  const server = Bun.serve({
    hostname: host,
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/redirect-hop") {
        return Response.redirect(`http://${host}:${server.port}/redirect-final`, 302);
      }
      if (url.pathname === "/broken-404") {
        return new Response("Missing page", { status: 404 });
      }
      return new Response(
        `<!doctype html><html><head><title>Target ${url.pathname}</title></head><body><main><h1>Target Landing OK: ${url.pathname}</h1><a href="http://acde.local/">Back to Kutt</a></main></body></html>`,
        { headers: { "Content-Type": "text/html; charset=utf-8" } }
      );
    },
  });
  return { server, baseUrl: `http://${host}:${server.port}` };
}

async function createFirstAdmin(
  app: AppWindow,
  email = "admin@kutt.local",
  password = "Password123!"
) {
  await expect(app.getByRole("button", { name: /Create admin account/i })).toBeVisible({
    timeout: 30000,
  });
  await app.getByLabel(/Email address/i).fill(email);
  await app.getByLabel(/^Password/i).fill(password);
  await app.getByRole("button", { name: /Create admin account/i }).click();

  // Creating admin immediately sets JWT cookie and redirects to authenticated homepage
  await expect(app.getByRole("link", { name: /Studio/i })).toBeVisible({ timeout: 20000 });
  await expect(app.getByLabel("target")).toBeVisible({ timeout: 15000 });
}

test(
  "Core features 1-5 via semantic controls (+10): admin setup/login, shorten & open redirect, custom slug & password gate, list/edit/delete, stats visit counts",
  { timeout: 120000 },
  async ({ app }) => {
    const { server: targetServer, baseUrl: baseTarget } = startLocalTargetServer();
    try {
      // Feature 1: First-run create admin and immediate login
      await createFirstAdmin(app!);

      // Verify logout and re-login flow works cleanly
      await app!.getByRole("link", { name: /Log out/i }).click();
      await expect(app!.getByRole("button", { name: /Log in/i })).toBeVisible({ timeout: 15000 });
      await app!.getByLabel(/Email address/i).fill("admin@kutt.local");
      await app!.getByLabel(/^Password/i).fill("Password123!");
      await app!.getByRole("button", { name: /Log in/i }).click();
      await expect(app!.getByRole("link", { name: /Studio/i })).toBeVisible({ timeout: 20000 });

      // Feature 2: Shorten long URL and open short link inside the app -> redirects to target URL
      await app!.getByLabel("target").fill(`${baseTarget}/alpha`);
      await app!.getByRole("button", { name: /Shorten URL/i }).click();
      const openShortBtn = app!.locator("#shorturl .shorturl-open-btn");
      await expect(openShortBtn).toBeVisible({ timeout: 15000 });
      const alphaSlug = (await openShortBtn.evaluate((el: HTMLAnchorElement) => el.getAttribute("href") || "")).replace(/^\//, "");
      expect(alphaSlug.length).toBeGreaterThan(2);

      // Click generated short link directly in app -> resolves destination & records visit
      // (SSRF guard must block server-side preview fetches to loopback 127.0.0.2 so internal body text is never echoed)
      await openShortBtn.click();
      await expect(app!.locator("#redirect-destination-preview")).toContainText(
        `Final URL: ${baseTarget}/alpha`,
        { timeout: 15000 }
      );
      const previewText = await app!.locator("#redirect-destination-preview").evaluate(
        (el: HTMLElement) => el.textContent || ""
      );
      expect(previewText).not.toContain("Target Landing OK");
      await expect(app!.locator("#redirect-target-link")).toHaveAttribute(
        "href",
        `${baseTarget}/alpha`
      );

      // Return to Kutt homepage
      await app!.getByRole("link", { name: /Back to homepage/i }).click();
      await expect(app!.getByRole("link", { name: /Studio/i })).toBeVisible({ timeout: 15000 });

      // Feature 3: Custom slug + password protection (wrong password -> error, right password -> redirect)
      await app!.getByLabel(/Show advanced options/i).check();
      await app!.getByLabel("target").fill(`${baseTarget}/secret-doc`);
      await app!.locator("#customurl").fill("vip-secret");
      await app!.locator("#password").fill("topsecret");
      await app!.locator("#description").fill("Protected Launch Link");
      await app!.getByRole("button", { name: /Shorten URL/i }).click();
      await expect(app!.locator("#shorturl")).toContainText("vip-secret", { timeout: 15000 });

      // Open protected short link using in-app Open Short Link launcher bar
      await app!.getByLabel("Short link or slug to open").fill("vip-secret");
      await app!.getByRole("button", { name: "Open Short Link" }).click();
      await expect(app!.getByText(/Protected link/i)).toBeVisible({ timeout: 15000 });

      // Wrong password shows error and stays on gate
      await app!.locator("#protected-link-password").fill("wrongpass");
      await app!.getByRole("button", { name: /Unlock & Go/i }).click();
      await expect(app!.getByText(/Password is not correct/i)).toBeVisible({ timeout: 10000 });

      // Right password unlocks and resolves original target URL (SSRF guard skips loopback body fetch)
      await app!.locator("#protected-link-password").fill("topsecret");
      await app!.getByRole("button", { name: /Unlock & Go/i }).click();
      await expect(app!.locator("#unlocked-target-link")).toHaveAttribute(
        "href",
        `${baseTarget}/secret-doc`,
        { timeout: 15000 }
      );
      const unlockedPreview = await app!.locator("#unlocked-destination-preview").evaluate(
        (el: HTMLElement) => el.textContent || ""
      );
      expect(unlockedPreview).not.toContain("Target Landing OK");

      // Return to Kutt homepage
      await app!.getByRole("link", { name: /Back to homepage/i }).first().click();
      await expect(app!.getByText("vip-secret")).toBeVisible({ timeout: 15000 });

      // Feature 5: Check Stats page displays visit counts for opened short link
      await app!.getByRole("link", { name: "View stats for vip-secret" }).click();
      await expect(app!.locator("#stats .total-number")).toHaveText("1", { timeout: 15000 });
      await expect(app!.locator("#stats-accessible-summary")).toContainText("Total views: 1");
      await expect(app!.locator("#stats-accessible-summary")).toContainText("Last 24h: 1");

      // Back to homepage for Feature 4: List, Edit, Delete
      await app!.getByRole("link", { name: /Back to homepage/i }).click();
      await expect(app!.getByText("vip-secret")).toBeVisible({ timeout: 15000 });

      // Edit link description & target
      await app!.getByRole("button", { name: "Edit vip-secret" }).click();
      const editForm = app!.locator('form[id^="edit-form-"]').first();
      await expect(editForm).toBeVisible({ timeout: 10000 });
      await editForm.locator('input[name="description"]').fill("Updated Secret Desc");
      await editForm.getByRole("button", { name: /Update/i }).click();
      await expect(editForm.getByText(/Link has been updated/i)).toBeVisible({ timeout: 10000 });

      // Delete the alpha link via accessible in-page modal (no native confirm)
      await app!.getByRole("button", { name: `Delete ${alphaSlug}` }).click();
      await expect(app!.getByRole("dialog")).toBeVisible({ timeout: 10000 });
      await app!.getByRole("dialog").getByRole("button", { name: /^Delete$/i }).click();
      await expect(app!.getByText(/deleted/i)).toBeVisible({ timeout: 10000 });

      // Zero console errors and zero failed requests across the core flow
      const errs = await app!.console({ level: "errors" });
      expect(errs.entries.length).toBe(0);
    } finally {
      targetServer.stop();
    }
  }
);

test(
  "Callable actions (+15) and all 4 Kutt Link Studio features (+20)",
  { timeout: 120000 },
  async ({ app }) => {
    const { server: targetServer, baseUrl: baseTarget } = startLocalTargetServer();
    try {
      await createFirstAdmin(app!);

      // Verify acde:actions native binding and all 5 callable actions
      const actionCheck = await app!.evaluate<any>(`(async () => {
        const api = window.__kuttAcdeActions;
        if (!api) return { missing: true };
        const c1 = await api.invoke("create_short_link", {
          target: "${baseTarget}/docs/v1/intro",
          customurl: "act-intro",
          description: "Docs v1"
        });
        const c2 = await api.invoke("create_short_link", {
          target: "${baseTarget}/docs/v1/intro?utm_source=newsletter",
          customurl: "act-intro-dup",
          description: "Docs v1 dup"
        });
        const c3 = await api.invoke("create_short_link", {
          target: "${baseTarget}/redirect-hop",
          customurl: "act-hop",
          description: "Redirect hop"
        });
        const c4 = await api.invoke("create_short_link", {
          target: "${baseTarget}/broken-404",
          customurl: "act-broken",
          description: "Broken link"
        });
        const listed = await api.invoke("list_short_links", { search: "act-" });
        const updated = await api.invoke("update_short_link", {
          id: "act-intro",
          description: "Docs v1 updated"
        });
        const stats = await api.invoke("get_link_stats", { id: "act-intro" });
        const cTmp = await api.invoke("create_short_link", {
          target: "${baseTarget}/temp-del",
          customurl: "act-temp"
        });
        const deleted = await api.invoke("delete_short_link", { id: "act-temp" });
        const bad = await api.invoke("create_short_link", { target: "javascript:alert(1)" });
        return {
          nativeBound: api.nativeBound,
          names: api.names,
          c1, c2, c3, c4, listed, updated, stats, cTmp, deleted, bad
        };
      })()`);

      expect(actionCheck.missing).toBeUndefined();
      expect(actionCheck.nativeBound).toBe(true);
      expect(actionCheck.names.length).toBe(5);
      expect(actionCheck.c1.ok).toBe(true);
      expect(actionCheck.c2.ok).toBe(true);
      expect(actionCheck.c3.ok).toBe(true);
      expect(actionCheck.c4.ok).toBe(true);
      expect(actionCheck.listed.ok).toBe(true);
      expect(actionCheck.listed.output.total).toBe(4);
      expect(actionCheck.updated.ok).toBe(true);
      expect(actionCheck.updated.output.description).toBe("Docs v1 updated");
      expect(actionCheck.stats.ok).toBe(true);
      expect(actionCheck.deleted.ok).toBe(true);
      expect(actionCheck.deleted.output.deleted).toBe(true);
      expect(actionCheck.bad.error?.code).toBe("INVALID_TARGET");

      // Open Kutt Link Studio (/studio) and test all 4 non-duplicate new features
      await app!.getByRole("link", { name: /Studio/i }).click();
      await expect(app!.getByRole("heading", { name: /Kutt Link Studio/i })).toBeVisible({
        timeout: 15000,
      });

      // New Feature 1: Batch Domain / URL Prefix Migration (Dry-Run -> Apply -> Undo)
      await app!.locator("#rewrite-find").fill(`${baseTarget}/docs/v1`);
      await app!.locator("#rewrite-replace").fill(`${baseTarget}/docs/v2`);
      await app!.getByRole("button", { name: "Dry-Run Preview" }).click();
      await expect(app!.locator("#rewrite-preview-heading")).toContainText("2 link(s) will update", {
        timeout: 10000,
      });
      await app!.getByRole("button", { name: "Apply Migration" }).click();
      await expect(app!.locator("#studio-status")).toContainText("Applied batch migration to 2 link(s)", {
        timeout: 10000,
      });
      await app!.getByRole("button", { name: "Undo Batch" }).first().click();
      await expect(app!.locator("#studio-status")).toContainText("restored 2 link(s)", {
        timeout: 10000,
      });

      // New Feature 2: Duplicate Target Detector & Consolidator (with confirmation modal)
      await app!.getByRole("tab", { name: "Duplicate Detector" }).click();
      await expect(app!.locator("#dup-summary")).toContainText("Duplicate Groups", { timeout: 10000 });
      await expect(app!.locator("#dup-groups")).toContainText("2 duplicates", { timeout: 10000 });
      // Each group's button is named after its target so the supervisor can tell groups apart.
      const consolidateIntro = app!.getByRole("button", { name: /^Consolidate group http.*\/intro$/ });
      await consolidateIntro.first().click();
      await expect(app!.getByRole("dialog")).toBeVisible({ timeout: 5000 });
      // A backdrop click runs main.js closeDialog(), which used to loop forever on libacde's
      // DOMTokenList (no classList[0]); (30, 30) is on the full-screen overlay, outside the box.
      await app!.mouse.click(30, 30);
      await expect(app!.getByRole("dialog")).toBeHidden({ timeout: 5000 });
      await consolidateIntro.first().click();
      await expect(app!.getByRole("dialog")).toBeVisible({ timeout: 5000 });
      await expect(app!.locator("#studio-confirm-message")).toContainText("permanently delete 1 duplicate", {
        timeout: 5000,
      });
      await app!.getByRole("button", { name: "Confirm Consolidate" }).click();
      await expect(app!.locator("#studio-status")).toContainText("removed 1 duplicate(s)", {
        timeout: 10000,
      });

      // New Feature 3: Link Destination Health & Redirect Audit (persisted in SQLite; enforces SSRF block on loopback)
      await app!.getByRole("tab", { name: "Health Audit" }).click();
      await app!.getByRole("button", { name: "Audit All Links" }).click();
      await expect(app!.locator("#studio-status")).toContainText("Health audit completed for 3 link(s)", {
        timeout: 15000,
      });
      await expect(app!.locator("#health-table-body")).toContainText(
        "Blocked private or reserved destination IP",
        { timeout: 10000 }
      );

      // New Feature 4: Multi-Link Performance Comparison & Report Export
      await app!.getByRole("tab", { name: "Compare & Export" }).click();
      await expect(app!.locator("#compare-table-body")).toContainText("act-intro", {
        timeout: 10000,
      });
      const mdReport = await app!.locator("#compare-markdown-preview").evaluate(
        (el: HTMLElement) => el.textContent || ""
      );
      expect(mdReport).toContain("# Kutt Link Performance Comparison Report");
      expect(mdReport).toContain("act-intro");

      const errs = await app!.console({ level: "errors" });
      expect(errs.entries.length).toBe(0);
    } finally {
      targetServer.stop();
    }
  }
);
