import { z } from "zod";

export const credentialsSchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(10).max(128),
});
export const createBoardSchema = z.object({
  name: z.string().trim().min(1).max(100),
});
export const updateBoardSchema = createBoardSchema
  .partial()
  .refine((value) => Object.keys(value).length > 0);
export const createColumnSchema = z.object({
  name: z.string().trim().min(1).max(80),
});
export const updateColumnSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    version: z.number().int().min(1).optional(),
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0);
export const createCardSchema = z.object({
  title: z.string().trim().min(1).max(180),
  description: z.string().max(4000).optional(),
  columnId: z.string().uuid(),
  dueDate: z.string().datetime().nullable().optional(),
  assigneeId: z.string().uuid().nullable().optional(),
  labels: z.array(z.string().trim().min(1).max(32)).max(12).default([]),
});
export const updateCardSchema = createCardSchema
  .partial()
  .extend({
    labels: z.array(z.string().trim().min(1).max(32)).max(12).optional(),
    // Optimistic concurrency: when present, the update only applies if the
    // card is still at this version, so a stale dialog cannot silently
    // overwrite someone else's edit.
    version: z.number().int().min(1).optional(),
  })
  .omit({ columnId: true })
  .refine((value) => Object.keys(value).length > 0);
export const createBoardLabelSchema = z.object({
  name: z.string().trim().min(1).max(32),
  color: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
});
const placementSchema = {
  version: z.number().int().min(1),
};
export const moveCardSchema = z
  .object({
    columnId: z.string().uuid(),
    ...placementSchema,
    beforeCardId: z.string().uuid().nullable().optional(),
    afterCardId: z.string().uuid().nullable().optional(),
  })
  .refine(
    (value) =>
      !value.beforeCardId ||
      !value.afterCardId ||
      value.beforeCardId !== value.afterCardId,
    { message: "beforeCardId and afterCardId must differ" },
  );
export const moveColumnSchema = z
  .object({
    ...placementSchema,
    beforeColumnId: z.string().uuid().nullable().optional(),
    afterColumnId: z.string().uuid().nullable().optional(),
  })
  .refine(
    (value) =>
      !value.beforeColumnId ||
      !value.afterColumnId ||
      value.beforeColumnId !== value.afterColumnId,
    { message: "beforeColumnId and afterColumnId must differ" },
  );
export const inviteSchema = z.object({
  email: z.string().email().max(254),
  role: z.enum(["editor", "viewer"]),
});
const cardRecordSchema = z.object({
  id: z.string().uuid(),
  columnId: z.string().uuid(),
  title: z.string(),
  description: z.string().nullable(),
  order: z.number(),
  version: z.number().int().min(1),
  assigneeId: z.string().uuid().nullable(),
  dueDate: z.union([z.string().datetime(), z.date()]).nullable(),
  labels: z.array(z.string()),
});
const columnRecordSchema = z.object({
  id: z.string().uuid(),
  boardId: z.string().uuid(),
  name: z.string(),
  order: z.number(),
  version: z.number().int().min(1),
});
const labelRecordSchema = z.object({
  id: z.string().uuid(),
  boardId: z.string().uuid(),
  name: z.string(),
  color: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
});
const memberRecordSchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  displayName: z.string().max(100),
  role: z.enum(["owner", "editor", "viewer"]),
});

/**
 * Realtime contract v2 (Phase 2).
 *
 * Every board mutation is sequenced per board (`seq`, allocated in the
 * same database transaction as the mutation) and carries enough payload
 * for clients to apply it incrementally. A client that sees a sequence
 * gap, or a `sync.hello` whose seq differs from its snapshot, resyncs
 * from the board snapshot instead of guessing. Presence is ephemeral and
 * deliberately unsequenced. API and web deploy together, so v1 clients
 * are not supported against a v2 API (they would ignore unknown fields
 * and keep reloading on events they still recognise, but that is not a
 * supported combination).
 */
const sequenced = {
  v: z.literal(2),
  boardId: z.string().uuid(),
  seq: z.number().int().min(1),
  eventId: z.string().uuid(),
  occurredAt: z.string().datetime(),
  actorId: z.string().uuid().nullable(),
};
export const boardEventSchema = z.discriminatedUnion("type", [
  z.object({
    ...sequenced,
    type: z.literal("card.created"),
    card: cardRecordSchema,
  }),
  z.object({
    ...sequenced,
    type: z.literal("card.updated"),
    card: cardRecordSchema,
  }),
  z.object({
    ...sequenced,
    type: z.literal("card.moved"),
    card: cardRecordSchema,
    // Full destination ordering so a server rebalance (which rewrites
    // sibling orders/versions) is applied exactly, not approximated.
    ordering: z.array(
      z.object({
        cardId: z.string().uuid(),
        columnId: z.string().uuid(),
        order: z.number(),
        version: z.number().int().min(1),
      }),
    ),
  }),
  z.object({
    ...sequenced,
    type: z.literal("card.deleted"),
    cardId: z.string().uuid(),
  }),
  z.object({
    ...sequenced,
    type: z.literal("column.created"),
    column: columnRecordSchema,
  }),
  z.object({
    ...sequenced,
    type: z.literal("column.updated"),
    column: columnRecordSchema,
  }),
  z.object({
    ...sequenced,
    type: z.literal("column.moved"),
    column: columnRecordSchema,
    ordering: z.array(
      z.object({
        columnId: z.string().uuid(),
        order: z.number(),
        version: z.number().int().min(1),
      }),
    ),
  }),
  z.object({
    ...sequenced,
    type: z.literal("column.deleted"),
    columnId: z.string().uuid(),
  }),
  z.object({
    ...sequenced,
    type: z.literal("board.updated"),
    board: z.object({ id: z.string().uuid(), name: z.string() }),
  }),
  z.object({ ...sequenced, type: z.literal("board.deleted") }),
  z.object({
    ...sequenced,
    type: z.literal("label.created"),
    label: labelRecordSchema,
  }),
  z.object({
    ...sequenced,
    type: z.literal("label.deleted"),
    labelId: z.string().uuid(),
    // Name lets clients strip the label from cards incrementally.
    name: z.string(),
  }),
  z.object({
    ...sequenced,
    type: z.literal("member.joined"),
    member: memberRecordSchema,
  }),
  z.object({
    v: z.literal(2),
    boardId: z.string().uuid(),
    type: z.literal("presence.snapshot"),
    users: z.array(
      z.object({
        userId: z.string().uuid(),
        displayName: z.string().max(100),
      }),
    ),
  }),
  z.object({
    v: z.literal(2),
    boardId: z.string().uuid(),
    type: z.literal("sync.hello"),
    // The board's current sequence when the socket joined. Clients
    // compare it with their snapshot seq to detect missed events.
    seq: z.number().int().min(0),
  }),
]);

/** Mutation payloads before sequencing metadata is attached. */
export type BoardMutationEvent = {
  [Event in Extract<BoardEvent, { eventId: string }> as Event["type"]]: Omit<
    Event,
    "v" | "boardId" | "seq" | "eventId" | "occurredAt" | "actorId"
  >;
}[Extract<BoardEvent, { eventId: string }>["type"]];
export type SequencedBoardEvent = Extract<BoardEvent, { eventId: string }>;

export type Credentials = z.infer<typeof credentialsSchema>;
export type CreateCard = z.infer<typeof createCardSchema>;
export type MoveCard = z.infer<typeof moveCardSchema>;
export type MoveColumn = z.infer<typeof moveColumnSchema>;
export type BoardEvent = z.infer<typeof boardEventSchema>;
