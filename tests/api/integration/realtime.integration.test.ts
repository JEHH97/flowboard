import { afterAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "@api/app";
import { loadConfig } from "@api/platform/config";
import { db } from "@api/platform/db/index";
import { memberships } from "@api/platform/db/schema";
import { RealtimeHub } from "@api/platform/realtime/hub";

const databaseReady = Boolean(process.env.DATABASE_URL);
const redisUrl = process.env.REDIS_TEST_URL;
const suite = databaseReady ? describe : describe.skip;
const redisSuite = databaseReady && redisUrl ? describe : describe.skip;

const silentLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

interface Instance {
  app: FastifyInstance;
  hub: RealtimeHub;
  port: number;
}

const instances: Instance[] = [];

async function startInstance(
  redis: string | undefined,
  options: { presenceTtlMs?: number; heartbeatMs?: number } = {},
): Promise<Instance> {
  const config = loadConfig({
    DATABASE_URL: process.env.DATABASE_URL,
    WEB_ORIGIN: "http://localhost:3000",
    ...(redis ? { REDIS_URL: redis } : {}),
  });
  const hub = new RealtimeHub(config, silentLogger, options);
  const app = await buildApp({ config, realtimeHub: hub });
  await app.listen({ port: 0, host: "127.0.0.1" });
  const address = app.server.address();
  if (!address || typeof address === "string")
    throw new Error("API instance did not bind a port");
  const instance = { app, hub, port: address.port };
  instances.push(instance);
  return instance;
}

afterAll(async () => {
  for (const instance of instances.reverse()) await instance.app.close();
});

function cookieHeader(headers: Record<string, unknown>): string {
  const raw = headers["set-cookie"];
  return (Array.isArray(raw) ? raw : raw ? [raw] : [])
    .map((value) => String(value).split(";")[0])
    .join("; ");
}

async function register(app: FastifyInstance, displayName: string) {
  const email = `realtime-${crypto.randomUUID()}@example.com`;
  const response = await app.inject({
    method: "POST",
    url: "/auth/register",
    payload: { email, password: "realtime-test-password", displayName },
  });
  expect(response.statusCode).toBe(201);
  return {
    id: (response.json() as { id: string }).id,
    cookie: cookieHeader(response.headers),
  };
}

async function createBoard(app: FastifyInstance, cookie: string) {
  const response = await app.inject({
    method: "POST",
    url: "/boards",
    headers: { cookie },
    payload: { name: "Realtime board" },
  });
  expect(response.statusCode).toBe(201);
  return (response.json() as { id: string }).id;
}

async function liveTicket(
  app: FastifyInstance,
  cookie: string,
  boardId: string,
): Promise<string> {
  const response = await app.inject({
    method: "POST",
    url: `/boards/${boardId}/live-ticket`,
    headers: { cookie },
    payload: {},
  });
  expect(response.statusCode).toBe(200);
  return (response.json() as { ticket: string }).ticket;
}

interface CollectedSocket {
  socket: WebSocket;
  messages: Array<Record<string, unknown>>;
  waitFor: (
    predicate: (message: Record<string, unknown>) => boolean,
    timeoutMs?: number,
  ) => Promise<Record<string, unknown>>;
  closed: Promise<void>;
}

function connect(
  port: number,
  boardId: string,
  ticket: string,
): CollectedSocket {
  const socket = new WebSocket(
    `ws://127.0.0.1:${port}/boards/${boardId}/live?ticket=${encodeURIComponent(ticket)}`,
  );
  const messages: Array<Record<string, unknown>> = [];
  const waiters: Array<{
    predicate: (message: Record<string, unknown>) => boolean;
    resolve: (message: Record<string, unknown>) => void;
  }> = [];
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data)) as Record<string, unknown>;
    messages.push(message);
    for (const waiter of [...waiters]) {
      if (waiter.predicate(message)) {
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.resolve(message);
      }
    }
  });
  const closed = new Promise<void>((resolve) => {
    socket.addEventListener("close", () => resolve());
    socket.addEventListener("error", () => resolve());
  });
  return {
    socket,
    messages,
    closed,
    waitFor: (predicate, timeoutMs = 5000) => {
      const existing = messages.find(predicate);
      if (existing) return Promise.resolve(existing);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("Timed out waiting for realtime message")),
          timeoutMs,
        );
        waiters.push({
          predicate,
          resolve: (message) => {
            clearTimeout(timer);
            resolve(message);
          },
        });
      });
    },
  };
}

suite("realtime fallback without Redis (two instances)", () => {
  it("keeps tickets single-use across instances and sequences snapshots", async () => {
    const a = await startInstance(undefined);
    const b = await startInstance(undefined);
    expect(a.hub.status().mode).toBe("memory");
    const owner = await register(a.app, "Owner");
    const boardId = await createBoard(a.app, owner.cookie);

    const snapshot = await b.app.inject({
      method: "GET",
      url: `/boards/${boardId}`,
      headers: { cookie: owner.cookie },
    });
    // Phase 3e: board.created took seq 1 at creation time.
    expect(snapshot.json()).toMatchObject({ realtimeSeq: 1 });

    // Ticket issued by A, consumed on B.
    const ticket = await liveTicket(a.app, owner.cookie, boardId);
    const socketB = connect(b.port, boardId, ticket);
    const hello = await socketB.waitFor(
      (message) => message.type === "sync.hello",
    );
    expect(hello).toMatchObject({ v: 2, boardId, seq: 1 });

    // Mutation on B is sequenced and delivered locally on B.
    const column = await b.app.inject({
      method: "POST",
      url: `/boards/${boardId}/columns`,
      headers: { cookie: owner.cookie },
      payload: { name: "Review" },
    });
    expect(column.statusCode).toBe(201);
    const event = await socketB.waitFor(
      (message) => message.type === "column.created",
    );
    expect(event).toMatchObject({ v: 2, boardId, seq: 2 });
    // Phase 3a: the activity entry follows as the next sequenced event.
    const activityEvent = await socketB.waitFor(
      (message) => message.type === "activity.created",
    );
    expect(activityEvent).toMatchObject({
      v: 2,
      boardId,
      seq: 3,
      activity: { action: "column.created", seq: 3 },
    });
    socketB.socket.close();
    await socketB.closed;

    // Replay on A (another instance) and on B both lose.
    for (const instance of [a, b]) {
      const replay = connect(instance.port, boardId, ticket);
      await replay.closed;
      expect(
        replay.messages.some((message) => message.type === "sync.hello"),
      ).toBe(false);
    }

    const after = await a.app.inject({
      method: "GET",
      url: `/boards/${boardId}`,
      headers: { cookie: owner.cookie },
    });
    expect(after.json()).toMatchObject({ realtimeSeq: 3 });
  }, 30000);
});

redisSuite("realtime with Redis (two instances)", () => {
  it("fans out events and presence across instances", async () => {
    const a = await startInstance(redisUrl);
    const b = await startInstance(redisUrl);
    expect(a.hub.status()).toMatchObject({ mode: "redis", redis: "connected" });
    expect(b.hub.status()).toMatchObject({ mode: "redis", redis: "connected" });

    const owner = await register(a.app, "Owner");
    const guest = await register(b.app, "Guest");
    const boardId = await createBoard(a.app, owner.cookie);
    await db
      .insert(memberships)
      .values({ userId: guest.id, boardId, role: "editor" });

    const ownerSocket = connect(
      a.port,
      boardId,
      await liveTicket(a.app, owner.cookie, boardId),
    );
    await ownerSocket.waitFor((message) => message.type === "sync.hello");

    const guestTicket = await liveTicket(b.app, guest.cookie, boardId);
    const guestSocket = connect(b.port, boardId, guestTicket);
    await guestSocket.waitFor((message) => message.type === "sync.hello");

    // Presence from B is visible on A.
    const presence = await ownerSocket.waitFor(
      (message) =>
        message.type === "presence.snapshot" &&
        Array.isArray(message.users) &&
        message.users.length === 2,
    );
    expect(presence.users).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ displayName: "Owner" }),
        expect.objectContaining({ displayName: "Guest" }),
      ]),
    );

    // Mutation through B reaches the socket on A, sequenced.
    const column = await b.app.inject({
      method: "POST",
      url: `/boards/${boardId}/columns`,
      headers: { cookie: guest.cookie },
      payload: { name: "Cross-instance" },
    });
    expect(column.statusCode).toBe(201);
    const event = await ownerSocket.waitFor(
      (message) => message.type === "column.created",
    );
    expect(event).toMatchObject({ v: 2, boardId, seq: 2, actorId: guest.id });
    const crossActivity = await ownerSocket.waitFor(
      (message) => message.type === "activity.created",
    );
    expect(crossActivity).toMatchObject({ seq: 3 });

    // And the reverse direction: mutation through A reaches B.
    const card = await a.app.inject({
      method: "POST",
      url: `/boards/${boardId}/cards`,
      headers: { cookie: owner.cookie },
      payload: {
        title: "Hello from A",
        columnId: (column.json() as { id: string }).id,
        labels: [],
      },
    });
    expect(card.statusCode).toBe(201);
    const cardEvent = await guestSocket.waitFor(
      (message) => message.type === "card.created",
    );
    expect(cardEvent).toMatchObject({ v: 2, boardId, seq: 4 });

    // Ticket consumed on B cannot replay on A.
    guestSocket.socket.close();
    await guestSocket.closed;
    const replay = connect(a.port, boardId, guestTicket);
    await replay.closed;
    expect(
      replay.messages.some((message) => message.type === "sync.hello"),
    ).toBe(false);

    // Guest leaving removes presence on A.
    await ownerSocket.waitFor(
      (message) =>
        message.type === "presence.snapshot" &&
        Array.isArray(message.users) &&
        message.users.length === 1,
    );
    ownerSocket.socket.close();
    await ownerSocket.closed;
  }, 30000);

  it("expires presence left behind by a crashed instance", async () => {
    const crashed = await startInstance(redisUrl, {
      presenceTtlMs: 300,
      heartbeatMs: 100,
    });
    const survivor = await startInstance(redisUrl, {
      presenceTtlMs: 300,
      heartbeatMs: 100,
    });
    const owner = await register(survivor.app, "Survivor");
    const boardId = await createBoard(survivor.app, owner.cookie);

    const boardIdForPresence = boardId;
    await crashed.hub.join({
      boardId: boardIdForPresence,
      userId: owner.id,
      displayName: "Crashed instance viewer",
      socket: {
        send: () => undefined,
        close: () => undefined,
        ping: () => undefined,
        on: () => undefined,
      },
    });
    expect(
      await survivor.hub.presenceSnapshot(boardIdForPresence),
    ).toHaveLength(1);

    // Simulate a crash: heartbeats stop without a presence remove.
    await crashed.hub.close();
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(
      await survivor.hub.presenceSnapshot(boardIdForPresence),
    ).toHaveLength(0);
  }, 30000);

  it("closes live sockets when the auth session is revoked", async () => {
    const instance = await startInstance(undefined, { heartbeatMs: 100 });
    const owner = await register(instance.app, "Revoked Owner");
    const boardId = await createBoard(instance.app, owner.cookie);
    const ticket = await liveTicket(instance.app, owner.cookie, boardId);
    const live = connect(instance.port, boardId, ticket);
    await live.waitFor((message) => message.type === "sync.hello");
    const logout = await instance.app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: { cookie: owner.cookie },
      payload: {},
    });
    expect(logout.statusCode).toBe(200);
    await Promise.race([
      live.closed,
      new Promise((_, reject) =>
        setTimeout(
          () => reject(new Error("socket survived session revocation")),
          5000,
        ),
      ),
    ]);
  }, 30000);
});
