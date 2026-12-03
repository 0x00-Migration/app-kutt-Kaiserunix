import { describe, test, expect } from "bun:test";
const safeFetch = require("../acde-backend/safe-fetch");

describe("Kutt shared SSRF destination guard (safe-fetch.js)", () => {
  test("blocks loopback, private RFC1918, CGNAT, link-local/metadata, IPv6 ULA/mapped, and bad protocols by default", async () => {
    delete process.env.KUTT_ALLOW_TEST_HOSTS;
    const blockedUrls = [
      "http://127.0.0.1:8080/admin",
      "http://127.0.0.2:3000/alpha",
      "http://localhost/secret",
      "http://sub.localhost/secret",
      "http://acde.local/api/links",
      "http://169.254.169.254/latest/meta-data/",
      "http://metadata.google.internal/computeMetadata/v1/",
      "http://10.0.0.1/internal",
      "http://172.16.5.10/internal",
      "http://192.168.1.1/router",
      "http://100.64.0.1/cgnat",
      "http://[::1]:8080/",
      "http://[::ffff:127.0.0.1]/",
      "http://[::ffff:169.254.169.254]/",
      "http://[fd00::1]/",
      "http://[fe80::1]/",
      "file:///etc/passwd",
      "http://user:pass@93.184.216.34/",
    ];

    for (const url of blockedUrls) {
      const res = await safeFetch.validateDestinationUrl(url);
      expect(res.ok).toBe(false);
    }
  });

  test("allows explicit public IP literals and enforces per-hop SSRF blocking on redirects", async () => {
    delete process.env.KUTT_ALLOW_TEST_HOSTS;
    const pub = await safeFetch.validateDestinationUrl("https://93.184.216.34/");
    expect(pub.ok).toBe(true);

    // Start local target server on 127.0.0.2 and verify:
    // 1) Blocked without explicit allowlist
    // 2) With explicit KUTT_ALLOW_TEST_HOSTS=127.0.0.2, 200 succeeds while redirect to 127.0.0.1 is STILL blocked
    const server = Bun.serve({
      hostname: "127.0.0.2",
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/hop-to-loopback") {
          return Response.redirect("http://127.0.0.1:9/secret", 302);
        }
        return new Response("<html><head><title>OK</title></head><body>Hello</body></html>", {
          headers: { "Content-Type": "text/html" },
        });
      },
    });

    try {
      const blockedByDefault = await safeFetch.safeFetchHop(`http://127.0.0.2:${server.port}/ok`);
      expect(blockedByDefault.ok).toBe(false);

      process.env.KUTT_ALLOW_TEST_HOSTS = "127.0.0.2";
      const okHop = await safeFetch.safeFetchHop(`http://127.0.0.2:${server.port}/ok`);
      expect(okHop.ok).toBe(true);
      expect(okHop.response.status).toBe(200);
      await okHop.response.text();

      const redirHop = await safeFetch.safeFetchHop(`http://127.0.0.2:${server.port}/hop-to-loopback`);
      expect(redirHop.ok).toBe(true);
      expect(redirHop.response.status).toBe(302);
      const nextLoc = redirHop.response.headers.get("location")!;
      if (redirHop.response.body) await redirHop.response.body.cancel();
      const secondHop = await safeFetch.validateDestinationUrl(nextLoc);
      expect(secondHop.ok).toBe(false);
    } finally {
      delete process.env.KUTT_ALLOW_TEST_HOSTS;
      server.stop();
    }
  });
});
