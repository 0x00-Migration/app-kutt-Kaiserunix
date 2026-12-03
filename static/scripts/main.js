// log htmx on dev
// htmx.logAll();

// add text/html accept header to receive html instead of json for the requests
document.body.addEventListener("htmx:configRequest", function(evt) {
  evt.detail.headers["Accept"] = "text/html,*/*";
});

// redirect to homepage
document.body.addEventListener("redirectToHomepage", function() {
  setTimeout(() => {
    window.location.replace("/");
  }, 1500);
});

// reset form if event is sent from the backend
function resetForm(id) {
  return function() {
    const form = document.getElementById(id);
    if (!form) return;
    form.reset();
  }
}
document.body.addEventListener("resetChangePasswordForm", resetForm("change-password"));
document.body.addEventListener("resetChangeEmailForm", resetForm("change-email"));

// an htmx extension to use the specifed params in the path instead of the query or body
htmx.defineExtension("path-params", {
  onEvent: function(name, evt) {
    if (name === "htmx:configRequest") {
      evt.detail.path = evt.detail.path.replace(/{([^}]+)}/g, function(_, param) {
        var val = evt.detail.parameters[param]
        delete evt.detail.parameters[param]
        return val === undefined ? "{" + param + "}" : encodeURIComponent(val)
      })
    }
  }
})

// find closest element
function closest(selector, elm) {
  let element = elm || this;

  while (element && element.nodeType === 1) {
    if (element.matches(selector)) {
      return element;
    }

    element = element.parentNode;
  }

  return null;
};

// get url query param
function getQueryParams() {
  const search = window.location.search.replace("?", "");
  const query = {};
  search.split("&").map(q => {
    const keyvalue = q.split("=");
    query[keyvalue[0]] = keyvalue[1];
  });
  return query;
}

// trim text
function trimText(selector, length) {
  const element = document.querySelector(selector);
  if (!element) return;
  let text = element.textContent;
  if (typeof text !== "string") return;
  text = text.trim();
  if (text.length > length) {
    element.textContent = text.split("").slice(0, length).join("") + "...";
  }
}

function formatDateHour(selector) {
  const element = document.querySelector(selector);
  if (!element) return;
  const dateString = element.dataset.date;
  if (!dateString) return;
  const date = new Date(dateString);
  element.textContent = date.getHours() + ":" + date.getMinutes();
}

// show QR code
function handleQRCode(element, id) {
  const dialog = document.getElementById(id);
  const dialogContent = dialog.querySelector(".content-wrapper");
  if (!dialogContent) return;
  openDialog(id, "qrcode");
  dialogContent.textContent = "";
  const qrcode = new QRCode(dialogContent, {
    text: element.dataset.url,
    width: 200,
    height: 200,
    colorDark : "#000000",
    colorLight : "#ffffff",
    correctLevel : QRCode.CorrectLevel.H
  });   
}

// copy the link to clipboard (with HTTP fallback for acde.local)
function handleCopyLink(element) {
  const url = element.dataset.url || "";
  if (!url) return;
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    navigator.clipboard.writeText(url).catch(function() {
      fallbackCopyText(url);
    });
  } else {
    fallbackCopyText(url);
  }
}

function fallbackCopyText(text) {
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
  } catch {
    // Ignore clipboard fallback errors in headless environments
  }
}

function handleOpenShortLinkSubmit(event) {
  event.preventDefault();
  const input = document.getElementById("open-shortlink-input");
  if (!input) return false;
  const raw = (input.value || "").trim();
  if (!raw) return false;
  let pathSlug = raw;
  try {
    if (/^https?:\/\//i.test(raw)) {
      const parsed = new URL(raw);
      pathSlug = parsed.pathname.replace(/^\/+/, "");
    } else if (raw.includes("/")) {
      const parts = raw.split("/");
      pathSlug = parts[parts.length - 1];
    }
  } catch {
    pathSlug = raw.replace(/^\/+/, "");
  }
  pathSlug = pathSlug.replace(/^\/+/, "").trim();
  if (!pathSlug) return false;
  if (typeof window.kuttAcdeNavigate === "function") {
    window.kuttAcdeNavigate("/" + encodeURIComponent(pathSlug));
  } else {
    window.location.assign("/" + encodeURIComponent(pathSlug));
  }
  return false;
}

// copy the link and toggle copy button style
function handleShortURLCopyLink(element) {
  handleCopyLink(element);
  const clipboard = element.parentNode.querySelector(".clipboard") || closest(".clipboard", element);
  if (!clipboard || clipboard.classList.contains("copied")) return;
  clipboard.classList.add("copied");
  setTimeout(function() {
    clipboard.classList.remove("copied");
  }, 1000);
}

// open and close dialog
function openDialog(id, name) {
  const dialog = document.getElementById(id);
  if (!dialog) return;
  dialog.classList.add("open");
  if (name) {
    dialog.classList.add(name);
  }
}

function closeDialog() {
  const dialog = document.querySelector(".dialog");
  if (!dialog) return;
  // Reset to just "dialog". libacde's DOMTokenList has no indexed getter (classList[0] is
  // undefined), so the upstream remove-classList[0] loop never ends and freezes the page.
  dialog.className = "dialog";
}

window.addEventListener("click", function(event) {
  const dialog = document.querySelector(".dialog");
  if (dialog && event.target === dialog) {
    closeDialog();
  }
});

window.addEventListener("keydown", function(event) {
  if (event.key === "Escape") {
    const dialog = document.querySelector(".dialog.open");
    if (dialog) closeDialog();
  }
});

// handle navigation in the table of links
function setLinksLimit(event) {
  const buttons = Array.from(document.querySelectorAll("table .nav .limit button"));
  const limitInput = document.querySelector("#limit");
  if (!limitInput || !buttons || !buttons.length) return;
  limitInput.value = event.target.textContent;
  buttons.forEach(b => {
    b.disabled = b.textContent === event.target.textContent;
  });
}

function setLinksSkip(event, action) {
  const buttons = Array.from(document.querySelectorAll("table .nav .pagination button"));
  const limitElm = document.querySelector("#limit");
  const totalElm = document.querySelector("#total");
  const skipElm = document.querySelector("#skip");
  if (!buttons || !limitElm || !totalElm || !skipElm) return;
  const skip = parseInt(skipElm.value);
  const limit = parseInt(limitElm.value);
  const total = parseInt(totalElm.value);
  skipElm.value = action === "next" ? skip + limit : Math.max(skip - limit, 0);
  document.querySelectorAll(".pagination .next").forEach(elm => {
    elm.disabled = total <= parseInt(skipElm.value) + limit;
  });
  document.querySelectorAll(".pagination .prev").forEach(elm => {
    elm.disabled = parseInt(skipElm.value) <= 0;
  });
}

function updateLinksNav() {
  const totalElm = document.querySelector("#total");
  const skipElm = document.querySelector("#skip");
  const limitElm = document.querySelector("#limit");
  if (!totalElm || !skipElm || !limitElm) return;
  const total = parseInt(totalElm.value);
  const skip = parseInt(skipElm.value);
  const limit = parseInt(limitElm.value);
  document.querySelectorAll(".pagination .next").forEach(elm => {
    elm.disabled = total <= skip + limit;
  });
  document.querySelectorAll(".pagination .prev").forEach(elm => {
    elm.disabled = skip <= 0;
  });
}

function resetTableNav() {
  const totalElm = document.querySelector("#total");
  const skipElm = document.querySelector("#skip");
  const limitElm = document.querySelector("#limit");
  if (!totalElm || !skipElm || !limitElm) return;
  skipElm.value = 0;
  limitElm.value = 10;
  const total = parseInt(totalElm.value);
  const skip = parseInt(skipElm.value);
  const limit = parseInt(limitElm.value);
  document.querySelectorAll(".pagination .next").forEach(elm => {
    elm.disabled = total <= skip + limit;
  });
  document.querySelectorAll(".pagination .prev").forEach(elm => {
    elm.disabled = skip <= 0;
  });
  document.querySelectorAll("table .nav .limit button").forEach(b => {
    b.disabled = b.textContent === limit.toString();
  });
}

// tab click
function setTab(event, targetId) {
  const tabs = Array.from(closest("nav", event.target).children);
  tabs.forEach(function (tab) {
    tab.classList.remove("active");
  });
  if (targetId) {
    document.getElementById(targetId).classList.add("active");
  } else {
    event.target.classList.add("active");
  }
}

// show clear search button
function onSearchChange(event) {
  const clearButton = event.target.parentElement.querySelector("button.clear");
  if (!clearButton) return;
  clearButton.style.display = event.target.value.length > 0 ? "block" : "none";
}

function clearSeachInput(event) {
  event.preventDefault();
  const button = closest("button", event.target);
  const input = button.parentElement.querySelector("input");
  if (!input) return;
  input.value = "";
  button.style.display = "none";
  htmx.trigger("body", "reloadMainTable");
}

// detect if search inputs have value on load to show clear button
function onSearchInputLoad() {
  const linkSearchInput = document.getElementById("search");
  const linkClearButton = linkSearchInput && linkSearchInput.parentElement?.querySelector("button.clear");
  if (linkClearButton) {
    linkClearButton.style.display = linkSearchInput.value.length > 0 ? "block" : "none";
  }

  const userSearchInput = document.getElementById("search_user");
  const userClearButton = userSearchInput && userSearchInput.parentElement?.querySelector("button.clear");
  if (userClearButton) {
    userClearButton.style.display = userSearchInput.value.length > 0 ? "block" : "none";
  }

  const domainSearchInput = document.getElementById("search_domain");
  const domainClearButton = domainSearchInput && domainSearchInput.parentElement?.querySelector("button.clear");
  if (domainClearButton) {
    domainClearButton.style.display = domainSearchInput.value.length > 0 ? "block" : "none";
  }
}

onSearchInputLoad();

// create user checkbox control
function canSendVerificationEmail() {
  const canSendVerificationEmail = !document.getElementById("create-user-verified").checked && !document.getElementById("create-user-banned").checked;
  const checkbox = document.getElementById("send-email-label");
  if (canSendVerificationEmail)
    checkbox.classList.remove("hidden");
  if (!canSendVerificationEmail && !checkbox.classList.contains("hidden"))
    checkbox.classList.add("hidden");
}

// htmx prefetch extension
// https://github.com/bigskysoftware/htmx-extensions/blob/main/src/preload/README.md
htmx.defineExtension("preload", {
  onEvent: function(name, event) {
    if (name !== "htmx:afterProcessNode") {
      return
    }
    var attr = function(node, property) {
      if (node == undefined) { return undefined }
      return node.getAttribute(property) || node.getAttribute("data-" + property) || attr(node.parentElement, property)
    }
    var load = function(node) {
      var done = function(html) {
        if (!node.preloadAlways) {
          node.preloadState = "DONE"
        }

        if (attr(node, "preload-images") == "true") {
          document.createElement("div").innerHTML = html
        }
      }

      return function() {
        if (node.preloadState !== "READY") {
          return
        }
        var hxGet = node.getAttribute("hx-get") || node.getAttribute("data-hx-get")
        if (hxGet) {
          htmx.ajax("GET", hxGet, {
            source: node,
            handler: function(elt, info) {
              done(info.xhr.responseText)
            }
          })
          return
        }
        if (node.getAttribute("href")) {
          var r = new XMLHttpRequest()
          r.open("GET", node.getAttribute("href"))
          r.onload = function() { done(r.responseText) }
          r.send()
        }
      }
    }
    var init = function(node) {
      if (node.getAttribute("href") + node.getAttribute("hx-get") + node.getAttribute("data-hx-get") == "") {
        return
      }
      if (node.preloadState !== undefined) {
        return
      }
      var on = attr(node, "preload") || "mousedown"
      const always = on.indexOf("always") !== -1
      if (always) {
        on = on.replace("always", "").trim()
      }
      node.addEventListener(on, function(evt) {
        if (node.preloadState === "PAUSE") {
          node.preloadState = "READY"
          if (on === "mouseover") {
            window.setTimeout(load(node), 100)
          } else {
            load(node)()
          }
        }
      })
      switch (on) {
        case "mouseover":
          node.addEventListener("touchstart", load(node))
          node.addEventListener("mouseout", function(evt) {
            if ((evt.target === node) && (node.preloadState === "READY")) {
              node.preloadState = "PAUSE"
            }
          })
          break

        case "mousedown":
          node.addEventListener("touchstart", load(node))
          break
      }
      node.preloadState = "PAUSE"
      node.preloadAlways = always
      htmx.trigger(node, "preload:init")
    }
    const parent = event.target || event.detail.elt;
    parent.querySelectorAll("[preload]").forEach(function(node) {
      init(node)
      node.querySelectorAll("a,[hx-get],[data-hx-get]").forEach(init)
    })
  }
});

// Dopame OS (libacde) same-origin soft navigation bridge:
// libacde sends HttpOnly cookies on fetch()/XHR requests, while top-level document <a> loads
// may omit the cookie jar. Navigating same-origin pages via fetch(credentials: "same-origin")
// preserves real HttpOnly JWT cookie authentication across /studio, /stats, /settings, /admin,
// and /<slug> without any server-side unauthenticated token fallback.
;(function initKuttAcdeNavigation() {
  const LAYOUT_SCRIPTS = new Set([
    "/scripts/acde-shims.js",
    "/libs/htmx.min.js",
    "/libs/qrcode.min.js",
    "/scripts/main.js",
    "/scripts/acde-actions.js",
  ]);
  const ALLOWED_PAGE_SCRIPTS = new Set([
    "/libs/chart.min.js",
    "/scripts/stats.js",
    "/scripts/studio.js",
  ]);
  const LOADED_ONCE_SCRIPTS = new Set();
  let navSeq = 0;

  function syncPageStylesheets(parsedDoc) {
    const desired = new Set();
    parsedDoc.querySelectorAll('head link[rel="stylesheet"]').forEach(function (lnk) {
      const href = lnk.getAttribute("href");
      if (!href) return;
      try {
        const u = new URL(href, window.location.origin);
        if (u.origin === window.location.origin) {
          desired.add(u.pathname + u.search);
        }
      } catch {
        // Ignore invalid stylesheet URLs
      }
    });
    document.querySelectorAll('head link[rel="stylesheet"]').forEach(function (lnk) {
      const href = lnk.getAttribute("href");
      if (href && href !== "/css/styles.css" && !desired.has(href)) {
        lnk.remove();
      }
    });
    desired.forEach(function (href) {
      if (!document.querySelector('head link[rel="stylesheet"][href="' + href + '"]')) {
        const el = document.createElement("link");
        el.rel = "stylesheet";
        el.href = href;
        document.head.appendChild(el);
      }
    });
  }

  async function runPageScripts(parsedDoc) {
    const scripts = Array.from(parsedDoc.querySelectorAll("script[src]"));
    for (const oldScript of scripts) {
      const src = oldScript.getAttribute("src");
      if (!src) continue;
      let scriptUrl;
      try {
        scriptUrl = new URL(src, window.location.origin);
      } catch {
        continue;
      }
      if (scriptUrl.origin !== window.location.origin) continue;
      const normPath = scriptUrl.pathname;
      if (LAYOUT_SCRIPTS.has(normPath) || !ALLOWED_PAGE_SCRIPTS.has(normPath)) continue;
      if (normPath === "/libs/chart.min.js" && (window.Chart || LOADED_ONCE_SCRIPTS.has(normPath))) {
        continue;
      }
      if (normPath === "/scripts/stats.js" && LOADED_ONCE_SCRIPTS.has(normPath)) {
        continue;
      }
      try {
        const r = await fetch(normPath, { credentials: "same-origin" });
        if (r.ok) {
          const code = await r.text();
          (0, eval)(code);
          if (normPath === "/libs/chart.min.js" || normPath === "/scripts/stats.js") {
            LOADED_ONCE_SCRIPTS.add(normPath);
          }
        }
      } catch (err) {
        console.error("[kutt-nav] Failed loading page script:", normPath, err);
      }
    }
  }

  async function kuttAcdeNavigate(url, pushHistory) {
    const seq = ++navSeq;
    const shouldPush = pushHistory !== false;
    try {
      const res = await fetch(url, {
        method: "GET",
        credentials: "same-origin",
        headers: { Accept: "text/html" },
      });
      if (seq !== navSeq) return;
      const finalUrl = res.url || url;
      const parsedFinal = new URL(finalUrl, window.location.origin);
      // Never inject cross-origin response HTML or execute scripts if a redirect left Kutt's origin.
      if (parsedFinal.origin !== window.location.origin) {
        window.location.assign(parsedFinal.href);
        return;
      }
      const html = await res.text();
      const parser = new DOMParser();
      const parsed = parser.parseFromString(html, "text/html");

      syncPageStylesheets(parsed);
      const nextWrapper = parsed.querySelector(".main-wrapper");
      const currWrapper = document.querySelector(".main-wrapper");
      if (nextWrapper && currWrapper) {
        currWrapper.innerHTML = nextWrapper.innerHTML;
      } else if (parsed.body) {
        document.body.innerHTML = parsed.body.innerHTML;
      }

      if (parsed.title) {
        document.title = parsed.title;
      }
      if (shouldPush && window.history && typeof window.history.pushState === "function") {
        window.history.pushState(null, "", parsedFinal.pathname + parsedFinal.search + parsedFinal.hash);
      }

      await runPageScripts(parsed);
      if (window.htmx && typeof window.htmx.process === "function") {
        window.htmx.process(document.body);
      }
      window.scrollTo(0, 0);
    } catch (err) {
      console.error("[kutt-nav] Navigation error:", err);
    }
  }

  window.kuttAcdeNavigate = kuttAcdeNavigate;

  document.addEventListener("click", function (ev) {
    if (ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) {
      return;
    }
    const anchor = ev.target && ev.target.closest ? ev.target.closest("a[href]") : null;
    if (!anchor) return;
    if (
      anchor.hasAttribute("download") ||
      anchor.getAttribute("target") === "_blank" ||
      anchor.hasAttribute("hx-get") ||
      anchor.hasAttribute("hx-post") ||
      anchor.hasAttribute("hx-delete")
    ) {
      return;
    }
    const rawHref = anchor.getAttribute("href") || "";
    if (!rawHref || rawHref.startsWith("#") || rawHref.startsWith("mailto:") || rawHref.startsWith("javascript:")) {
      return;
    }
    let parsed;
    try {
      parsed = new URL(anchor.href, window.location.origin);
    } catch {
      return;
    }
    if (parsed.origin !== window.location.origin) return;
    if (parsed.pathname.startsWith("/acde-api/")) return;

    ev.preventDefault();
    kuttAcdeNavigate(parsed.pathname + parsed.search + parsed.hash, true);
  });

  window.addEventListener("popstate", function () {
    kuttAcdeNavigate(window.location.pathname + window.location.search + window.location.hash, false);
  });

  // On cold restart in libacde, the initial top-level GET / may omit persisted HttpOnly cookies
  // and land on /login. Probe /acde-api/session via fetch() (which sends the persisted cookie jar)
  // and immediately restore the authenticated homepage if the cookie is valid.
  function checkPersistedSessionOnLogin() {
    if (window.location.pathname !== "/login") return;
    fetch("/acde-api/session", { credentials: "same-origin", headers: { Accept: "application/json" } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (data) {
        if (data && data.authenticated === true && window.location.pathname === "/login") {
          kuttAcdeNavigate("/", true);
        }
      })
      .catch(function () {});
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", checkPersistedSessionOnLogin);
  } else {
    checkPersistedSessionOnLogin();
  }
})();