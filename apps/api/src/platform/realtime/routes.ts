import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { can, type BoardEvent } from "@flowboard/shared";
import { isAllowedOrigin, type ApiConfig } from "../config.js";
import { db } from "../db/index.js";
import { boards, users } from "../db/schema.js";
import { getRole } from "../http/helpers.js";
import { consumeSocketTicket, type RealtimeHub, type Socket } from "./hub.js";

export function registerLiveRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  realtime: RealtimeHub,
) {
  app.get("/boards/:boardId/live", { websocket: true }, (socket, request) => {
    const { boardId } = request.params as { boardId: string };
    const origin = request.headers.origin;
    if (origin && !isAllowedOrigin(config, origin)) return socket.close();
    const { ticket } = request.query as { ticket?: string };
    if (!ticket || ticket.length > 4096) return socket.close();
    let claims: {
      sub: string;
      boardId: string;
      kind: string;
      jti: string;
      sid?: string;
      exp?: number;
    };
    try {
      claims = app.jwt.verify(ticket, { algorithms: ["HS256"] });
    } catch {
      return socket.close();
    }
    if (
      claims.kind !== "socket" ||
      claims.boardId !== boardId ||
      !claims.jti ||
      !claims.sid ||
      !claims.exp
    )
      return socket.close();
    const user = claims.sub;
    const ticketExpiresAt = new Date(claims.exp * 1000);
    void (async () => {
      // Single-use across instances: the first consumer inserts the
      // jti in Postgres; any replay, here or elsewhere, is rejected.
      const consumed = await consumeSocketTicket({
        jti: claims.jti,
        boardId,
        userId: user,
        expiresAt: ticketExpiresAt,
      });
      if (!consumed) return socket.close();
      const [role, [account]] = await Promise.all([
        getRole(db, user, boardId),
        db
          .select({ displayName: users.displayName })
          .from(users)
          .where(eq(users.id, user))
          .limit(1),
      ]);
      if (!can(role, "read") || !account) return socket.close();
      // Register the close handler before joining so a socket that
      // dies during setup still leaves presence cleanly.
      const joined: {
        connection?: Awaited<ReturnType<RealtimeHub["join"]>>;
        closed: boolean;
      } = { closed: false };
      socket.on("close", () => {
        joined.closed = true;
        if (joined.connection) void realtime.leave(joined.connection);
      });
      const connection = await realtime.join({
        boardId,
        userId: user,
        displayName: account.displayName,
        socket: socket as Socket,
        sessionId: claims.sid,
      });
      joined.connection = connection;
      if (joined.closed) {
        await realtime.leave(connection);
        return;
      }
      // Read the sequence after joining: events from now on are
      // delivered live, and anything at or below this seq that the
      // client has not seen shows up as a hello/snapshot mismatch.
      const [board] = await db
        .select({ realtimeSeq: boards.realtimeSeq })
        .from(boards)
        .where(eq(boards.id, boardId))
        .limit(1);
      if (!board) return socket.close();
      // Tell the client the board sequence at join time. If it differs
      // from the client's snapshot seq, events were missed while the
      // socket was down and the client resyncs from a snapshot.
      const hello: BoardEvent = {
        v: 2,
        boardId,
        type: "sync.hello",
        seq: board.realtimeSeq,
      };
      try {
        socket.send(JSON.stringify(hello));
      } catch {
        // Dead socket; close handler cleans up.
      }
    })().catch((error: unknown) => {
      app.log.warn({ err: error, boardId }, "live socket setup failed");
      socket.close();
    });
  });
}
