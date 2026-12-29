import { z } from "zod";
import { automationRecordSchema } from "../domain/automations.js";
import { cardPrioritySchema } from "../domain/collaboration.js";

export const credentialsSchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(10).max(128),
});
const boardNameSchema = z.string().trim().min(1).max(100);
/**
 * Phase 3e: creating a board may name a predefined template (see
 * domain/templates). `templateId` stays a bounded string here so an
 * unknown id reaches the API's own lookup and answers one consistent
 * 400 ("Unknown board template") instead of a generic validation
 * failure. Omitting it is the blank board, exactly as before;
 * `includeSampleCards` without a template is ignored.
 */
export const createBoardSchema = z.object({
  name: boardNameSchema,
  templateId: z.string().trim().min(1).max(64).optional(),
  includeSampleCards: z.boolean().optional(),
});
export type CreateBoard = z.infer<typeof createBoardSchema>;
/** Renaming never re-seeds: only the name is updatable. */
export const updateBoardSchema = z
  .object({ name: boardNameSchema })
  .partial()
  .refine((value) => Object.keys(value).length > 0);
export const createColumnSchema = z.object({
  name: z.string().trim().min(1).max(80),
  wipLimit: z.number().int().min(1).max(10000).nullable().optional(),
});
export const updateColumnSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    wipLimit: z.number().int().min(1).max(10000).nullable().optional(),
    version: z.number().int().min(1).optional(),
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0);
const createCardObjectSchema = z.object({
  title: z.string().trim().min(1).max(180),
  description: z.string().max(4000).optional(),
  columnId: z.string().uuid(),
  startDate: z.string().datetime().nullable().optional(),
  dueDate: z.string().datetime().nullable().optional(),
  priority: cardPrioritySchema.optional(),
  assigneeId: z.string().uuid().nullable().optional(),
  labels: z.array(z.string().trim().min(1).max(32)).max(12).default([]),
});
export const createCardSchema = createCardObjectSchema.refine(
  (value) =>
    !value.startDate ||
    !value.dueDate ||
    new Date(value.startDate) <= new Date(value.dueDate),
  { message: "startDate must be before dueDate" },
);
export const updateCardSchema = createCardObjectSchema
  .partial()
  .extend({
    labels: z.array(z.string().trim().min(1).max(32)).max(12).optional(),
    // Optimistic concurrency: when present, the update only applies if the
    // card is still at this version, so a stale dialog cannot silently
    // overwrite someone else's edit.
    version: z.number().int().min(1).optional(),
  })
  .omit({ columnId: true })
  .refine((value) => Object.keys(value).length > 0)
  .refine(
    (value) =>
      !value.startDate ||
      !value.dueDate ||
      new Date(value.startDate) <= new Date(value.dueDate),
    { message: "startDate must be before dueDate" },
  );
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
/** Hard cap shared by the API, the composer counter and the DB check. */
export const COMMENT_MAX_LENGTH = 2000;
export const COMMENT_MAX_MENTIONS = 20;

const commentBodySchema = z.string().trim().min(1).max(COMMENT_MAX_LENGTH);
export const createCommentSchema = z.object({
  body: commentBodySchema,
  mentionedUserIds: z
    .array(z.string().uuid())
    .max(COMMENT_MAX_MENTIONS)
    .default([]),
});
export const updateCommentSchema = createCommentSchema;
export type CreateComment = z.infer<typeof createCommentSchema>;
export type UpdateComment = z.infer<typeof updateCommentSchema>;

export const commentMentionSchema = z.object({
  userId: z.string().uuid(),
  displayName: z.string().max(100),
});
export const commentRecordSchema = z.object({
  id: z.string().uuid(),
  cardId: z.string().uuid(),
  boardId: z.string().uuid(),
  authorId: z.string().uuid(),
  authorName: z.string().max(100),
  body: z.string().max(COMMENT_MAX_LENGTH),
  mentions: z.array(commentMentionSchema),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  editedAt: z.string().datetime().nullable(),
});
export type CommentMention = z.infer<typeof commentMentionSchema>;
export type CommentRecord = z.infer<typeof commentRecordSchema>;

/**
 * One page of a card conversation: the newest `limit` comments in
 * reading (oldest-first) order, a cursor for the next older page,
 * and the conversation's total so counts stay exact without
 * fetching every comment ever written.
 */
export const commentPageSchema = z.object({
  items: z.array(commentRecordSchema),
  nextCursor: z.string().nullable(),
  total: z.number().int().min(0),
});
export type CommentPage = z.infer<typeof commentPageSchema>;

/** Hard caps shared by the API, the composer and the DB check. */
export const CHECKLIST_TITLE_MAX_LENGTH = 200;
/**
 * Anti-abuse ceiling for the public demo: one card can hold at most
 * this many checklist items. Generous for real acceptance criteria,
 * small enough that a shared demo account cannot flood a board.
 */
export const CHECKLIST_MAX_ITEMS = 50;

const checklistTitleSchema = z
  .string()
  .trim()
  .min(1)
  .max(CHECKLIST_TITLE_MAX_LENGTH);
export const createChecklistItemSchema = z.object({
  title: checklistTitleSchema,
  checklistId: z.string().uuid().nullable().optional(),
});
export const updateChecklistItemSchema = z
  .object({
    title: checklistTitleSchema.optional(),
    done: z.boolean().optional(),
    // Optimistic concurrency, same contract as cards: a stale dialog
    // toggling or renaming gets a 409 instead of silently overwriting.
    version: z.number().int().min(1),
  })
  .refine((value) => value.title !== undefined || value.done !== undefined, {
    message: "Nothing to update",
  });
export const moveChecklistItemSchema = z
  .object({
    version: z.number().int().min(1),
    beforeItemId: z.string().uuid().nullable().optional(),
    afterItemId: z.string().uuid().nullable().optional(),
  })
  .refine(
    (value) =>
      !value.beforeItemId ||
      !value.afterItemId ||
      value.beforeItemId !== value.afterItemId,
    { message: "beforeItemId and afterItemId must differ" },
  );
export type CreateChecklistItem = z.infer<typeof createChecklistItemSchema>;
export type UpdateChecklistItem = z.infer<typeof updateChecklistItemSchema>;
export type MoveChecklistItem = z.infer<typeof moveChecklistItemSchema>;

export const checklistItemRecordSchema = z.object({
  id: z.string().uuid(),
  checklistId: z.string().uuid().nullable().optional(),
  cardId: z.string().uuid(),
  boardId: z.string().uuid(),
  title: z.string().max(CHECKLIST_TITLE_MAX_LENGTH),
  done: z.boolean(),
  doneBy: z.string().uuid().nullable(),
  doneByName: z.string().max(100).nullable(),
  doneAt: z.string().datetime().nullable(),
  order: z.number(),
  version: z.number().int().min(1),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type ChecklistItemRecord = z.infer<typeof checklistItemRecordSchema>;

/**
 * The whole checklist of one card plus its progress. Mutations return
 * this (never a bare item) so clients always hold exact versions and
 * ordering after a server rebalance.
 */
export const checklistStateSchema = z.object({
  cardId: z.string().uuid(),
  groups: z
    .array(
      z.object({
        id: z.string().uuid(),
        cardId: z.string().uuid(),
        boardId: z.string().uuid(),
        title: z.string(),
        position: z.number(),
        createdAt: z.string().datetime(),
        updatedAt: z.string().datetime(),
      }),
    )
    .default([]),
  items: z.array(checklistItemRecordSchema),
  checklistDone: z.number().int().min(0),
  checklistTotal: z.number().int().min(0),
});
export type ChecklistState = z.infer<typeof checklistStateSchema>;

export const inviteSchema = z.object({
  email: z.string().email().max(254),
  role: z.enum(["editor", "viewer"]),
});
export type Invite = z.infer<typeof inviteSchema>;

/**
 * Member management (post-v2.0.0). The panel payload is one object —
 * members for every role (read-only below owner) plus pending
 * invitations for the owner only; non-owners receive an empty
 * invitation list so invitee emails never leak to the whole board.
 * `online` is presence at read time; the live presence stream keeps
 * it fresh while the dialog is open.
 */
export const boardRoleSchema = z.enum(["owner", "editor", "viewer"]);
export const updateMemberRoleSchema = z.object({
  role: z.enum(["editor", "viewer"]),
});
export type UpdateMemberRole = z.infer<typeof updateMemberRoleSchema>;
export const boardMemberRecordSchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  displayName: z.string().max(100),
  role: boardRoleSchema,
  online: z.boolean(),
});
export type BoardMemberRecord = z.infer<typeof boardMemberRecordSchema>;
export const pendingInvitationRecordSchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  role: z.enum(["editor", "viewer"]),
  expiresAt: z.string().datetime(),
});
export type PendingInvitationRecord = z.infer<
  typeof pendingInvitationRecordSchema
>;
export const membersPanelSchema = z.object({
  members: z.array(boardMemberRecordSchema),
  invitations: z.array(pendingInvitationRecordSchema),
});
export type MembersPanel = z.infer<typeof membersPanelSchema>;
const cardRecordSchema = z.object({
  id: z.string().uuid(),
  columnId: z.string().uuid(),
  title: z.string(),
  description: z.string().nullable(),
  order: z.number(),
  version: z.number().int().min(1),
  assigneeId: z.string().uuid().nullable(),
  priority: cardPrioritySchema.optional(),
  startDate: z.union([z.string().datetime(), z.date()]).nullable().optional(),
  dueDate: z.union([z.string().datetime(), z.date()]).nullable(),
  labels: z.array(z.string()),
  commentCount: z.number().int().min(0),
  checklistDone: z.number().int().min(0),
  checklistTotal: z.number().int().min(0),
  archivedAt: z.union([z.string().datetime(), z.date()]).nullable().optional(),
  archivedBy: z.string().uuid().nullable().optional(),
});
const columnRecordSchema = z.object({
  id: z.string().uuid(),
  boardId: z.string().uuid(),
  name: z.string(),
  order: z.number(),
  version: z.number().int().min(1),
  archivedAt: z.union([z.string().datetime(), z.date()]).nullable().optional(),
  archivedBy: z.string().uuid().nullable().optional(),
});

/**
 * Phase 3d archive / trash payloads. The archived list is the board's
 * trash: individually archived cards (their column is still active)
 * plus archived columns with the cards they took with them. Counts
 * let the confirmation copy say exactly what permanent deletion
 * would lose before anyone confirms it.
 */
export const archivedCardRecordSchema = cardRecordSchema.extend({
  columnName: z.string(),
  archivedAt: z.string().datetime(),
  archivedBy: z.string().uuid().nullable(),
  archivedByName: z.string().max(100).nullable(),
});
export type ArchivedCardRecord = z.infer<typeof archivedCardRecordSchema>;
export const archivedColumnRecordSchema = columnRecordSchema.extend({
  archivedAt: z.string().datetime(),
  archivedBy: z.string().uuid().nullable(),
  archivedByName: z.string().max(100).nullable(),
  cards: z.array(
    cardRecordSchema.extend({
      archivedAt: z.string().datetime().nullable(),
      archivedBy: z.string().uuid().nullable(),
    }),
  ),
});
export type ArchivedColumnRecord = z.infer<typeof archivedColumnRecordSchema>;
export const archivedBoardSchema = z.object({
  cards: z.array(archivedCardRecordSchema),
  columns: z.array(archivedColumnRecordSchema),
});
export type ArchivedBoard = z.infer<typeof archivedBoardSchema>;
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

export const activityActionSchema = z.enum([
  "card.created",
  "card.updated",
  "card.moved",
  "card.deleted",
  "card.archived",
  "card.restored",
  "column.created",
  "column.updated",
  "column.moved",
  "column.deleted",
  "column.archived",
  "column.restored",
  "board.created",
  "board.updated",
  "label.created",
  "label.deleted",
  "member.joined",
  "member.role_changed",
  "member.removed",
  "member.left",
  "invitation.revoked",
  "ownership.requested",
  "ownership.transferred",
  "ownership.cancelled",
  "comment.created",
  "comment.updated",
  "comment.deleted",
  "checklist.created",
  "checklist.completed",
  "checklist.reopened",
  "checklist.updated",
  "checklist.deleted",
  "automation.created",
  "automation.updated",
  "automation.deleted",
  "automation.disabled",
  "automation.moved",
  "automation.assigned",
  "automation.labeled",
  "automation.archived",
  "attachment.created",
  "attachment.deleted",
  "dependency.created",
  "dependency.deleted",
  "custom_field.created",
  "custom_field.updated",
  "custom_field.deleted",
]);
export const activityEntityTypeSchema = z.enum([
  "card",
  "column",
  "board",
  "label",
  "member",
  "invitation",
  "comment",
  "checklist",
  "automation",
  "attachment",
  "dependency",
  "custom_field",
]);
/**
 * Metadata is a render snapshot taken at mutation time (titles, column
 * names as they were then), so an entry stays readable after the entity
 * is renamed or deleted. Values stay flat scalars / string lists.
 */
export const activityMetadataSchema = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean(), z.null(), z.array(z.string())]),
);
export const activityEntrySchema = z.object({
  id: z.string().uuid(),
  boardId: z.string().uuid(),
  actorId: z.string().uuid().nullable(),
  actorName: z.string().nullable(),
  entityType: activityEntityTypeSchema,
  entityId: z.string().uuid(),
  action: activityActionSchema,
  metadata: activityMetadataSchema,
  /** Seq of the activity.created event; null for seeded history. */
  seq: z.number().int().min(1).nullable(),
  createdAt: z.string().datetime(),
});
export type ActivityAction = z.infer<typeof activityActionSchema>;
export type ActivityEntityType = z.infer<typeof activityEntityTypeSchema>;
export type ActivityMetadata = z.infer<typeof activityMetadataSchema>;
export type ActivityEntry = z.infer<typeof activityEntrySchema>;

export const activityQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(30),
  cursor: z.string().min(1).max(512).optional(),
  cardId: z.string().uuid().optional(),
});
export type ActivityQuery = z.infer<typeof activityQuerySchema>;
export const activityPageSchema = z.object({
  items: z.array(activityEntrySchema),
  nextCursor: z.string().nullable(),
});
export type ActivityPage = z.infer<typeof activityPageSchema>;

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
  // Phase 3d (additive, still v2): archiving removes the card from
  // the active board; restoring carries the full card (exact order
  // and version after any collision rebalance) so clients reinsert
  // it incrementally. card.deleted now means permanent deletion
  // from the trash only.
  z.object({
    ...sequenced,
    type: z.literal("card.archived"),
    cardId: z.string().uuid(),
    columnId: z.string().uuid(),
  }),
  z.object({
    ...sequenced,
    type: z.literal("card.restored"),
    card: cardRecordSchema,
    // Full destination ordering, like card.moved: a restore that
    // collided with a newer sibling may have rebalanced the column.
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
    type: z.literal("column.archived"),
    columnId: z.string().uuid(),
    cardIds: z.array(z.string().uuid()),
  }),
  z.object({
    ...sequenced,
    type: z.literal("column.restored"),
    column: columnRecordSchema,
    // The column's active cards exactly as they left, so a client
    // that never held them (joined while archived) restores whole.
    cards: z.array(cardRecordSchema),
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
  // Member management (additive, still v2): role changes carry the
  // full member so every client (including the affected one, whose
  // editing chrome must react immediately) applies the new role
  // incrementally. Removal/leave carry the cards that were
  // unassigned in the same transaction, with their new versions, so
  // no client keeps a ghost assignee or a stale version.
  z.object({
    ...sequenced,
    type: z.literal("member.updated"),
    member: memberRecordSchema,
    previousRole: boardRoleSchema,
  }),
  z.object({
    ...sequenced,
    type: z.literal("member.removed"),
    userId: z.string().uuid(),
    displayName: z.string().max(100),
    unassignedCards: z.array(
      z.object({
        cardId: z.string().uuid(),
        version: z.number().int().min(1),
      }),
    ),
  }),
  z.object({
    ...sequenced,
    type: z.literal("member.left"),
    userId: z.string().uuid(),
    displayName: z.string().max(100),
    unassignedCards: z.array(
      z.object({
        cardId: z.string().uuid(),
        version: z.number().int().min(1),
      }),
    ),
  }),
  // No email in the payload: pending invitees are owner-only data,
  // and this event reaches every member. The owner's panel refetches.
  z.object({
    ...sequenced,
    type: z.literal("invitation.revoked"),
    invitationId: z.string().uuid(),
  }),
  // Phase 3b (additive, still v2): comment mutations carry the full
  // comment plus the card's new total, so the open dialog and the
  // card face update incrementally from the same sequenced stream.
  z.object({
    ...sequenced,
    type: z.literal("comment.created"),
    comment: commentRecordSchema,
    commentCount: z.number().int().min(0),
  }),
  z.object({
    ...sequenced,
    type: z.literal("comment.updated"),
    comment: commentRecordSchema,
    commentCount: z.number().int().min(0),
  }),
  z.object({
    ...sequenced,
    type: z.literal("comment.deleted"),
    commentId: z.string().uuid(),
    cardId: z.string().uuid(),
    commentCount: z.number().int().min(0),
  }),

  // Phase 3c (additive, still v2): every checklist mutation carries
  // the card's full item list plus progress, so an open dialog and
  // the card face update incrementally from the same sequenced
  // stream — one event shape for create/toggle/rename/move/delete.
  z.object({
    ...sequenced,
    type: z.literal("checklist.updated"),
    cardId: z.string().uuid(),
    groups: z
      .array(
        z.object({
          id: z.string().uuid(),
          cardId: z.string().uuid(),
          boardId: z.string().uuid(),
          title: z.string(),
          position: z.number(),
          createdAt: z.string().datetime(),
          updatedAt: z.string().datetime(),
        }),
      )
      .default([]),
    items: z.array(checklistItemRecordSchema),
    checklistDone: z.number().int().min(0),
    checklistTotal: z.number().int().min(0),
  }),
  // Phase 3f (additive, still v2): rule CRUD carries the full rule so
  // an open Automations panel and the column indicators update live.
  // Automation *effects* reuse card.moved / card.updated /
  // card.archived above, each followed by its activity entry, so
  // clients apply them exactly like a person's edit.
  z.object({
    ...sequenced,
    type: z.literal("automation.created"),
    automation: automationRecordSchema,
  }),
  z.object({
    ...sequenced,
    type: z.literal("automation.updated"),
    automation: automationRecordSchema,
  }),
  z.object({
    ...sequenced,
    type: z.literal("automation.deleted"),
    automationId: z.string().uuid(),
  }),
  // Phase 3a (additive, still v2): every recorded mutation is followed
  // by its activity entry as the next sequenced event, so open panels
  // update live without a separate channel or sequence.
  z.object({
    ...sequenced,
    type: z.literal("rich.updated"),
    cardId: z.string().uuid().nullable(),
    kind: z.enum([
      "attachment",
      "dependency",
      "custom_field",
      "checklist_group",
    ]),
  }),
  z.object({
    ...sequenced,
    type: z.literal("activity.created"),
    activity: activityEntrySchema,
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
