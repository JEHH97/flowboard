import { describe, expect, it } from "vitest";
import type { FastifyRequest } from "fastify";
import { loadConfig } from "@api/platform/config";
import { requestClientIp } from "@api/platform/client-ip";
import {
  isDemoEmail,
  isReservedDemoDomainEmail,
} from "@api/platform/demo-account";
import { parsePageLimit } from "@api/platform/http/helpers";
import { terminalJobPayload } from "@api/platform/jobs";
import { RealtimeHub } from "@api/platform/realtime/hub";
import {
  assertPublicWebhookUrl,
  signWebhookPayload,
  WEBHOOK_URL_NOT_ALLOWED,
} from "@api/modules/webhooks/service";

const silentLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

function fakeRequest(input: {
  peer: string;
  headers?: Record<string, string>;
}): FastifyRequest {
  return {
    socket: { remoteAddress: input.peer },
    ip: input.peer,
    headers: input.headers ?? {},
  } as unknown as FastifyRequest;
}

describe("client IP resolution for rate limits", () => {
  it("uses the internal header only from a private/loopback peer", () => {
    const config = loadConfig({});
    expect(
      requestClientIp(
        fakeRequest({
          peer: "172.18.0.5",
          headers: { "x-flowboard-client-ip": "192.0.2.9" },
        }),
        config,
      ),
    ).toBe("192.0.2.9");
    // Direct public peer: spoofed internal header and XFF ignored.
    expect(
      requestClientIp(
        fakeRequest({
          peer: "198.51.100.7",
          headers: {
            "x-flowboard-client-ip": "192.0.2.9",
            "x-forwarded-for": "192.0.2.9",
          },
        }),
        config,
      ),
    ).toBe("198.51.100.7");
  });

  it("ignores XFF unless TRUST_PROXY, then takes only the appended entry", () => {
    const headers = { "x-forwarded-for": "192.0.2.1, 198.51.100.2" };
    expect(
      requestClientIp(
        fakeRequest({ peer: "127.0.0.1", headers }),
        loadConfig({}),
      ),
    ).toBe("127.0.0.1");
    expect(
      requestClientIp(
        fakeRequest({ peer: "127.0.0.1", headers }),
        loadConfig({ TRUST_PROXY: "true" }),
      ),
    ).toBe("198.51.100.2");
  });
});

describe("demo identity domains", () => {
  it("treats showcase teammates as demo and reserves the domain", () => {
    expect(isDemoEmail("maya.chen@demo.flowboard.dev")).toBe(true);
    expect(isDemoEmail("demo@flowboard.dev")).toBe(true);
    expect(isDemoEmail("someone@example.com")).toBe(false);
    expect(isReservedDemoDomainEmail("anyone@flowboard.dev")).toBe(true);
    expect(isReservedDemoDomainEmail("anyone@sub.flowboard.dev")).toBe(true);
    expect(isReservedDemoDomainEmail("anyone@example.com")).toBe(false);
  });
});

describe("pagination limits", () => {
  it("rejects NaN, fractional and out-of-range limits", () => {
    expect(parsePageLimit(undefined, 30, 100)).toBe(30);
    expect(parsePageLimit("25", 30, 100)).toBe(25);
    for (const bad of ["abc", "1.5", "0", "101", "-3", ""])
      expect(() => parsePageLimit(bad, 30, 100)).toThrow();
  });
});

describe("webhook URL oracle and signing", () => {
  it("answers one generic error for every rejection", async () => {
    for (const raw of [
      "http://example.com/hook",
      "https://127.0.0.1/hook",
      "https://localhost/hook",
      "not a url",
    ])
      await expect(assertPublicWebhookUrl(raw)).rejects.toThrow(
        WEBHOOK_URL_NOT_ALLOWED,
      );
    await expect(
      assertPublicWebhookUrl("https://hooks.example.com/hook", async () => {
        throw new Error("getaddrinfo ENOTFOUND hooks.example.com");
      }),
    ).rejects.toThrow(WEBHOOK_URL_NOT_ALLOWED);
  });

  it("signs timestamp.body", () => {
    const signature = signWebhookPayload("secret", "1000", "{}");
    expect(signature).toMatch(/^[0-9a-f]{64}$/);
    expect(signWebhookPayload("secret", "1001", "{}")).not.toBe(signature);
  });
});

describe("job payload redaction", () => {
  it("redacts webhook payloads at terminal state", () => {
    expect(
      terminalJobPayload("webhook.deliver", { payload: { title: "x" } }),
    ).toEqual({ redacted: true });
  });
});

describe("realtime socket caps and revalidation", () => {
  const socket = () => ({
    send: () => undefined,
    close: () => undefined,
    ping: () => undefined,
    on: () => undefined,
  });

  it("caps sockets per user per board", async () => {
    const hub = new RealtimeHub(loadConfig({}), silentLogger, {
      maxSocketsPerUserBoard: 2,
    });
    await hub.start();
    const boardId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const userId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    await hub.join({ boardId, userId, displayName: "A", socket: socket() });
    await hub.join({ boardId, userId, displayName: "A", socket: socket() });
    await expect(
      hub.join({ boardId, userId, displayName: "A", socket: socket() }),
    ).rejects.toThrow("socket limit");
    await hub.close();
  });

  it("closes sockets whose session no longer validates", async () => {
    let authorized = true;
    let closed = false;
    const hub = new RealtimeHub(loadConfig({}), silentLogger, {
      heartbeatMs: 20,
      revalidateConnection: async () => authorized,
    });
    await hub.start();
    const boardId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    await hub.join({
      boardId,
      userId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      displayName: "A",
      sessionId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      socket: {
        send: () => undefined,
        close: () => {
          closed = true;
        },
        ping: () => undefined,
        on: () => undefined,
      },
    });
    authorized = false;
    await new Promise((resolve) => setTimeout(resolve, 90));
    expect(closed).toBe(true);
    expect(await hub.presenceSnapshot(boardId)).toHaveLength(0);
    await hub.close();
  });
});
