const dns = require("node:dns").promises;
const net = require("node:net");

const BLOCKED_EXACT_HOSTS = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata.google.internal",
  "metadata.goog",
  "acde.local",
]);

function getAllowedTestHosts() {
  const raw = process.env.KUTT_ALLOW_TEST_HOSTS || "";
  if (!raw.trim()) return new Set();
  return new Set(
    raw
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
}

function parseIpv4(ip) {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => {
    if (!/^\d+$/.test(p)) return NaN;
    return Number(p);
  });
  if (nums.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return null;
  return nums;
}

function isBlockedIpv4(ip) {
  const n = parseIpv4(ip);
  if (!n) return true;
  const [a, b, c] = n;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // 192.0.0.0/24, 192.0.2.0/24
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (benchmark)
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 (TEST-NET-2)
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 (TEST-NET-3)
  if (a >= 224) return true; // multicast & reserved (224.0.0.0/4, 240.0.0.0/4)
  return false;
}

function expandIpv6(raw) {
  const withoutZone = raw.split("%")[0].toLowerCase();
  // Handle IPv4-embedded IPv6 suffix (e.g. ::ffff:127.0.0.1)
  let normalized = withoutZone;
  const lastColon = normalized.lastIndexOf(":");
  if (lastColon !== -1 && normalized.slice(lastColon + 1).includes(".")) {
    const v4 = parseIpv4(normalized.slice(lastColon + 1));
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    normalized = `${normalized.slice(0, lastColon)}:${hi}:${lo}`;
  }
  const halves = normalized.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":").filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 && missing !== 0) return null;
  if (halves.length === 2 && missing < 1) return null;
  const groups = [...left, ...Array(Math.max(0, missing)).fill("0"), ...right];
  if (groups.length !== 8) return null;
  const words = groups.map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN));
  if (words.some((w) => Number.isNaN(w))) return null;
  return words;
}

function isBlockedIpv6(ip) {
  const words = expandIpv6(ip);
  if (!words) return true;
  // :: (unspecified) or ::1 (loopback)
  const firstSevenZero = words.slice(0, 7).every((w) => w === 0);
  if (firstSevenZero && (words[7] === 0 || words[7] === 1)) return true;
  // IPv4-mapped ::ffff:0:0/96
  if (
    words[0] === 0 &&
    words[1] === 0 &&
    words[2] === 0 &&
    words[3] === 0 &&
    words[4] === 0 &&
    words[5] === 0xffff
  ) {
    const v4 = `${words[6] >> 8}.${words[6] & 0xff}.${words[7] >> 8}.${words[7] & 0xff}`;
    return isBlockedIpv4(v4);
  }
  // NAT64 well-known prefix 64:ff9b::/96 -> embedded IPv4
  if (
    words[0] === 0x0064 &&
    words[1] === 0xff9b &&
    words[2] === 0 &&
    words[3] === 0 &&
    words[4] === 0 &&
    words[5] === 0
  ) {
    const v4 = `${words[6] >> 8}.${words[6] & 0xff}.${words[7] >> 8}.${words[7] & 0xff}`;
    return isBlockedIpv4(v4);
  }
  // fc00::/7 (Unique Local Address)
  if ((words[0] & 0xfe00) === 0xfc00) return true;
  // fe80::/10 (Link-Local)
  if ((words[0] & 0xffc0) === 0xfe80) return true;
  // ff00::/8 (Multicast)
  if ((words[0] & 0xff00) === 0xff00) return true;
  // 100::/64 (Discard-Only)
  if (words[0] === 0x0100 && words[1] === 0 && words[2] === 0 && words[3] === 0) return true;
  // 2001:db8::/32 (Documentation)
  if (words[0] === 0x2001 && words[1] === 0x0db8) return true;
  return false;
}

function isBlockedIp(ip) {
  const family = net.isIP(ip);
  if (family === 4) return isBlockedIpv4(ip);
  if (family === 6) return isBlockedIpv6(ip);
  return true;
}

function stripIpv6Brackets(hostname) {
  if (hostname.startsWith("[") && hostname.endsWith("]")) {
    return hostname.slice(1, -1);
  }
  return hostname;
}

/**
 * Validates destination URL syntax, protocol, hostname, and ALL DNS-resolved IPs.
 * Returns { ok, parsed, resolvedIp, family, pinnedFetchUrl, hostHeader } or { ok: false, error }.
 */
async function validateDestinationUrl(rawUrl) {
  let parsed;
  try {
    parsed = new globalThis.URL(rawUrl);
  } catch {
    return { ok: false, error: "Malformed URL" };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: `Unsupported protocol: ${parsed.protocol}` };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "Credentials in URL are not allowed" };
  }

  const hostLower = stripIpv6Brackets(parsed.hostname.toLowerCase());
  const allowedTestHosts = getAllowedTestHosts();
  const isAllowlistedTestHost = allowedTestHosts.has(hostLower);

  if (!isAllowlistedTestHost) {
    if (
      BLOCKED_EXACT_HOSTS.has(hostLower) ||
      hostLower.endsWith(".localhost") ||
      hostLower.endsWith(".local") ||
      hostLower.endsWith(".internal")
    ) {
      return { ok: false, error: `Blocked local or internal host: ${hostLower}` };
    }
  }

  const ipFamily = net.isIP(hostLower);
  let addresses;
  if (ipFamily !== 0) {
    addresses = [{ address: hostLower, family: ipFamily }];
  } else {
    try {
      addresses = await dns.lookup(hostLower, { all: true, verbatim: true });
    } catch (err) {
      return {
        ok: false,
        error: `DNS lookup failed for ${hostLower}: ${err?.code || err?.message || "unknown"}`,
      };
    }
  }

  if (!Array.isArray(addresses) || addresses.length === 0) {
    return { ok: false, error: `No IP addresses resolved for ${hostLower}` };
  }

  if (!isAllowlistedTestHost) {
    for (const entry of addresses) {
      if (isBlockedIp(entry.address)) {
        return {
          ok: false,
          error: `Blocked private or reserved destination IP (${entry.address})`,
        };
      }
    }
  }

  const primary = addresses[0];
  let pinnedFetchUrl = parsed.toString();
  let hostHeader = undefined;
  // For plain HTTP, connect directly to the validated IP with explicit Host header
  // so DNS rebinding between lookup and connect cannot reach an internal IP.
  if (parsed.protocol === "http:" && ipFamily === 0) {
    const pinned = new globalThis.URL(parsed.toString());
    pinned.hostname = primary.family === 6 ? `[${primary.address}]` : primary.address;
    pinnedFetchUrl = pinned.toString();
    hostHeader = parsed.host;
  }

  return {
    ok: true,
    parsed,
    resolvedIp: primary.address,
    family: primary.family,
    pinnedFetchUrl,
    hostHeader,
  };
}

/**
 * Performs a single non-redirecting fetch against a validated public destination.
 */
async function safeFetchHop(rawUrl, options = {}) {
  const check = await validateDestinationUrl(rawUrl);
  if (!check.ok) {
    return { ok: false, error: check.error };
  }
  const headers = { ...(options.headers || {}) };
  if (check.hostHeader) {
    headers.Host = check.hostHeader;
  }
  const res = await fetch(check.pinnedFetchUrl, {
    ...options,
    redirect: "manual",
    headers,
  });
  return { ok: true, response: res, check };
}

module.exports = {
  isBlockedIp,
  isBlockedIpv4,
  isBlockedIpv6,
  validateDestinationUrl,
  safeFetchHop,
};
