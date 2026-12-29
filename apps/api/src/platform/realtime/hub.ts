import { randomUUID } from "node:crypto";
import { createClient, type RedisClientType } from "redis";
import { and, eq, gt, isNull, lt, sql } from "drizzle-orm";
import {
  boardEventSchema,
  type BoardEvent,
  type BoardMutationEvent,
  type SequencedBoardEvent,
} from "@flowboard/shared";
import type { ApiConfig } from "../config.js";
import { db, type Executor } from "../db/index.js";
import {
  boardEventLog,
  boards,
  consumedSocketTickets,
  memberships,
  refreshSessions,
  users,
} from "../db/schema.js";

export type Socket = {
  send: (message: string) => void;
  close: () => void;
  ping?: () => void;
  readyState?: number;
  on: (event: "close", listener: () => void) => void;
};

export interface RealtimeLogger {
  info: (obj: object, msg: string) => void;
  warn: (obj: object, msg: string) => void;
  error: (obj: object, msg: string) => void;
}

export interface RealtimeConnection {
  id: string;
  boardId: string;
  userId: string;
  displayName: string;
  socket: Socket;
  expiresAt: number;
  /** Auth session the socket ticket was bound to, when issued by the API. */
  sessionId?: string | null;
}

export type PresenceUser = { userId: string; displayName: string };

const boardChannel = (boardId: string) => `flowboard:board:${boardId}`;
const presenceChannel = (boardId: string) => `flowboard:presence:${boardId}`;
const USER_CHANNEL = "flowboard:user-events";
const DEFAULT_PRESENCE_TTL_MS = 45_000;
const DEFAULT_HEARTBEAT_MS = 15_000;

// Atomically drop expired presence entries for one board. Hash fields
// have no per-field TTL on widely deployed Redis versions, so expiry
// lives in a sorted set scored by deadline and is pruned with this
// script wherever a snapshot is read.
const PRUNE_PRESENCE_SCRIPT = `
local expired = redis.call('ZRANGEBYSCORE', KEYS[2], '-inf', ARGV[1])
for _, member in ipairs(expired) do
  redis.call('ZREM', KEYS[2], member)
  redis.call('HDEL', KEYS[1], member)
end
return #expired
`;

function presenceKeys(boardId: string) {
  return {
    data: `flowboard:presence:{${boardId}}:data`,
    expiry: `flowboard:presence:{${boardId}}:expiry`,
  };
}

function dedupePresence(users: PresenceUser[]): PresenceUser[] {
  const byUser = new Map<string, PresenceUser>();
  for (const user of users) {
    if (!byUser.has(user.userId))
      byUser.set(user.userId, {
        userId: user.userId,
        displayName: user.displayName.slice(0, 100),
      });
  }
  return [...byUser.values()].sort(
    (a, b) =>
      a.displayName.localeCompare(b.displayName) ||
      a.userId.localeCompare(b.userId),
  );
}

/**
 * Allocates the next per-board event sequence inside the mutation
 * transaction. The UPDATE takes the board row lock, so concurrent
 * mutations on any instance serialise here and sequence order always
 * matches commit order. Returns null when the board no longer exists.
 */
export async function allocateBoardSeq(
  executor: Executor,
  boardId: string,
  count = 1,
): Promise<number | null> {
  const [row] = await executor
    .update(boards)
    .set({ realtimeSeq: sql`${boards.realtimeSeq} + ${count}` })
    .where(eq(boards.id, boardId))
    .returning({ seq: boards.realtimeSeq });
  // With count > 1 the caller owns the whole consecutive block
  // [returned, returned + count - 1] (Phase 3a: mutation event first,
  // its activity.created event immediately after, no gaps either way).
  return row ? row.seq - count + 1 : null;
}

export function sequencedEvent(
  boardId: string,
  seq: number,
  actorId: string | null,
  mutation: BoardMutationEvent,
): SequencedBoardEvent {
  return {
    v: 2,
    boardId,
    seq,
    eventId: randomUUID(),
    occurredAt: new Date().toISOString(),
    actorId,
    ...mutation,
  } as SequencedBoardEvent;
}

/**
 * Single-use socket tickets, enforced in Postgres so a ticket issued by
 * one instance can be consumed exactly once on any instance — including
 * in the no-Redis single-instance deployment, and during a Redis outage.
 * The JWT `kind: "socket"` check stays in the live route, so a ticket
 * still never works as an access token.
 */
export async function consumeSocketTicket(input: {
  jti: string;
  boardId: string;
  userId: string;
  expiresAt: Date;
}): Promise<boolean> {
  // Opportunistic cleanup keeps the table tiny (tickets live 60s).
  await db
    .delete(consumedSocketTickets)
    .where(lt(consumedSocketTickets.expiresAt, new Date()));
  const inserted = await db
    .insert(consumedSocketTickets)
    .values({
      jti: input.jti,
      boardId: input.boardId,
      userId: input.userId,
      // Retain past JWT expiry so a replay near the boundary still loses.
      expiresAt: new Date(input.expiresAt.getTime() + 60_000),
    })
    .onConflictDoNothing()
    .returning({ jti: consumedSocketTickets.jti });
  return inserted.length > 0;
}

export interface RealtimeHubOptions {
  presenceTtlMs?: number;
  heartbeatMs?: number;
  instanceId?: string;
  maxSocketsPerUserBoard?: number;
  maxSocketsPerBoard?: number;
  /** Test seam for heartbeat revalidation. */
  revalidateConnection?: (connection: RealtimeConnection) => Promise<boolean>;
}

export const MAX_SOCKETS_PER_USER_BOARD = 10;
export const MAX_SOCKETS_PER_BOARD = 200;

/**
 * A socket may live only while its auth session is alive, the user
 * is still a board member, and a demo sandbox has not expired.
 * Checked on every heartbeat, so revocation (logout, password
 * change, refresh-token reuse, removal, demotion to non-member,
 * sandbox expiry) closes live sockets within one heartbeat instead
 * of letting them stream board events indefinitely.
 */
export async function connectionStillAuthorized(
  connection: Pick<RealtimeConnection, "boardId" | "userId" | "sessionId">,
): Promise<boolean> {
  const now = new Date();
  const [member] = await db
    .select({ role: memberships.role, demoExpiresAt: users.demoExpiresAt })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(
      and(
        eq(memberships.boardId, connection.boardId),
        eq(memberships.userId, connection.userId),
      ),
    )
    .limit(1);
  if (!member) return false;
  if (member.demoExpiresAt && member.demoExpiresAt <= now) return false;
  if (connection.sessionId) {
    const [session] = await db
      .select({ id: refreshSessions.id })
      .from(refreshSessions)
      .where(
        and(
          eq(refreshSessions.id, connection.sessionId),
          eq(refreshSessions.userId, connection.userId),
          isNull(refreshSessions.revokedAt),
          gt(refreshSessions.expiresAt, now),
        ),
      )
      .limit(1);
    if (!session) return false;
  }
  return true;
}

/**
 * Realtime fan-out and presence for one API instance.
 *
 * Without REDIS_URL everything is in-memory and single-instance, which
 * is the supported default for the one-instance demo. With REDIS_URL,
 * board events and presence snapshots fan out over Redis pub/sub and
 * presence lives in Redis with a TTL, so any number of API instances
 * can serve the same board. If Redis is unreachable at startup the hub
 * degrades to in-memory with a loud log (unless REDIS_REQUIRED=true,
 * which fails startup for deployments that must scale). A mid-run
 * Redis outage keeps local delivery working; clients on other
 * instances detect the sequence gap on the next event (or on
 * reconnect) and resync from a snapshot.
 */
export class RealtimeHub {
  readonly instanceId: string;
  private readonly config: ApiConfig;
  private readonly logger: RealtimeLogger;
  private readonly presenceTtlMs: number;
  private readonly heartbeatMs: number;
  private readonly maxSocketsPerUserBoard: number;
  private readonly maxSocketsPerBoard: number;
  private readonly revalidateConnection:
    ((connection: RealtimeConnection) => Promise<boolean>) | undefined;
  private readonly rooms = new Map<string, Set<RealtimeConnection>>();
  private publisher: RedisClientType | undefined;
  private subscriber: RedisClientType | undefined;
  private redisReady = false;
  private degraded = false;
  private heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  private closed = false;

  constructor(
    config: ApiConfig,
    logger: RealtimeLogger,
    options: RealtimeHubOptions = {},
  ) {
    this.config = config;
    this.logger = logger;
    this.instanceId = options.instanceId ?? randomUUID();
    this.presenceTtlMs = options.presenceTtlMs ?? DEFAULT_PRESENCE_TTL_MS;
    this.heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
    this.maxSocketsPerUserBoard =
      options.maxSocketsPerUserBoard ?? MAX_SOCKETS_PER_USER_BOARD;
    this.maxSocketsPerBoard =
      options.maxSocketsPerBoard ?? MAX_SOCKETS_PER_BOARD;
    this.revalidateConnection = options.revalidateConnection;
  }

  get mode(): "memory" | "redis" {
    return this.publisher ? "redis" : "memory";
  }

  socketCount() {
    return [...this.rooms.values()].reduce((sum, room) => sum + room.size, 0);
  }

  status() {
    return {
      mode: this.mode,
      redis: !this.config.redisUrl
        ? ("disabled" as const)
        : this.redisReady
          ? ("connected" as const)
          : this.degraded
            ? ("degraded" as const)
            : ("disconnected" as const),
      instanceId: this.instanceId,
    };
  }

  async start(): Promise<void> {
    this.heartbeatTimer = setInterval(() => {
      void this.heartbeat().catch((error: unknown) =>
        this.logger.warn({ err: error }, "realtime heartbeat failed"),
      );
    }, this.heartbeatMs);
    this.heartbeatTimer.unref();

    if (!this.config.redisUrl) {
      this.logger.info(
        { realtimeMode: "memory", instanceId: this.instanceId },
        "realtime running in single-instance in-memory mode (REDIS_URL unset)",
      );
      return;
    }
    try {
      await this.connectRedis(this.config.redisUrl);
      this.logger.info(
        { realtimeMode: "redis", instanceId: this.instanceId },
        "realtime running in multi-instance Redis mode",
      );
    } catch (error) {
      await this.closeRedis().catch(() => undefined);
      if (this.config.redisRequired) throw error;
      this.degraded = true;
      this.logger.error(
        { err: error, realtimeMode: "memory", instanceId: this.instanceId },
        "REDIS_URL is set but Redis is unreachable; degrading realtime " +
          "to single-instance in-memory mode. Set REDIS_REQUIRED=true to " +
          "fail startup instead. Restart to retry Redis.",
      );
    }
  }

  private async connectRedis(url: string): Promise<void> {
    let firstReady = false;
    const makeClient = () =>
      createClient({
        url,
        socket: {
          connectTimeout: 2_000,
          // No retries before the first successful connection, so an
          // unreachable Redis degrades fast at startup; afterwards,
          // reconnect with capped backoff.
          reconnectStrategy: (retries: number) =>
            firstReady ? Math.min(250 * 2 ** retries, 5_000) : false,
        },
      }) as RedisClientType;
    const publisher = makeClient();
    const subscriber = makeClient();
    for (const client of [publisher, subscriber]) {
      client.on("error", (error: Error) => {
        if (!this.closed)
          this.logger.warn({ err: error }, "realtime Redis client error");
      });
      client.on("ready", () => {
        firstReady = true;
        this.redisReady = true;
      });
      client.on("end", () => {
        this.redisReady = false;
      });
    }
    await Promise.all([publisher.connect(), subscriber.connect()]);
    await subscriber.pSubscribe("flowboard:board:*", (message) => {
      try {
        const envelope = JSON.parse(message) as {
          origin?: string;
          event?: unknown;
        };
        if (envelope.origin === this.instanceId) return;
        const parsed = boardEventSchema.safeParse(envelope.event);
        if (parsed.success && "seq" in parsed.data) {
          this.deliverLocal(parsed.data.boardId, JSON.stringify(parsed.data));
          // A removed/departed member connected to THIS instance gets
          // the event first (so their client can explain and exit),
          // then their sockets close: no further board data reaches
          // them even if the client ignores the event.
          if (
            parsed.data.type === "member.removed" ||
            parsed.data.type === "member.left"
          )
            void this.evictMember(parsed.data.boardId, parsed.data.userId);
        }
      } catch (error) {
        this.logger.warn(
          { err: error },
          "ignoring malformed realtime Redis message",
        );
      }
    });
    await subscriber.pSubscribe("flowboard:presence:*", (message) => {
      try {
        const envelope = JSON.parse(message) as {
          origin?: string;
          boardId?: string;
          users?: PresenceUser[];
        };
        if (
          envelope.origin === this.instanceId ||
          !envelope.boardId ||
          !Array.isArray(envelope.users)
        )
          return;
        this.deliverLocal(
          envelope.boardId,
          JSON.stringify({
            v: 2,
            boardId: envelope.boardId,
            type: "presence.snapshot",
            users: dedupePresence(envelope.users),
          } satisfies BoardEvent),
        );
      } catch (error) {
        this.logger.warn(
          { err: error },
          "ignoring malformed presence Redis message",
        );
      }
    });
    await subscriber.subscribe(USER_CHANNEL, (message) => {
      try {
        const envelope = JSON.parse(message) as {
          origin?: string;
          userId?: string;
          event?: unknown;
        };
        if (envelope.origin === this.instanceId || !envelope.userId) return;
        this.deliverLocalUser(envelope.userId, JSON.stringify(envelope.event));
      } catch (error) {
        this.logger.warn(
          { err: error },
          "ignoring malformed user realtime message",
        );
      }
    });
    this.publisher = publisher;
    this.subscriber = subscriber;
    this.redisReady = true;
  }

  private async closeRedis(): Promise<void> {
    const clients = [this.publisher, this.subscriber].filter(Boolean);
    this.publisher = undefined;
    this.subscriber = undefined;
    this.redisReady = false;
    await Promise.all(
      clients.map(async (client) => {
        try {
          await client?.quit();
        } catch {
          client?.destroy();
        }
      }),
    );
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    for (const room of this.rooms.values())
      for (const connection of room) {
        try {
          connection.socket.close();
        } catch {
          // Already gone.
        }
      }
    this.rooms.clear();
    await this.closeRedis();
  }

  private deliverLocal(boardId: string, payload: string): void {
    for (const connection of this.rooms.get(boardId) ?? []) {
      try {
        connection.socket.send(payload);
      } catch {
        // Dead socket; its close handler / heartbeat cleans it up.
      }
    }
  }

  /**
   * Publishes a sequenced board event to local sockets and, in Redis
   * mode, to every other instance. Never throws: publishing happens
   * after the mutation commits, so a fan-out failure must not turn a
   * successful write into a 500. Missed deliveries surface as sequence
   * gaps and clients resync.
   */
  async publish(event: SequencedBoardEvent): Promise<void> {
    const parsed = boardEventSchema.safeParse(event);
    if (!parsed.success) {
      this.logger.warn(
        { issues: parsed.error.issues },
        "dropping malformed realtime event",
      );
      return;
    }
    this.deliverLocal(event.boardId, JSON.stringify(parsed.data));
    // Short replay log: reconnecting clients can fetch events after
    // their last seq instead of a full snapshot. Best-effort and
    // bounded to the newest 1000 events per board.
    void db
      .insert(boardEventLog)
      .values({
        boardId: event.boardId,
        seq: event.seq,
        event: parsed.data as unknown as Record<string, unknown>,
      })
      .onConflictDoNothing()
      .then(() =>
        db.execute(
          sql`delete from board_event_log where board_id=${event.boardId}::uuid and seq <= ${event.seq - 1000}`,
        ),
      )
      .catch(() => undefined);
    if (!this.publisher) return;
    try {
      await this.publisher.publish(
        boardChannel(event.boardId),
        JSON.stringify({ origin: this.instanceId, event: parsed.data }),
      );
    } catch (error) {
      this.logger.warn(
        { err: error, boardId: event.boardId, seq: event.seq },
        "realtime Redis publish failed; other instances will resync on gap",
      );
    }
  }

  private deliverLocalUser(userId: string, payload: string): void {
    for (const room of this.rooms.values())
      for (const connection of room) {
        if (connection.userId !== userId) continue;
        try {
          connection.socket.send(payload);
        } catch {
          /* dead socket */
        }
      }
  }

  async publishUser(userId: string, event: unknown): Promise<void> {
    this.deliverLocalUser(userId, JSON.stringify(event));
    if (!this.publisher) return;
    try {
      await this.publisher.publish(
        USER_CHANNEL,
        JSON.stringify({ origin: this.instanceId, userId, event }),
      );
    } catch (error) {
      this.logger.warn(
        { err: error, userId },
        "user realtime Redis publish failed",
      );
    }
  }

  async join(
    input: Omit<RealtimeConnection, "id" | "expiresAt">,
  ): Promise<RealtimeConnection> {
    const connection: RealtimeConnection = {
      ...input,
      id: randomUUID(),
      expiresAt: Date.now() + this.presenceTtlMs,
    };
    const room = this.rooms.get(connection.boardId) ?? new Set();
    // Socket caps: one account (or one board) cannot pin unbounded
    // connections/file descriptors on the instance. Generous for
    // real use — several tabs/devices per person, a full team room.
    const userSockets = [...room].filter(
      (entry) => entry.userId === connection.userId,
    ).length;
    if (
      room.size >= this.maxSocketsPerBoard ||
      userSockets >= this.maxSocketsPerUserBoard
    )
      throw new Error("Realtime socket limit reached");
    room.add(connection);
    this.rooms.set(connection.boardId, room);
    await this.presenceUpsert(connection);
    await this.broadcastPresence(connection.boardId);
    return connection;
  }

  /**
   * Closes every local socket of one user on one board and clears
   * their presence. Called after the member.removed/member.left
   * event has been delivered, so the affected client learns why
   * before the connection drops; remaining members get a fresh
   * presence snapshot without them. Other instances do the same when
   * the event arrives over Redis.
   */
  async evictMember(boardId: string, userId: string): Promise<void> {
    const room = this.rooms.get(boardId);
    if (!room) return;
    const evicted = [...room].filter(
      (connection) => connection.userId === userId,
    );
    if (!evicted.length) return;
    for (const connection of evicted) {
      room.delete(connection);
      await this.presenceRemove(connection);
      try {
        connection.socket.close();
      } catch {
        // Already gone.
      }
    }
    if (!room.size) this.rooms.delete(boardId);
    await this.broadcastPresence(boardId);
  }

  async leave(connection: RealtimeConnection): Promise<void> {
    const room = this.rooms.get(connection.boardId);
    if (room) {
      room.delete(connection);
      if (!room.size) this.rooms.delete(connection.boardId);
    }
    await this.presenceRemove(connection);
    await this.broadcastPresence(connection.boardId);
  }

  private async presenceUpsert(connection: RealtimeConnection): Promise<void> {
    connection.expiresAt = Date.now() + this.presenceTtlMs;
    if (!this.publisher) return;
    const keys = presenceKeys(connection.boardId);
    try {
      const multi = this.publisher.multi();
      multi.hSet(
        keys.data,
        connection.id,
        JSON.stringify({
          userId: connection.userId,
          displayName: connection.displayName.slice(0, 100),
        }),
      );
      multi.zAdd(keys.expiry, {
        score: connection.expiresAt,
        value: connection.id,
      });
      // Whole-key expiry is only garbage collection for boards whose
      // every instance crashed; per-connection expiry is the zset.
      const keyTtlSeconds = Math.ceil(this.presenceTtlMs / 1000) + 60;
      multi.expire(keys.data, keyTtlSeconds);
      multi.expire(keys.expiry, keyTtlSeconds);
      await multi.exec();
    } catch (error) {
      this.logger.warn(
        { err: error, boardId: connection.boardId },
        "realtime presence upsert failed; snapshot falls back to local",
      );
    }
  }

  private async presenceRemove(connection: RealtimeConnection): Promise<void> {
    if (!this.publisher) return;
    const keys = presenceKeys(connection.boardId);
    try {
      await Promise.all([
        this.publisher.hDel(keys.data, connection.id),
        this.publisher.zRem(keys.expiry, connection.id),
      ]);
    } catch (error) {
      this.logger.warn(
        { err: error, boardId: connection.boardId },
        "realtime presence remove failed; entry will expire by TTL",
      );
    }
  }

  private localPresence(boardId: string): PresenceUser[] {
    const now = Date.now();
    return dedupePresence(
      [...(this.rooms.get(boardId) ?? [])]
        .filter((connection) => connection.expiresAt > now)
        .map(({ userId, displayName }) => ({ userId, displayName })),
    );
  }

  async presenceSnapshot(boardId: string): Promise<PresenceUser[]> {
    if (!this.publisher) return this.localPresence(boardId);
    const keys = presenceKeys(boardId);
    try {
      await this.publisher.eval(PRUNE_PRESENCE_SCRIPT, {
        keys: [keys.data, keys.expiry],
        arguments: [String(Date.now())],
      });
      const entries = await this.publisher.hGetAll(keys.data);
      const users: PresenceUser[] = [];
      for (const value of Object.values(entries)) {
        try {
          const parsed = JSON.parse(value) as PresenceUser;
          if (parsed.userId && parsed.displayName) users.push(parsed);
        } catch {
          // Skip corrupt entries; they expire with the key.
        }
      }
      return dedupePresence(users);
    } catch (error) {
      this.logger.warn(
        { err: error, boardId },
        "realtime presence snapshot failed; falling back to local presence",
      );
      return this.localPresence(boardId);
    }
  }

  async broadcastPresence(boardId: string): Promise<void> {
    const users = await this.presenceSnapshot(boardId);
    this.deliverLocal(
      boardId,
      JSON.stringify({
        v: 2,
        boardId,
        type: "presence.snapshot",
        users,
      } satisfies BoardEvent),
    );
    if (!this.publisher) return;
    try {
      await this.publisher.publish(
        presenceChannel(boardId),
        JSON.stringify({ origin: this.instanceId, boardId, users }),
      );
    } catch (error) {
      this.logger.warn(
        { err: error, boardId },
        "realtime presence publish failed",
      );
    }
  }

  /**
   * Refreshes presence TTL for live local sockets, drops sockets that
   * no longer answer, and prunes expired presence (including entries
   * left by a crashed instance) for boards with local viewers.
   */
  private async heartbeat(): Promise<void> {
    const boardsToBroadcast = new Set<string>();
    for (const [boardId, room] of this.rooms) {
      for (const connection of [...room]) {
        let alive = connection.socket.readyState !== 3;
        if (alive && connection.socket.ping) {
          try {
            connection.socket.ping();
          } catch {
            alive = false;
          }
        }
        if (!alive) {
          room.delete(connection);
          await this.presenceRemove(connection);
          boardsToBroadcast.add(boardId);
          continue;
        }
        // Revocation check: only sockets bound to an auth session
        // (every socket the API issues) are revalidated; a
        // validator error keeps the socket for one more heartbeat
        // rather than dropping everyone on a transient DB blip.
        if (connection.sessionId || this.revalidateConnection) {
          let authorized = true;
          try {
            authorized = this.revalidateConnection
              ? await this.revalidateConnection(connection)
              : await connectionStillAuthorized(connection);
          } catch (error) {
            this.logger.warn(
              { err: error, boardId },
              "realtime revalidation failed; retrying next heartbeat",
            );
          }
          if (!authorized) {
            room.delete(connection);
            await this.presenceRemove(connection);
            try {
              connection.socket.close();
            } catch {
              // Already gone.
            }
            boardsToBroadcast.add(boardId);
            continue;
          }
        }
        await this.presenceUpsert(connection);
      }
      if (!room.size) this.rooms.delete(boardId);
      // Prune-and-broadcast even without local changes so viewers here
      // stop seeing people whose instance died without a close event.
      if (this.publisher && this.rooms.has(boardId))
        boardsToBroadcast.add(boardId);
    }
    for (const boardId of boardsToBroadcast)
      await this.broadcastPresence(boardId);
  }
}
