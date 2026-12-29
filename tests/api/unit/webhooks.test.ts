import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { LookupAddress } from "node:dns";
import type http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  assertPublicWebhookUrl,
  isNonPublicWebhookAddress,
  pinnedLookup,
  postPinnedWebhook,
  resolvePublicWebhookUrl,
  type WebhookAddress,
} from "@api/modules/webhooks/service";

const ipv4 = (...octets: number[]) => octets.join(".");
const PUBLIC_IP = ipv4(93, 184, 216, 34);
const METADATA_IP = ipv4(169, 254, 169, 254);
const PUBLIC_V4: WebhookAddress = { address: PUBLIC_IP, family: 4 };
const PRIVATE_V4: WebhookAddress = { address: "127.0.0.1", family: 4 };

function lookupAll(
  lookup: ReturnType<typeof pinnedLookup>,
  family?: number,
): Promise<LookupAddress[]> {
  return new Promise((resolve, reject) => {
    lookup("hooks.example.com", { all: true, family }, (error, address) =>
      error ? reject(error) : resolve(address as LookupAddress[]),
    );
  });
}

describe("webhook URL validation", () => {
  it("rejects private, loopback, link-local and metadata addresses", async () => {
    const blocked = [
      "https://127.0.0.1/hook",
      "https://10.0.0.5/hook",
      "https://172.16.0.5/hook",
      "https://192.168.1.5/hook",
      `https://${METADATA_IP}/latest/meta-data`,
      "https://100.64.0.5/hook",
      "https://0.0.0.0/hook",
      "https://[::1]/hook",
      "https://[::]/hook",
      "https://[fe80::1]/hook",
      "https://[fd00::1]/hook",
      "https://[::ffff:127.0.0.1]/hook",
      "https://[64:ff9b::a9fe:a9fe]/hook",
      "https://localhost/hook",
      "https://hooks.localhost/hook",
      "https://hooks.local/hook",
      "https://hooks.internal/hook",
      "https://intranet/hook",
      "http://hooks.example.com/hook",
      "https://user:pass@hooks.example.com/hook",
    ];
    for (const raw of blocked)
      await expect(assertPublicWebhookUrl(raw)).rejects.toThrow();
  });

  it("classifies non-public ranges and accepts public ones", () => {
    for (const ip of [
      "8.8.8.8",
      PUBLIC_IP,
      "2606:4700:4700::1111",
      "2001:4860:4860::8888",
    ])
      expect(isNonPublicWebhookAddress(ip), ip).toBe(false);
    for (const ip of [
      "192.0.2.1",
      ipv4(198, 51, 100, 1),
      "203.0.113.1",
      "198.18.0.1",
      "224.0.0.1",
      ipv4(255, 255, 255, 255),
      "2001:db8::1",
      "2001::1",
      "2002:7f00:1::1",
      "ff02::1",
      "not-an-ip",
    ])
      expect(isNonPublicWebhookAddress(ip), ip).toBe(true);
  });

  it("rejects a host whose DNS answer mixes public and private", async () => {
    await expect(
      resolvePublicWebhookUrl("https://hooks.example.com/hook", async () => [
        PUBLIC_V4,
        PRIVATE_V4,
      ]),
    ).rejects.toThrow("Webhook URL is not allowed");
    await expect(
      resolvePublicWebhookUrl("https://hooks.example.com/hook", async () => [
        { address: METADATA_IP, family: 4 },
      ]),
    ).rejects.toThrow("Webhook URL is not allowed");
    await expect(
      resolvePublicWebhookUrl("https://hooks.example.com/hook", async () => []),
    ).rejects.toThrow("Webhook URL is not allowed");
  });

  it("accepts a public IP literal without resolving", async () => {
    let calls = 0;
    const target = await resolvePublicWebhookUrl(
      `https://${PUBLIC_IP}/hook`,
      async () => {
        calls += 1;
        return [PRIVATE_V4];
      },
    );
    expect(calls).toBe(0);
    expect(target.addresses).toEqual([PUBLIC_V4]);
  });
});

describe("DNS rebinding resistance", () => {
  it("resolves once and pins the lookup to the validated address", async () => {
    let calls = 0;
    // First (validation) answer is public; any later resolution —
    // the rebinding attempt — would return loopback.
    const resolver = async (): Promise<WebhookAddress[]> => {
      calls += 1;
      return calls === 1 ? [PUBLIC_V4] : [PRIVATE_V4];
    };
    const target = await resolvePublicWebhookUrl(
      "https://hooks.example.com/hook",
      resolver,
    );
    expect(calls).toBe(1);
    expect(target.addresses).toEqual([PUBLIC_V4]);

    // The connection-time lookup is the pinned one: however often
    // the HTTP stack asks, it only ever yields the validated public
    // address and never triggers a second resolution.
    const lookup = pinnedLookup(target.addresses);
    await expect(lookupAll(lookup)).resolves.toEqual([
      { address: PUBLIC_V4.address, family: 4 },
    ]);
    await expect(lookupAll(lookup, 4)).resolves.toEqual([
      { address: PUBLIC_V4.address, family: 4 },
    ]);
    const single = await new Promise<{ address: string; family?: number }>(
      (resolve, reject) => {
        lookup("hooks.example.com", {}, (error, address, family) =>
          error
            ? reject(error)
            : resolve({ address: address as string, family }),
        );
      },
    );
    expect(single).toEqual({ address: PUBLIC_V4.address, family: 4 });
    await expect(lookupAll(lookup, 6)).rejects.toThrow();
    expect(calls).toBe(1);
  });
});

describe("pinned delivery over TLS", () => {
  let dir: string;
  let ca: string;
  let key: string;
  let cert: string;

  beforeAll(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "flowboard-webhook-test-"));
    execFileSync("openssl", [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-keyout",
      path.join(dir, "key.pem"),
      "-out",
      path.join(dir, "cert.pem"),
      "-days",
      "2",
      "-nodes",
      "-subj",
      "/CN=hooks.example.test",
      "-addext",
      "subjectAltName=DNS:hooks.example.test,IP:127.0.0.1",
      "-addext",
      "basicConstraints=critical,CA:TRUE",
    ]);
    key = readFileSync(path.join(dir, "key.pem"), "utf8");
    cert = readFileSync(path.join(dir, "cert.pem"), "utf8");
    ca = cert;
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  async function startServer(
    handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
  ) {
    const seen: { host?: string; sni?: string; url?: string; body: string }[] =
      [];
    const server = https.createServer({ key, cert }, (req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        seen.push({
          host: req.headers.host,
          sni: (req.socket as { servername?: string }).servername,
          url: req.url,
          body: Buffer.concat(chunks).toString("utf8"),
        });
        handler(req, res);
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const port = (server.address() as net.AddressInfo).port;
    return {
      port,
      seen,
      close: () =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    };
  }

  // The transport is exercised against a loopback server by pinning
  // the target manually; the public-address policy itself is proven
  // by the validation tests above. The hostname deliberately does
  // not resolve anywhere: only the pinned IP can be connected to.
  function loopbackTarget(port: number) {
    return {
      url: new URL(`https://hooks.example.test:${port}/hook?x=1`),
      addresses: [{ address: "127.0.0.1", family: 4 as const }],
    };
  }

  it("connects to the pinned IP with hostname SNI and Host", async () => {
    const server = await startServer((_req, res) => {
      res.writeHead(204);
      res.end();
    });
    try {
      const { status } = await postPinnedWebhook(
        loopbackTarget(server.port),
        JSON.stringify({ event: "card.created" }),
        { "content-type": "application/json" },
        { ca },
      );
      expect(status).toBe(204);
      expect(server.seen).toHaveLength(1);
      expect(server.seen[0]?.host).toBe(`hooks.example.test:${server.port}`);
      expect(server.seen[0]?.sni).toBe("hooks.example.test");
      expect(server.seen[0]?.url).toBe("/hook?x=1");
      expect(server.seen[0]?.body).toContain("card.created");
    } finally {
      await server.close();
    }
  });

  it("never follows redirects", async () => {
    const server = await startServer((_req, res) => {
      res.writeHead(302, { location: "https://127.0.0.1/admin" });
      res.end();
    });
    try {
      const { status } = await postPinnedWebhook(
        loopbackTarget(server.port),
        "{}",
        { "content-type": "application/json" },
        { ca },
      );
      expect(status).toBe(302);
      expect(server.seen).toHaveLength(1);
    } finally {
      await server.close();
    }
  });

  it("verifies TLS against the hostname and rejects an untrusted CA", async () => {
    const server = await startServer((_req, res) => {
      res.writeHead(200);
      res.end();
    });
    try {
      // No test CA: the self-signed server certificate must fail
      // verification instead of being accepted.
      await expect(
        postPinnedWebhook(loopbackTarget(server.port), "{}", {
          "content-type": "application/json",
        }),
      ).rejects.toThrow(/certificate|self.signed|unable/i);
      expect(server.seen).toHaveLength(0);
    } finally {
      await server.close();
    }
  });

  it("times out instead of hanging on a slow endpoint", async () => {
    const server = await startServer((_req, res) => {
      setTimeout(() => {
        res.writeHead(200);
        res.end();
      }, 2_000).unref();
    });
    try {
      await expect(
        postPinnedWebhook(
          loopbackTarget(server.port),
          "{}",
          { "content-type": "application/json" },
          { ca, timeoutMs: 200 },
        ),
      ).rejects.toThrow(/timed out/);
    } finally {
      await server.close();
    }
  });
});
