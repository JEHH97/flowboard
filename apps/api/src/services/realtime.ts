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
  const event = boardEventSchema.parse(message);
  for (const client of rooms.get(boardId) ?? [])
    if (client !== except) client.send(JSON.stringify(event));
}

export function publishPresence(boardId: string) {
  const viewers = Array.from(presence.get(boardId)?.values() ?? []).map(
    ({ userId, displayName }) => ({ userId, displayName }),
  );
  publish(boardId, { type: "presence.snapshot", users: viewers });
}
