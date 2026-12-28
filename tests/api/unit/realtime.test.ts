import { describe, expect, it } from "vitest";
import { loadConfig } from "@api/platform/config";
import { RealtimeHub } from "@api/platform/realtime/hub";

const silentLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

describe("RealtimeHub without Redis", () => {
  it("runs in single-instance memory mode", async () => {
    const hub = new RealtimeHub(loadConfig({}), silentLogger);
    await hub.start();
    expect(hub.status()).toMatchObject({ mode: "memory", redis: "disabled" });
    await hub.close();
  });

  it("degrades to memory when Redis is unreachable at startup", async () => {
    const hub = new RealtimeHub(
      loadConfig({ REDIS_URL: "redis://localhost:6399" }),
      silentLogger,
    );
    await hub.start();
    expect(hub.status()).toMatchObject({ mode: "memory", redis: "degraded" });
    await hub.close();
  });

  it("fails startup when Redis is required but unreachable", async () => {
    const hub = new RealtimeHub(
      loadConfig({
        REDIS_URL: "redis://localhost:6399",
        REDIS_REQUIRED: "true",
      }),
      silentLogger,
    );
    await expect(hub.start()).rejects.toThrow();
    await hub.close();
  });

  it("expires presence for sockets that stop answering", async () => {
    const hub = new RealtimeHub(loadConfig({}), silentLogger, {
      presenceTtlMs: 50,
      heartbeatMs: 20,
    });
    await hub.start();
    const boardId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const userId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    let alive = true;
    await hub.join({
      boardId,
      userId,
      displayName: "Ghost",
      socket: {
        send: () => undefined,
        close: () => undefined,
        ping: () => {
          if (!alive) throw new Error("dead socket");
        },
        on: () => undefined,
      },
    });
    expect(await hub.presenceSnapshot(boardId)).toHaveLength(1);
    alive = false;
    await new Promise((resolve) => setTimeout(resolve, 90));
    expect(await hub.presenceSnapshot(boardId)).toHaveLength(0);
    await hub.close();
  });
});
