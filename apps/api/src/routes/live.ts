import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { can } from "@flowboard/shared";
import type { ApiConfig } from "../config.js";
import { db } from "../db/index.js";
import { users } from "../db/schema.js";
import { getRole } from "../http/helpers.js";
import {
  consumedSocketTickets,
  presence,
  publishPresence,
  rooms,
  type Socket,
  type Viewer,
} from "../services/realtime.js";

export function registerLiveRoutes(app: FastifyInstance, config: ApiConfig) {
  app.get("/boards/:boardId/live", { websocket: true }, (socket, request) => {
    const { boardId } = request.params as { boardId: string };
    const origin = request.headers.origin;
    if (origin && !config.webOrigins.includes(origin)) return socket.close();
    const { ticket } = request.query as { ticket?: string };
    if (!ticket || ticket.length > 4096) return socket.close();
    let claims: { sub: string; boardId: string; kind: string; jti: string };
    try {
      claims = app.jwt.verify(ticket);
    } catch {
      return socket.close();
    }
    if (
      claims.kind !== "socket" ||
      claims.boardId !== boardId ||
      !claims.jti ||
      consumedSocketTickets.has(claims.jti)
    )
      return socket.close();
    const now = Date.now();
    for (const [jti, expiresAt] of consumedSocketTickets)
      if (expiresAt <= now) consumedSocketTickets.delete(jti);
    consumedSocketTickets.set(claims.jti, now + 60_000);
    const user = claims.sub;
    void Promise.all([
      getRole(db, user, boardId),
      db
        .select({ displayName: users.displayName })
        .from(users)
        .where(eq(users.id, user))
        .limit(1),
    ])
      .then(([role, [account]]) => {
        if (!can(role, "read") || !account) return socket.close();
        const room = rooms.get(boardId) ?? new Set<Socket>();
        room.add(socket as Socket);
        rooms.set(boardId, room);
        const boardPresence =
          presence.get(boardId) ?? new Map<string, Viewer>();
        const current = boardPresence.get(user) ?? {
          userId: user,
          displayName: account.displayName,
          connections: 0,
        };
        current.connections += 1;
        boardPresence.set(user, current);
        presence.set(boardId, boardPresence);
        publishPresence(boardId);
        socket.on("close", () => {
          room.delete(socket as Socket);
          if (!room.size) rooms.delete(boardId);
          current.connections -= 1;
          if (current.connections <= 0) boardPresence.delete(user);
          if (!boardPresence.size) presence.delete(boardId);
          publishPresence(boardId);
        });
      })
      .catch(() => socket.close());
  });
}
