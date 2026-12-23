import { boardEventSchema } from "@flowboard/shared";

export type Socket = {
  send: (message: string) => void;
  close: () => void;
  on: (event: "close", listener: () => void) => void;
};
export type Viewer = {
  userId: string;
  displayName: string;
  connections: number;
};

/**
 * In-memory rooms and presence. This is intentionally single-instance for
 * now; Phase 2 moves this state behind Redis (optional, with this as the
 * fallback) without changing the event contract.
 */
export const rooms = new Map<string, Set<Socket>>();
export const presence = new Map<string, Map<string, Viewer>>();
export const consumedSocketTickets = new Map<string, number>();

export function publish(boardId: string, message: unknown, except?: Socket) {
  // Publishing happens after the mutation commits; a malformed event or a
  // dead socket must never turn a successful write into a 500.
  const parsed = boardEventSchema.safeParse(message);
  if (!parsed.success) return;
  const payload = JSON.stringify(parsed.data);
  for (const client of rooms.get(boardId) ?? []) {
    if (client === except) continue;
    try {
      client.send(payload);
    } catch {
      // Dead socket; its close handler cleans up presence.
    }
  }
}

export function publishPresence(boardId: string) {
  const viewers = Array.from(presence.get(boardId)?.values() ?? []).map(
    ({ userId, displayName }) => ({
      userId,
      displayName: displayName.slice(0, 100),
    }),
  );
  publish(boardId, { type: "presence.snapshot", users: viewers });
}
