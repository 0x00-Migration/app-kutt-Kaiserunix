(function () {
  const state = {
    activeTab: "rewrite",
    lastPreview: null,
    healthItems: [],
    selectedCompareIds: new Set(),
    lastCompareReport: null,
  };

  function el(id) {
    return document.getElementById(id);
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function showStatus(message, kind = "info") {
    const box = el("studio-status");
    if (!box) return;
    box.textContent = message;
    box.className = `studio-status studio-status-${kind}`;
  }

  async function apiJson(url, options = {}) {
    const res = await fetch(url, {
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        ...(options.headers || {}),
      },
      ...options,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  }

  function switchTab(tabName) {
    state.activeTab = tabName;
    document.querySelectorAll("[data-studio-tab]").forEach((btn) => {
      const active = btn.dataset.studioTab === tabName;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    });
    document.querySelectorAll("[data-studio-panel]").forEach((panel) => {
      panel.classList.toggle("hidden", panel.dataset.studioPanel !== tabName);
    });
    if (tabName === "rewrite") loadBatches();
    if (tabName === "duplicates") loadDuplicates();
    if (tabName === "health") loadHealth();
    if (tabName === "compare") loadCompare();
  }

  // --- Feature 1: Batch Domain / URL Prefix Migration ---
  async function loadBatches() {
    const container = el("rewrite-batches-list");
    if (!container) return;
    try {
      const { batches } = await apiJson("/acde-api/studio/rewrite/batches");
      if (!batches || batches.length === 0) {
        container.innerHTML = `<p class="studio-empty">No batch migrations recorded yet.</p>`;
        return;
      }
      container.innerHTML = batches
        .map(
          (b) => `
        <div class="studio-batch-row" data-batch-id="${escapeHtml(b.batchId)}">
          <div class="studio-batch-meta">
            <strong>${escapeHtml(b.findPrefix)}</strong> → <strong>${escapeHtml(b.replacePrefix)}</strong>
            <span class="studio-badge ${b.undone ? "badge-muted" : "badge-ok"}">
              ${b.undone ? "Undone" : `${b.affectedCount} updated`}
            </span>
            <span class="studio-muted">${escapeHtml(b.matchMode)} · ${escapeHtml(b.createdAt)}</span>
          </div>
          <div>
            ${
              b.undone
                ? `<span class="studio-muted">Restored</span>`
                : `<button type="button" class="studio-chip-btn studio-undo-btn" data-undo-batch="${escapeHtml(b.batchId)}">Undo Batch</button>`
            }
          </div>
        </div>`
        )
        .join("");

      container.querySelectorAll("[data-undo-batch]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const batchId = btn.dataset.undoBatch;
          btn.disabled = true;
          try {
            const out = await apiJson(`/acde-api/studio/rewrite/${encodeURIComponent(batchId)}/undo`, {
              method: "POST",
              body: "{}",
            });
            const skipNote = out.skippedModifiedCount
              ? ` (${out.skippedModifiedCount} manually modified link(s) preserved)`
              : "";
            showStatus(
              `Undid migration batch and restored ${out.restoredCount} link(s)${skipNote}.`,
              "success"
            );
            await loadBatches();
          } catch (err) {
            showStatus(err.message, "error");
            btn.disabled = false;
          }
        });
      });
    } catch (err) {
      container.innerHTML = `<p class="studio-error">${escapeHtml(err.message)}</p>`;
    }
  }

  async function handleRewritePreview(event) {
    event.preventDefault();
    const findPrefix = el("rewrite-find").value.trim();
    const replacePrefix = el("rewrite-replace").value.trim();
    const matchMode = el("rewrite-mode").value;
    const applyBtn = el("rewrite-apply-btn");

    try {
      const data = await apiJson("/acde-api/studio/rewrite/preview", {
        method: "POST",
        body: JSON.stringify({ findPrefix, replacePrefix, matchMode }),
      });
      state.lastPreview = data;
      el("rewrite-preview-area").classList.remove("hidden");
      el("rewrite-preview-heading").textContent = `Dry-Run Preview: ${data.matchedCount} link(s) will update`;
      const tbody = el("rewrite-preview-body");
      if (data.items.length === 0) {
        tbody.innerHTML = `<tr><td colspan="3" class="studio-empty">No matching links found for "${escapeHtml(findPrefix)}".</td></tr>`;
        applyBtn.disabled = true;
      } else {
        tbody.innerHTML = data.items
          .map(
            (item) => `
          <tr>
            <td><code>/${escapeHtml(item.address)}</code></td>
            <td class="studio-url-cell">${escapeHtml(item.oldTarget)}</td>
            <td class="studio-url-cell studio-url-new">${escapeHtml(item.newTarget)}</td>
          </tr>`
          )
          .join("");
        applyBtn.disabled = false;
      }
      showStatus(`Preview ready: ${data.matchedCount} link(s) matched.`, "info");
    } catch (err) {
      applyBtn.disabled = true;
      showStatus(err.message, "error");
    }
  }

  async function handleRewriteApply() {
    if (!state.lastPreview || state.lastPreview.matchedCount === 0) return;
    const applyBtn = el("rewrite-apply-btn");
    applyBtn.disabled = true;
    try {
      const { findPrefix, replacePrefix, matchMode } = state.lastPreview;
      const out = await apiJson("/acde-api/studio/rewrite/apply", {
        method: "POST",
        body: JSON.stringify({ findPrefix, replacePrefix, matchMode }),
      });
      showStatus(
        `Applied batch migration to ${out.updatedCount} link(s). You can undo it anytime below.`,
        "success"
      );
      state.lastPreview = null;
      el("rewrite-preview-area").classList.add("hidden");
      await loadBatches();
    } catch (err) {
      showStatus(err.message, "error");
      applyBtn.disabled = false;
    }
  }

  // --- Feature 2: Duplicate Target Detector & Consolidator ---
  async function loadDuplicates() {
    const summaryEl = el("dup-summary");
    const groupsEl = el("dup-groups");
    if (!summaryEl || !groupsEl) return;
    const stripUtm = el("dup-strip-utm")?.checked ? "true" : "false";
    try {
      const data = await apiJson(`/acde-api/studio/duplicates?stripUtm=${stripUtm}`);
      summaryEl.innerHTML = `
        <div class="studio-metric"><span>Duplicate Groups</span><strong>${data.duplicateGroupCount}</strong></div>
        <div class="studio-metric"><span>Redundant Short Links</span><strong>${data.redundantLinkCount}</strong></div>
      `;
      if (!data.groups || data.groups.length === 0) {
        groupsEl.innerHTML = `<p class="studio-empty">No duplicate target URLs detected across your links.</p>`;
        return;
      }
      groupsEl.innerHTML = data.groups
        .map((group, idx) => {
          const radioName = `dup-keep-${idx}`;
          return `
          <div class="studio-dup-group" data-dup-group="${idx}">
            <div class="studio-subhead">
              <div>
                <strong>${escapeHtml(group.canonicalTarget)}</strong>
                <span class="studio-badge badge-warn">${group.count} duplicates · ${group.totalVisits} total views</span>
              </div>
              <button type="button" class="secondary studio-consolidate-btn" data-group-idx="${idx}" aria-label="Consolidate group ${escapeHtml(group.canonicalTarget)}">
                Consolidate Group
              </button>
            </div>
            <div class="studio-dup-items">
              ${group.links
                .map(
                  (link) => `
                <label class="studio-dup-item">
                  <input type="radio" name="${radioName}" value="${escapeHtml(link.id)}" ${
                    link.id === group.recommendedKeepId ? "checked" : ""
                  } />
                  <code>/${escapeHtml(link.address)}</code>
                  <span>${link.visitCount} views</span>
                  <span class="studio-muted">${escapeHtml(link.target)}</span>
                </label>`
                )
                .join("")}
            </div>
          </div>`;
        })
        .join("");

      let activeConfirmCleanup = null;

      function askConsolidateConfirm(keepLink, removeLinks) {
        if (typeof activeConfirmCleanup === "function") {
          activeConfirmCleanup(false);
        }
        return new Promise((resolve) => {
          const dlg = el("studio-confirm-dialog");
          const msg = el("studio-confirm-message");
          const cancelBtn = el("studio-confirm-cancel");
          const acceptBtn = el("studio-confirm-accept");
          if (!dlg || !msg || !cancelBtn || !acceptBtn) {
            resolve(false);
            return;
          }
          const removeList = removeLinks.map((l) => `/${l.address}`).join(", ");
          msg.textContent = `Keep /${keepLink.address} and permanently delete ${removeLinks.length} duplicate short link(s) (${removeList})? Click history will be merged into /${keepLink.address}.`;
          let settled = false;
          const cleanup = (confirmed) => {
            if (settled) return;
            settled = true;
            if (activeConfirmCleanup === cleanup) {
              activeConfirmCleanup = null;
            }
            dlg.classList.remove("open");
            cancelBtn.removeEventListener("click", onCancel);
            acceptBtn.removeEventListener("click", onAccept);
            dlg.removeEventListener("click", onBackdrop);
            document.removeEventListener("keydown", onKey);
            resolve(confirmed);
          };
          const onCancel = () => cleanup(false);
          const onAccept = () => cleanup(true);
          const onBackdrop = (ev) => {
            if (ev.target === dlg) cleanup(false);
          };
          const onKey = (ev) => {
            if (ev.key === "Escape") cleanup(false);
          };
          activeConfirmCleanup = cleanup;
          cancelBtn.addEventListener("click", onCancel);
          acceptBtn.addEventListener("click", onAccept);
          dlg.addEventListener("click", onBackdrop);
          document.addEventListener("keydown", onKey);
          dlg.classList.add("open");
          acceptBtn.focus();
        });
      }

      groupsEl.querySelectorAll(".studio-consolidate-btn").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const idx = Number(btn.dataset.groupIdx);
          const group = data.groups[idx];
          const checked = groupsEl.querySelector(`input[name="dup-keep-${idx}"]:checked`);
          if (!group || !checked) return;
          const keepId = checked.value;
          const keepLink = group.links.find((l) => l.id === keepId);
          const removeLinks = group.links.filter((l) => l.id !== keepId);
          if (!keepLink || removeLinks.length === 0) return;

          const confirmed = await askConsolidateConfirm(keepLink, removeLinks);
          if (!confirmed) return;

          const removeIds = removeLinks.map((l) => l.id);
          btn.disabled = true;
          try {
            const out = await apiJson("/acde-api/studio/duplicates/consolidate", {
              method: "POST",
              body: JSON.stringify({
                keepId,
                removeIds,
                stripUtm: el("dup-strip-utm")?.checked !== false,
              }),
            });
            showStatus(
              `Consolidated into /${out.kept.address}: removed ${out.removedCount} duplicate(s), merged ${out.mergedVisits} view(s).`,
              "success"
            );
            await loadDuplicates();
          } catch (err) {
            showStatus(err.message, "error");
            btn.disabled = false;
          }
        });
      });
    } catch (err) {
      groupsEl.innerHTML = `<p class="studio-error">${escapeHtml(err.message)}</p>`;
    }
  }

  // --- Feature 3: Link Destination Health & Redirect Audit ---
  function renderHealthTable() {
    const tbody = el("health-table-body");
    const filter = el("health-filter")?.value || "all";
    if (!tbody) return;
    const filtered = state.healthItems.filter((item) => filter === "all" || item.status === filter);
    if (filtered.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6" class="studio-empty">No links match this health filter.</td></tr>`;
      return;
    }
    tbody.innerHTML = filtered
      .map((item) => {
        const badgeClass =
          item.status === "healthy"
            ? "badge-ok"
            : item.status === "redirected"
            ? "badge-warn"
            : item.status === "unchecked"
            ? "badge-muted"
            : "badge-danger";
        const httpDesc =
          item.httpStatus !== null
            ? `HTTP ${item.httpStatus}${item.redirectHops ? ` (${item.redirectHops} hop${item.redirectHops > 1 ? "s" : ""})` : ""}`
            : item.errorMessage || "Not checked";
        return `
        <tr>
          <td><a href="/${escapeHtml(item.address)}"><code>/${escapeHtml(item.address)}</code></a></td>
          <td class="studio-url-cell">${escapeHtml(item.target)}</td>
          <td><span class="studio-badge ${badgeClass}">${escapeHtml(item.status)}</span></td>
          <td>${escapeHtml(httpDesc)}</td>
          <td>${item.latencyMs !== null ? `${item.latencyMs} ms` : "—"}</td>
          <td>
            <button type="button" class="studio-chip-btn studio-probe-one" data-probe-id="${escapeHtml(item.id)}">
              Probe
            </button>
          </td>
        </tr>`;
      })
      .join("");

    tbody.querySelectorAll(".studio-probe-one").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.probeId;
        btn.disabled = true;
        btn.textContent = "Probing...";
        try {
          const out = await apiJson("/acde-api/studio/health/check", {
            method: "POST",
            body: JSON.stringify({ linkIds: [id], timeoutMs: 3000 }),
          });
          const res = out.results?.[0];
          showStatus(
            `Probed /${res?.address || id}: ${res?.status || "done"}${res?.http_status ? ` (HTTP ${res.http_status})` : ""}.`,
            "info"
          );
          await loadHealth();
        } catch (err) {
          showStatus(err.message, "error");
          btn.disabled = false;
          btn.textContent = "Probe";
        }
      });
    });
  }

  async function loadHealth() {
    const summaryEl = el("health-summary");
    if (!summaryEl) return;
    try {
      const data = await apiJson("/acde-api/studio/health");
      state.healthItems = data.items || [];
      const s = data.summary || {};
      summaryEl.innerHTML = `
        <div class="studio-metric"><span>Healthy</span><strong>${s.healthy || 0}</strong></div>
        <div class="studio-metric"><span>Redirected</span><strong>${s.redirected || 0}</strong></div>
        <div class="studio-metric"><span>Broken</span><strong>${s.broken || 0}</strong></div>
        <div class="studio-metric"><span>Unreachable</span><strong>${s.unreachable || 0}</strong></div>
        <div class="studio-metric"><span>Unchecked</span><strong>${s.unchecked || 0}</strong></div>
      `;
      renderHealthTable();
    } catch (err) {
      summaryEl.innerHTML = `<p class="studio-error">${escapeHtml(err.message)}</p>`;
    }
  }

  async function handleAuditAll() {
    const btn = el("health-audit-all-btn");
    if (!btn) return;
    btn.disabled = true;
    btn.textContent = "Auditing...";
    try {
      const out = await apiJson("/acde-api/studio/health/check", {
        method: "POST",
        body: JSON.stringify({ timeoutMs: 3000 }),
      });
      showStatus(
        `Health audit completed for ${out.checkedCount} link(s): ${out.summary.healthy} healthy, ${out.summary.redirected} redirected, ${out.summary.broken} broken, ${out.summary.unreachable} unreachable.`,
        "success"
      );
      await loadHealth();
    } catch (err) {
      showStatus(err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "Audit All Links";
    }
  }

  // --- Feature 4: Multi-Link Performance Comparison & Report Export ---
  async function loadCompare() {
    const period = el("compare-period")?.value || "lastMonth";
    const idsParam = Array.from(state.selectedCompareIds).join(",");
    const qs = new URLSearchParams({ period });
    if (idsParam) qs.set("ids", idsParam);

    el("compare-export-md").href = `/acde-api/studio/compare/export?format=md&${qs.toString()}`;
    el("compare-export-csv").href = `/acde-api/studio/compare/export?format=csv&${qs.toString()}`;

    try {
      const report = await apiJson(`/acde-api/studio/compare?${qs.toString()}`);
      state.lastCompareReport = report;

      const picker = el("compare-picker");
      if (picker && state.selectedCompareIds.size === 0 && report.items.length > 0) {
        picker.innerHTML = `
          <span class="studio-muted">Select links to compare:</span>
          ${report.items
            .map(
              (item) => `
            <label class="studio-picker-chip">
              <input type="checkbox" class="compare-link-cb" value="${escapeHtml(item.id)}" checked />
              /${escapeHtml(item.address)} (${item.totalVisits})
            </label>`
            )
            .join("")}
        `;
        picker.querySelectorAll(".compare-link-cb").forEach((cb) => {
          cb.addEventListener("change", () => {
            state.selectedCompareIds = new Set(
              Array.from(picker.querySelectorAll(".compare-link-cb:checked")).map((c) => c.value)
            );
            loadCompare();
          });
        });
      }

      const tbody = el("compare-table-body");
      if (!report.items || report.items.length === 0) {
        tbody.innerHTML = `<tr><td colspan="7" class="studio-empty">Create short links first to generate a comparison report.</td></tr>`;
      } else {
        tbody.innerHTML = report.items
          .map(
            (item) => `
          <tr>
            <td><a href="/stats?id=${escapeHtml(item.id)}"><code>/${escapeHtml(item.address)}</code></a></td>
            <td><strong>${item.totalVisits}</strong></td>
            <td>${item.periodVisits}</td>
            <td>${item.sharePercent}%</td>
            <td>${escapeHtml(item.topReferrer)}</td>
            <td>${escapeHtml(item.topBrowser)}</td>
            <td>${escapeHtml(item.topOs)}</td>
          </tr>`
          )
          .join("");
      }

      el("compare-markdown-preview").textContent = report.markdown || "";
    } catch (err) {
      showStatus(err.message, "error");
    }
  }

  function init() {
    document.querySelectorAll("[data-studio-tab]").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.studioTab));
    });

    el("rewrite-form")?.addEventListener("submit", handleRewritePreview);
    el("rewrite-apply-btn")?.addEventListener("click", handleRewriteApply);
    el("rewrite-refresh-batches")?.addEventListener("click", loadBatches);

    el("dup-scan-btn")?.addEventListener("click", loadDuplicates);
    el("dup-strip-utm")?.addEventListener("change", loadDuplicates);

    el("health-audit-all-btn")?.addEventListener("click", handleAuditAll);
    el("health-filter")?.addEventListener("change", renderHealthTable);

    el("compare-refresh-btn")?.addEventListener("click", loadCompare);
    el("compare-period")?.addEventListener("change", loadCompare);
    el("compare-copy-md")?.addEventListener("click", async () => {
      const text = state.lastCompareReport?.markdown || "";
      if (!text) return;
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(text);
        } else {
          const ta = document.createElement("textarea");
          ta.value = text;
          document.body.appendChild(ta);
          ta.select();
          document.execCommand("copy");
          document.body.removeChild(ta);
        }
        showStatus("Copied Markdown comparison report to clipboard.", "success");
      } catch {
        showStatus("Report ready in preview box below.", "info");
      }
    });

    window.__kuttStudioRefresh = () => switchTab(state.activeTab);
    loadBatches();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
