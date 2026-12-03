// Dopame OS acde:actions runtime bridge for Kutt.
// Loaded as a classic script so libacde executes it cleanly on backend-served pages
// while dynamically importing the built-in acde:actions module.
(function () {
  "use strict";

  const ACTION_NAMES = [
    "create_short_link",
    "list_short_links",
    "update_short_link",
    "delete_short_link",
    "get_link_stats",
  ];

  const MUTATING_ACTIONS = new Set([
    "create_short_link",
    "update_short_link",
    "delete_short_link",
  ]);

  let refreshTimer = null;
  function refreshKuttUiIfPresent() {
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      try {
        if (window.htmx && document.getElementById("main-table-wrapper")) {
          window.htmx.trigger(document.body, "reloadMainTable");
        }
        if (typeof window.__kuttStudioRefresh === "function") {
          window.__kuttStudioRefresh();
        }
      } catch {
        // Non-fatal UI refresh hint
      }
    }, 120);
  }

  async function callBackendAction(name, args, call) {
    try {
      if (call && typeof call.progress === "function") {
        call.progress(0.2, `Running ${name}...`);
      }
    } catch {
      // Ignore optional progress hook errors
    }

    let response;
    let payload;
    try {
      response = await fetch(`/acde-api/actions/${encodeURIComponent(name)}`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "X-Acde-Action": "1",
        },
        body: JSON.stringify(args && typeof args === "object" ? args : {}),
        signal: call ? call.signal : undefined,
      });
      payload = await response.json().catch(() => null);
    } catch (err) {
      return {
        error: {
          code: "NETWORK_ERROR",
          message: err instanceof Error ? err.message : "Failed to reach Kutt backend.",
        },
      };
    }

    if (!response.ok || !payload || payload.ok === false) {
      const errObj = payload?.error || {};
      return {
        error: {
          code: errObj.code || `HTTP_${response.status}`,
          message: errObj.message || `Action ${name} failed (${response.status}).`,
        },
      };
    }

    if (MUTATING_ACTIONS.has(name)) {
      refreshKuttUiIfPresent();
    }

    try {
      if (call && typeof call.progress === "function") {
        call.progress(1, `Completed ${name}`);
      }
    } catch {
      // Ignore optional progress hook errors
    }

    return {
      ok: true,
      output: payload.output,
    };
  }

  if (window.__kuttAcdeActionsRegistered) return;

  const bridge = {
    nativeBound: false,
    names: ACTION_NAMES.slice(),
    invoke: (name, args = {}, call = null) => callBackendAction(name, args, call),
  };

  window.__kuttAcdeActionsRegistered = true;
  window.__kuttAcdeActions = bridge;

  (async function registerWithRuntime() {
    try {
      const moduleSpecifier = ["acde", "actions"].join(":");
      const mod = await import(/* @vite-ignore */ moduleSpecifier);
      const actions = mod && (mod.actions || mod.default);
      if (actions && typeof actions.handle === "function") {
        for (const name of ACTION_NAMES) {
          actions.handle(name, (args, call) => callBackendAction(name, args, call));
        }
        bridge.nativeBound = true;
      }
    } catch {
      // Running outside libacde (plain browser)
    }
  })();
})();
