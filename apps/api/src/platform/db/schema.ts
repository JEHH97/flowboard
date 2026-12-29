import type {
  AutomationAction,
  AutomationConditions,
  AutomationTrigger,
} from "@flowboard/shared";
import {
  pgTable,
  text,
  timestamp,
  uuid,
  doublePrecision,
  integer,
  bigint,
  primaryKey,
  index,
  uniqueIndex,
  jsonb,
  boolean,
  check,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

export const users = pgTable("users", {
  id: uuid("id").defaultRandom().primaryKey(),
  email: text("email").notNull().unique(),
  // Null only while an account is pending email activation.
  passwordHash: text("password_hash"),
  emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
  displayName: text("display_name").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  // Ephemeral demo sandbox sessions only. demoExpiresAt is the
  // effective expiry (idle deadline capped by the absolute one);
  // when it passes, the session is dead and cleanup deletes the
  // user and its boards.
  demoExpiresAt: timestamp("demo_expires_at", { withTimezone: true }),
  demoLastActivityAt: timestamp("demo_last_activity_at", {
    withTimezone: true,
  }),
  demoAbsoluteExpiresAt: timestamp("demo_absolute_expires_at", {
    withTimezone: true,
  }),
});
export const workspaces = pgTable("workspaces", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  ownerId: uuid("owner_id")
    .references(() => users.id)
    .notNull(),
});
export const boards = pgTable(
  "boards",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id)
      .notNull(),
    name: text("name").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    realtimeSeq: bigint("realtime_seq", { mode: "number" })
      .notNull()
      .default(0),
  },
  (table) => [index("boards_workspace_id_idx").on(table.workspaceId)],
);
export const memberships = pgTable(
  "memberships",
  {
    userId: uuid("user_id")
      .references(() => users.id)
      .notNull(),
    boardId: uuid("board_id")
      .references(() => boards.id, { onDelete: "cascade" })
      .notNull(),
    role: text("role").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.boardId] }),
    index("memberships_board_id_idx").on(table.boardId),
  ],
);
export const invitations = pgTable(
  "invitations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    boardId: uuid("board_id")
      .references(() => boards.id, { onDelete: "cascade" })
      .notNull(),
    email: text("email").notNull(),
    role: text("role").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at").notNull(),
  },
  (table) => [index("invitations_board_id_idx").on(table.boardId)],
);
export const boardLabels = pgTable(
  "board_labels",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    boardId: uuid("board_id")
      .references(() => boards.id, { onDelete: "cascade" })
      .notNull(),
    name: text("name").notNull(),
    color: text("color").notNull(),
  },
  (table) => [
    uniqueIndex("board_labels_board_name_unique").on(table.boardId, table.name),
  ],
);
export const columns = pgTable(
  "columns",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    boardId: uuid("board_id")
      .references(() => boards.id, { onDelete: "cascade" })
      .notNull(),
    name: text("name").notNull(),
    order: doublePrecision("order").notNull(),
    version: integer("version").notNull().default(1),
    wipLimit: integer("wip_limit"),
    // Phase 3d: archived columns leave the active board with their
    // cards untouched, so restoring brings the whole column back.
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    archivedBy: uuid("archived_by").references(() => users.id, {
      onDelete: "set null",
    }),
  },
  (table) => [
    index("columns_board_order_idx").on(table.boardId, table.order),
    index("columns_board_archived_idx").on(
      table.boardId,
      table.archivedAt,
      table.order,
      table.id,
    ),
  ],
);
export const cards = pgTable(
  "cards",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    columnId: uuid("column_id")
      .references(() => columns.id, { onDelete: "cascade" })
      .notNull(),
    title: text("title").notNull(),
    description: text("description"),
    order: doublePrecision("order").notNull(),
    version: integer("version").notNull().default(1),
    assigneeId: uuid("assignee_id").references(() => users.id),
    priority: text("priority")
      .$type<"none" | "low" | "medium" | "high" | "urgent">()
      .notNull()
      .default("none"),
    startDate: timestamp("start_date", { withTimezone: true }),
    dueDate: timestamp("due_date"),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
    // Phase 3d: archived cards keep order/comments/checklist/labels
    // and restore into their original slot.
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    archivedBy: uuid("archived_by").references(() => users.id, {
      onDelete: "set null",
    }),
  },
  (table) => [
    index("cards_column_order_idx").on(table.columnId, table.order),
    index("cards_assignee_id_idx").on(table.assigneeId),
    index("cards_column_archived_idx").on(
      table.columnId,
      table.archivedAt,
      table.order,
      table.id,
    ),
  ],
);
export const cardLabels = pgTable(
  "card_labels",
  {
    cardId: uuid("card_id")
      .references(() => cards.id, { onDelete: "cascade" })
      .notNull(),
    labelId: uuid("label_id")
      .references(() => boardLabels.id, { onDelete: "cascade" })
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.cardId, table.labelId] }),
    index("card_labels_label_id_idx").on(table.labelId),
  ],
);
export const refreshSessions = pgTable(
  "refresh_sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .references(() => users.id)
      .notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at").notNull(),
    revokedAt: timestamp("revoked_at"),
  },
  (table) => [index("refresh_sessions_user_id_idx").on(table.userId)],
);

export const authEmailTokens = pgTable(
  "auth_email_tokens",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    purpose: text("purpose")
      .$type<"verify_email" | "password_reset">()
      .notNull(),
    email: text("email").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("auth_email_tokens_user_purpose_created_idx").on(
      table.userId,
      table.purpose,
      table.createdAt.desc(),
    ),
    index("auth_email_tokens_expires_idx").on(table.expiresAt),
    check(
      "auth_email_tokens_purpose_check",
      sql`${table.purpose} in ('verify_email', 'password_reset')`,
    ),
  ],
);

export const consumedSocketTickets = pgTable(
  "consumed_socket_tickets",
  {
    jti: uuid("jti").primaryKey(),
    boardId: uuid("board_id").notNull(),
    userId: uuid("user_id").notNull(),
    consumedAt: timestamp("consumed_at").defaultNow().notNull(),
    expiresAt: timestamp("expires_at").notNull(),
  },
  (table) => [index("consumed_socket_tickets_expires_idx").on(table.expiresAt)],
);

export const boardActivity = pgTable(
  "board_activity",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    boardId: uuid("board_id")
      .references(() => boards.id, { onDelete: "cascade" })
      .notNull(),
    // Nullable: history survives account deletion, and seeded entries
    // may have no single actor. actorName is the display snapshot.
    actorId: uuid("actor_id").references(() => users.id, {
      onDelete: "set null",
    }),
    actorName: text("actor_name"),
    entityType: text("entity_type").notNull(),
    // No FK on purpose: the entry must outlive the deleted entity.
    entityId: uuid("entity_id").notNull(),
    action: text("action").notNull(),
    metadata: jsonb("metadata")
      .$type<Record<string, string | number | boolean | null | string[]>>()
      .notNull()
      .default({}),
    seq: bigint("seq", { mode: "number" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("board_activity_board_created_idx").on(
      table.boardId,
      table.createdAt.desc(),
      table.id.desc(),
    ),
    index("board_activity_entity_created_idx").on(
      table.entityId,
      table.createdAt.desc(),
      table.id.desc(),
    ),
  ],
);

export const cardComments = pgTable(
  "card_comments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    cardId: uuid("card_id")
      .references(() => cards.id, { onDelete: "cascade" })
      .notNull(),
    // Denormalised from the card's column so board-scoped counts and
    // permission checks never join through columns.
    boardId: uuid("board_id")
      .references(() => boards.id, { onDelete: "cascade" })
      .notNull(),
    authorId: uuid("author_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    body: text("body").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    editedAt: timestamp("edited_at", { withTimezone: true }),
  },
  (table) => [
    index("card_comments_card_created_idx").on(
      table.cardId,
      table.createdAt.asc(),
      table.id.asc(),
    ),
    index("card_comments_board_idx").on(table.boardId),
    index("card_comments_author_created_idx").on(
      table.authorId,
      table.createdAt.desc(),
    ),
  ],
);

export const commentMentions = pgTable(
  "comment_mentions",
  {
    commentId: uuid("comment_id")
      .references(() => cardComments.id, { onDelete: "cascade" })
      .notNull(),
    userId: uuid("user_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.commentId, table.userId] }),
    index("comment_mentions_user_idx").on(table.userId),
  ],
);

export const checklists = pgTable(
  "checklists",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    cardId: uuid("card_id")
      .references(() => cards.id, { onDelete: "cascade" })
      .notNull(),
    boardId: uuid("board_id")
      .references(() => boards.id, { onDelete: "cascade" })
      .notNull(),
    title: text("title").notNull(),
    position: doublePrecision("position").notNull().default(1024),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("checklists_card_position_idx").on(
      table.cardId,
      table.position,
      table.id,
    ),
  ],
);

export const checklistItems = pgTable(
  "checklist_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    cardId: uuid("card_id")
      .references(() => cards.id, { onDelete: "cascade" })
      .notNull(),
    // Denormalised from the card's column so board-scoped progress
    // aggregates never join through columns (same as card_comments).
    boardId: uuid("board_id")
      .references(() => boards.id, { onDelete: "cascade" })
      .notNull(),
    checklistId: uuid("checklist_id").references(() => checklists.id, {
      onDelete: "cascade",
    }),
    title: text("title").notNull(),
    done: boolean("done").notNull().default(false),
    // Who completed the item; history survives account deletion.
    doneBy: uuid("done_by").references(() => users.id, {
      onDelete: "set null",
    }),
    doneAt: timestamp("done_at", { withTimezone: true }),
    order: doublePrecision("order").notNull(),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("checklist_items_card_order_idx").on(
      table.cardId,
      table.order.asc(),
      table.id.asc(),
    ),
    index("checklist_items_board_idx").on(table.boardId),
  ],
);

export const boardAutomations = pgTable(
  "board_automations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    boardId: uuid("board_id")
      .references(() => boards.id, { onDelete: "cascade" })
      .notNull(),
    // JSONB shapes validated by the shared Zod schemas on every write;
    // the types here are those schemas' inferred types.
    trigger: jsonb("trigger").$type<AutomationTrigger>().notNull(),
    conditions: jsonb("conditions").$type<AutomationConditions>().notNull(),
    action: jsonb("action").$type<AutomationAction>().notNull(),
    enabled: boolean("enabled").notNull().default(true),
    // Set by the engine when a referenced column/label/person
    // disappears; shown in the panel next to the switched-off rule.
    disabledReason: text("disabled_reason"),
    position: doublePrecision("position").notNull(),
    createdBy: uuid("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("board_automations_board_position_idx").on(
      table.boardId,
      table.position.asc(),
      table.createdAt.asc(),
      table.id.asc(),
    ),
  ],
);

export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    boardId: uuid("board_id").references(() => boards.id, {
      onDelete: "cascade",
    }),
    cardId: uuid("card_id").references(() => cards.id, { onDelete: "cascade" }),
    actorId: uuid("actor_id").references(() => users.id, {
      onDelete: "set null",
    }),
    actorName: text("actor_name"),
    type: text("type").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    groupKey: text("group_key").notNull(),
    dedupeKey: text("dedupe_key"),
    count: integer("count").notNull().default(1),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("notifications_user_unread_idx").on(
      table.userId,
      table.readAt,
      table.updatedAt.desc(),
      table.id.desc(),
    ),
    uniqueIndex("notifications_dedupe_idx").on(table.userId, table.dedupeKey),
    index("notifications_group_idx").on(
      table.userId,
      table.groupKey,
      table.readAt,
    ),
  ],
);
export const ownershipTransfers = pgTable(
  "ownership_transfers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    boardId: uuid("board_id")
      .references(() => boards.id, { onDelete: "cascade" })
      .notNull(),
    fromUserId: uuid("from_user_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    toUserId: uuid("to_user_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    status: text("status").notNull().default("pending"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (table) => [
    index("ownership_transfers_to_idx").on(
      table.toUserId,
      table.status,
      table.expiresAt,
    ),
  ],
);
export const userPreferences = pgTable("user_preferences", {
  userId: uuid("user_id")
    .references(() => users.id, { onDelete: "cascade" })
    .primaryKey(),
  locale: text("locale").notNull().default("en"),
  onboardingDismissed: boolean("onboarding_dismissed").notNull().default(false),
  onboardingSteps: jsonb("onboarding_steps")
    .$type<Record<string, boolean>>()
    .notNull()
    .default({}),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});
export const userTemplates = pgTable(
  "user_templates",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerId: uuid("owner_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    boardId: uuid("board_id").references(() => boards.id, {
      onDelete: "cascade",
    }),
    scope: text("scope").notNull().default("private"),
    kind: text("kind").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("user_templates_owner_idx").on(table.ownerId, table.updatedAt.desc()),
    index("user_templates_board_idx").on(
      table.boardId,
      table.scope,
      table.updatedAt.desc(),
    ),
  ],
);
export const cardLinks = pgTable(
  "card_links",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    boardId: uuid("board_id")
      .references(() => boards.id, { onDelete: "cascade" })
      .notNull(),
    cardId: uuid("card_id")
      .references(() => cards.id, { onDelete: "cascade" })
      .notNull(),
    url: text("url").notNull(),
    title: text("title").notNull().default(""),
    createdBy: uuid("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [index("card_links_card_idx").on(table.cardId, table.createdAt)],
);
export const boardEventLog = pgTable(
  "board_event_log",
  {
    boardId: uuid("board_id")
      .references(() => boards.id, { onDelete: "cascade" })
      .notNull(),
    seq: integer("seq").notNull(),
    event: jsonb("event").$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [primaryKey({ columns: [table.boardId, table.seq] })],
);
export const jobs = pgTable(
  "jobs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    type: text("type").notNull(),
    payload: jsonb("payload")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    status: text("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(5),
    runAt: timestamp("run_at", { withTimezone: true }).defaultNow().notNull(),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    lockedBy: text("locked_by"),
    lastError: text("last_error"),
    dedupeKey: text("dedupe_key"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("jobs_ready_idx").on(table.status, table.runAt, table.createdAt),
  ],
);
export const apiTokens = pgTable("api_tokens", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: uuid("user_id")
    .references(() => users.id, { onDelete: "cascade" })
    .notNull(),
  name: text("name").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  scopes: text("scopes").array().notNull().default(["read"]),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});
export const webhooks = pgTable("webhooks", {
  id: uuid("id").defaultRandom().primaryKey(),
  boardId: uuid("board_id")
    .references(() => boards.id, { onDelete: "cascade" })
    .notNull(),
  createdBy: uuid("created_by").references(() => users.id, {
    onDelete: "set null",
  }),
  url: text("url").notNull(),
  secret: text("secret").notNull(),
  events: text("events").array().notNull().default(["*"]),
  enabled: boolean("enabled").notNull().default(true),
  lastStatus: integer("last_status"),
  lastError: text("last_error"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});
export const cardButtons = pgTable("card_buttons", {
  id: uuid("id").defaultRandom().primaryKey(),
  boardId: uuid("board_id")
    .references(() => boards.id, { onDelete: "cascade" })
    .notNull(),
  name: text("name").notNull(),
  action: jsonb("action").$type<Record<string, unknown>>().notNull(),
  position: doublePrecision("position").notNull().default(1024),
  createdBy: uuid("created_by").references(() => users.id, {
    onDelete: "set null",
  }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const cardDependencies = pgTable(
  "card_dependencies",
  {
    boardId: uuid("board_id")
      .references(() => boards.id, { onDelete: "cascade" })
      .notNull(),
    cardId: uuid("card_id")
      .references(() => cards.id, { onDelete: "cascade" })
      .notNull(),
    dependsOnCardId: uuid("depends_on_card_id")
      .references(() => cards.id, { onDelete: "cascade" })
      .notNull(),
    createdBy: uuid("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.cardId, table.dependsOnCardId] }),
    index("card_dependencies_board_idx").on(table.boardId),
  ],
);
export const customFields = pgTable(
  "custom_fields",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    boardId: uuid("board_id")
      .references(() => boards.id, { onDelete: "cascade" })
      .notNull(),
    name: text("name").notNull(),
    type: text("type").$type<"text" | "number" | "select" | "date">().notNull(),
    options: jsonb("options").$type<string[]>().notNull().default([]),
    position: doublePrecision("position").notNull().default(1024),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("custom_fields_board_position_idx").on(
      table.boardId,
      table.position,
      table.id,
    ),
  ],
);
export const cardCustomValues = pgTable(
  "card_custom_values",
  {
    cardId: uuid("card_id")
      .references(() => cards.id, { onDelete: "cascade" })
      .notNull(),
    fieldId: uuid("field_id")
      .references(() => customFields.id, { onDelete: "cascade" })
      .notNull(),
    boardId: uuid("board_id")
      .references(() => boards.id, { onDelete: "cascade" })
      .notNull(),
    value: jsonb("value").$type<string | number>().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.cardId, table.fieldId] }),
    index("card_custom_values_board_idx").on(table.boardId),
  ],
);
export const cardAttachments = pgTable(
  "card_attachments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    boardId: uuid("board_id")
      .references(() => boards.id, { onDelete: "cascade" })
      .notNull(),
    cardId: uuid("card_id")
      .references(() => cards.id, { onDelete: "cascade" })
      .notNull(),
    fileName: text("file_name").notNull(),
    contentType: text("content_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    sha256: text("sha256").notNull(),
    storageKey: text("storage_key").notNull().unique(),
    uploadedBy: uuid("uploaded_by").references(() => users.id, {
      onDelete: "set null",
    }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("card_attachments_card_idx").on(table.cardId, table.createdAt),
    index("card_attachments_board_idx").on(table.boardId),
  ],
);
