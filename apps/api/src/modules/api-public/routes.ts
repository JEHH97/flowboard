import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, gt, isNull, or, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  activityActionSchema,
  createCardSchema,
  updateCardSchema,
} from "@flowboard/shared";
import type { ApiConfig } from "../../platform/config.js";
import { db } from "../../platform/db/index.js";
import {
  apiTokens,
  boards,
  cardButtons,
  cards,
  columns,
  memberships,
  webhooks,
} from "../../platform/db/schema.js";
import {
  ApiError,
  badRequest,
  conflict,
  forbidden,
  notFound,
} from "../../platform/errors.js";
import {
  authenticate,
  getRole,
  parseBody,
  requireNotDemoAccount,
  requireRole,
  requireVerifiedEmail,
  userId,
} from "../../platform/http/helpers.js";
import { loadBoard } from "../boards/service.js";
import {
  finalizePendingMutations,
  publishFinalizedMutations,
  publishMutationWithActivity,
  recordActivity,
  type PendingMutation,
} from "../activity/service.js";
import { runAutomations } from "../automations/service.js";
import {
  moveCard,
  nextCardOrder,
  resolveLabelIds,
  setCardLabels,
  withLabels,
} from "../cards/service.js";
import { archiveCard } from "../archive/service.js";
import { createChecklistItem } from "../checklists/service.js";
import { notify, publishNotifications } from "../notifications/service.js";
import {
  allocateBoardSeq,
  type RealtimeHub,
} from "../../platform/realtime/hub.js";
import { assertPublicWebhookUrl } from "../webhooks/service.js";

const hashToken = (token: string) =>
  createHash("sha256").update(token).digest("hex");
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

async function apiUser(request: FastifyRequest, scope: "read" | "write") {
  const header = request.headers.authorization ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token.startsWith("fb_"))
    throw new ApiError(401, "UNAUTHORIZED", "API token required");
  const [row] = await db
    .select()
    .from(apiTokens)
    .where(
      and(
        eq(apiTokens.tokenHash, hashToken(token)),
        isNull(apiTokens.revokedAt),
      ),
    )
    .limit(1);
  if (!row || (row.expiresAt && row.expiresAt < new Date()))
    throw new ApiError(401, "UNAUTHORIZED", "Invalid or expired API token");
  if (!row.scopes.includes(scope) && !row.scopes.includes("write"))
    throw new ApiError(403, "FORBIDDEN", `Token lacks ${scope} scope`);
  // Opportunistic purge so the in-memory bucket map cannot grow
  // without bound across token churn.
  if (rateBuckets.size > 1000) {
    const now = Date.now();
    for (const [id, entry] of rateBuckets)
      if (entry.resetAt < now) rateBuckets.delete(id);
  }
  const bucket = rateBuckets.get(row.id) ?? {
    count: 0,
    resetAt: Date.now() + 60_000,
  };
  if (bucket.resetAt < Date.now()) {
    bucket.count = 0;
    bucket.resetAt = Date.now() + 60_000;
  }
  bucket.count += 1;
  rateBuckets.set(row.id, bucket);
  if (bucket.count > 300)
    throw new ApiError(429, "RATE_LIMITED", "API token rate limit exceeded");
  void db
    .update(apiTokens)
    .set({ lastUsedAt: new Date() })
    .where(eq(apiTokens.id, row.id))
    .catch(() => undefined);
  return row.userId;
}

export function registerApiPublicRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  realtime: RealtimeHub,
) {
  // Token management (cookie session)
  app.get("/api-tokens", authenticate, async (request) => {
    const rows = await db
      .select({
        id: apiTokens.id,
        name: apiTokens.name,
        scopes: apiTokens.scopes,
        lastUsedAt: apiTokens.lastUsedAt,
        expiresAt: apiTokens.expiresAt,
        revokedAt: apiTokens.revokedAt,
        createdAt: apiTokens.createdAt,
      })
      .from(apiTokens)
      .where(eq(apiTokens.userId, userId(request)))
      .orderBy(desc(apiTokens.createdAt));
    return { items: rows };
  });
  app.post("/api-tokens", authenticate, async (request, reply) => {
    const user = userId(request);
    await requireNotDemoAccount(user);
    await requireVerifiedEmail(config, user);
    const parsed = parseBody(
      z.object({
        name: z.string().trim().min(1).max(80),
        scopes: z
          .array(z.enum(["read", "write"]))
          .min(1)
          .default(["read"]),
        // Bounded lifetime: a leaked token must not be valid for a
        // decade. 365 days is the maximum selectable expiry and
        // 90 days the default when none is chosen — there is no
        // never-expiring token any more.
        expiresInDays: z.number().int().min(1).max(365).default(90),
      }),
      request.body,
      "Invalid token",
    );
    const token = `fb_${randomBytes(32).toString("base64url")}`;
    const row = await db.transaction(async (tx) => {
      // Serialise per user so the active-token cap is exact under
      // concurrent creation.
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${`api-tokens:${user}`}))`,
      );
      const [countRow] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(apiTokens)
        .where(
          and(
            eq(apiTokens.userId, user),
            isNull(apiTokens.revokedAt),
            or(
              isNull(apiTokens.expiresAt),
              gt(apiTokens.expiresAt, new Date()),
            ),
          ),
        );
      if ((countRow?.count ?? 0) >= 10)
        throw conflict(
          "You already have 10 active API tokens (the maximum). Revoke one before creating more.",
        );
      const [created] = await tx
        .insert(apiTokens)
        .values({
          userId: user,
          name: parsed.name,
          tokenHash: hashToken(token),
          scopes: parsed.scopes,
          expiresAt: new Date(Date.now() + parsed.expiresInDays * 86_400_000),
        })
        .returning();
      if (!created) throw new Error("Could not create API token");
      return created;
    });
    return reply.code(201).send({ ...row, tokenHash: undefined, token });
  });
  app.delete("/api-tokens/:tokenId", authenticate, async (request, reply) => {
    await requireNotDemoAccount(userId(request));
    const { tokenId } = request.params as { tokenId: string };
    rateBuckets.delete(tokenId);
    await db
      .update(apiTokens)
      .set({ revokedAt: new Date() })
      .where(
        and(eq(apiTokens.id, tokenId), eq(apiTokens.userId, userId(request))),
      );
    return reply.code(204).send();
  });

  // Public REST API v1
  app.get("/api/v1/boards", async (request) => {
    const user = await apiUser(request, "read");
    return db
      .select({ id: boards.id, name: boards.name, role: memberships.role })
      .from(boards)
      .innerJoin(memberships, eq(boards.id, memberships.boardId))
      .where(eq(memberships.userId, user));
  });
  app.get("/api/v1/boards/:boardId", async (request) => {
    const user = await apiUser(request, "read");
    const { boardId } = request.params as { boardId: string };
    const role = await requireRole(user, boardId, "read");
    const board = await loadBoard(boardId, role);
    if (!board) throw notFound("Board not found");
    return board;
  });
  app.post("/api/v1/boards/:boardId/cards", async (request, reply) => {
    const user = await apiUser(request, "write");
    const { boardId } = request.params as { boardId: string };
    await requireRole(user, boardId, "create");
    const parsed = parseBody(createCardSchema, request.body, "Invalid card");
    const result = await db.transaction(async (tx) => {
      const [column] = await tx
        .select()
        .from(columns)
        .where(
          and(eq(columns.id, parsed.columnId), eq(columns.boardId, boardId)),
        )
        .limit(1)
        .for("update");
      if (!column || column.archivedAt) throw badRequest("Column not in board");
      if (parsed.assigneeId) {
        const [member] = await tx
          .select()
          .from(memberships)
          .where(
            and(
              eq(memberships.boardId, boardId),
              eq(memberships.userId, parsed.assigneeId),
            ),
          )
          .limit(1);
        if (!member) throw badRequest("Assignee not in board");
      }
      const labelIds = await resolveLabelIds(tx, boardId, parsed.labels);
      const [created] = await tx
        .insert(cards)
        .values({
          columnId: parsed.columnId,
          title: parsed.title,
          description: parsed.description ?? null,
          priority: parsed.priority ?? "none",
          startDate: parsed.startDate ? new Date(parsed.startDate) : null,
          dueDate: parsed.dueDate ? new Date(parsed.dueDate) : null,
          assigneeId: parsed.assigneeId ?? null,
          order: await nextCardOrder(tx, parsed.columnId),
        })
        .returning();
      if (!created) throw new Error("Could not create card");
      await setCardLabels(tx, created.id, labelIds);
      const card = await withLabels(tx, created);
      const pending: PendingMutation[] = [
        {
          event: { type: "card.created", card },
          activity: {
            boardId,
            actorId: user,
            entityType: "card",
            entityId: card.id,
            action: "card.created",
            metadata: {
              title: card.title,
              columnId: column.id,
              columnName: column.name,
            },
          },
        },
      ];
      const run = await runAutomations(tx, {
        boardId,
        actorId: user,
        cardId: card.id,
        event: { type: "card.entered_column", columnId: column.id },
      });
      pending.push(...run.pending);
      const events = await finalizePendingMutations(tx, boardId, pending);
      const finalCard = run.card ?? card;
      const notification = finalCard.assigneeId
        ? await notify(tx, {
            userId: finalCard.assigneeId,
            boardId,
            cardId: finalCard.id,
            actorId: user,
            type: "assigned",
            title: "Card assigned to you",
            body: finalCard.title,
            groupKey: `assigned:${finalCard.id}`,
          })
        : null;
      return {
        card: finalCard,
        events,
        notifications: notification ? [notification] : [],
      };
    });
    await publishFinalizedMutations(realtime, boardId, user, result.events);
    await publishNotifications(realtime, result.notifications);
    return reply.code(201).send(result.card);
  });
  app.patch("/api/v1/boards/:boardId/cards/:cardId", async (request) => {
    const user = await apiUser(request, "write");
    const { boardId, cardId } = request.params as {
      boardId: string;
      cardId: string;
    };
    await requireRole(user, boardId, "update");
    const parsed = parseBody(
      updateCardSchema,
      request.body,
      "Invalid card update",
    );
    const result = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select({
          card: cards,
          columnName: columns.name,
          columnArchivedAt: columns.archivedAt,
        })
        .from(cards)
        .innerJoin(columns, eq(cards.columnId, columns.id))
        .where(and(eq(cards.id, cardId), eq(columns.boardId, boardId)))
        .limit(1)
        .for("update", { of: cards });
      if (!existing || existing.card.archivedAt || existing.columnArchivedAt)
        throw notFound("Card not found");
      if (
        parsed.version !== undefined &&
        parsed.version !== existing.card.version
      )
        throw conflict("Card changed elsewhere. Reload it to see the latest.");
      if (parsed.assigneeId) {
        const [member] = await tx
          .select()
          .from(memberships)
          .where(
            and(
              eq(memberships.boardId, boardId),
              eq(memberships.userId, parsed.assigneeId),
            ),
          )
          .limit(1);
        if (!member) throw badRequest("Assignee not in board");
      }
      const labelIds =
        parsed.labels === undefined
          ? undefined
          : await resolveLabelIds(tx, boardId, parsed.labels);
      const { dueDate, startDate, ...patch } = parsed;
      delete patch.labels;
      delete patch.version;
      const nextStart =
        startDate === undefined
          ? existing.card.startDate
          : startDate
            ? new Date(startDate)
            : null;
      const nextDue =
        dueDate === undefined
          ? existing.card.dueDate
          : dueDate
            ? new Date(dueDate)
            : null;
      if (nextStart && nextDue && nextStart > nextDue)
        throw conflict("Start date must be before due date");
      const [row] = await tx
        .update(cards)
        .set({
          ...patch,
          ...(dueDate !== undefined ? { dueDate: nextDue } : {}),
          ...(startDate !== undefined ? { startDate: nextStart } : {}),
          version: sql`${cards.version} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(cards.id, cardId))
        .returning();
      if (!row) throw notFound("Card not found");
      if (labelIds !== undefined) await setCardLabels(tx, cardId, labelIds);
      const updated = await withLabels(tx, row);
      const seq = await allocateBoardSeq(tx, boardId, 2);
      if (seq === null) throw notFound("Board not found");
      const activity = await recordActivity(tx, {
        boardId,
        actorId: user,
        entityType: "card",
        entityId: cardId,
        action: "card.updated",
        metadata: {
          title: updated.title,
          previousTitle: existing.card.title,
          columnId: existing.card.columnId,
          columnName: existing.columnName,
          changedFields: Object.keys(parsed),
        },
        seq: seq + 1,
      });
      const notification =
        parsed.assigneeId !== undefined &&
        parsed.assigneeId !== existing.card.assigneeId &&
        updated.assigneeId
          ? await notify(tx, {
              userId: updated.assigneeId,
              boardId,
              cardId,
              actorId: user,
              type: "assigned",
              title: "Card assigned to you",
              body: updated.title,
              groupKey: `assigned:${cardId}`,
            })
          : null;
      return {
        updated,
        seq,
        activity,
        notifications: notification ? [notification] : [],
      };
    });
    await publishMutationWithActivity(
      realtime,
      boardId,
      result.seq,
      user,
      { type: "card.updated", card: result.updated },
      result.activity,
    );
    await publishNotifications(realtime, result.notifications);
    return result.updated;
  });
  app.get("/api/v1/openapi.json", async () => ({
    openapi: "3.1.0",
    info: {
      title: "Flowboard API",
      version: "1.0.0",
      description:
        "Personal-token REST API. Bearer token fb_… with read/write scopes.",
    },
    paths: {
      "/api/v1/boards": {
        get: { summary: "List your boards", security: [{ bearerAuth: [] }] },
      },
      "/api/v1/boards/{boardId}": {
        get: {
          summary: "Board snapshot (first page per column)",
          security: [{ bearerAuth: [] }],
        },
      },
      "/api/v1/boards/{boardId}/cards": {
        post: {
          summary: "Create a card (write scope)",
          security: [{ bearerAuth: [] }],
          requestBody: {
            required: true,
            content: {
              "application/json": { schema: z.toJSONSchema(createCardSchema) },
            },
          },
        },
      },
      "/api/v1/boards/{boardId}/cards/{cardId}": {
        patch: {
          summary: "Update a card (write scope)",
          security: [{ bearerAuth: [] }],
          requestBody: {
            required: true,
            content: {
              "application/json": { schema: z.toJSONSchema(updateCardSchema) },
            },
          },
        },
      },
    },
    components: {
      securitySchemes: { bearerAuth: { type: "http", scheme: "bearer" } },
    },
  }));

  // Webhooks CRUD (board owner only: a webhook exfiltrates board
  // activity to an external URL, so editors/viewers neither list,
  // create nor delete them; secret shown once at creation).
  app.get("/boards/:boardId/webhooks", authenticate, async (request) => {
    const { boardId } = request.params as { boardId: string };
    const role = await requireRole(userId(request), boardId, "read");
    if (role !== "owner")
      throw forbidden("Only the board owner can manage webhooks");
    const rows = await db
      .select()
      .from(webhooks)
      .where(eq(webhooks.boardId, boardId));
    return { items: rows.map((r) => ({ ...r, secret: undefined })) };
  });
  app.post(
    "/boards/:boardId/webhooks",
    authenticate,
    async (request, reply) => {
      if (!config.webhooksEnabled)
        throw badRequest("Webhooks are disabled on this instance");
      const { boardId } = request.params as { boardId: string };
      const user = userId(request);
      await requireNotDemoAccount(user);
      await requireVerifiedEmail(config, user);
      const role = await requireRole(user, boardId, "read");
      if (role !== "owner")
        throw forbidden("Only the board owner can manage webhooks");
      const parsed = parseBody(
        z.object({
          url: z.string().trim().url().max(2048),
          // Only activity actions the dispatcher can actually emit
          // (plus "*"), never arbitrary strings.
          events: z
            .array(z.enum(["*", ...activityActionSchema.options]))
            .min(1)
            .max(50)
            .default(["*"]),
        }),
        request.body,
        "Invalid webhook",
      );
      // Cap pre-check before the (DNS-resolving) URL validation so a
      // full board fails fast; the transaction re-checks exactly.
      const [existing] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(webhooks)
        .where(eq(webhooks.boardId, boardId));
      if ((existing?.count ?? 0) >= 10)
        throw conflict(
          "This board already has 10 webhooks (the maximum). Delete one before adding more.",
        );
      await assertPublicWebhookUrl(parsed.url).catch((e: Error) => {
        throw badRequest(e.message);
      });
      const secret = randomBytes(32).toString("hex");
      const row = await db.transaction(async (tx) => {
        const [board] = await tx
          .select({ id: boards.id })
          .from(boards)
          .where(eq(boards.id, boardId))
          .limit(1)
          .for("update");
        if (!board) throw notFound("Board not found");
        const [countRow] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(webhooks)
          .where(eq(webhooks.boardId, boardId));
        if ((countRow?.count ?? 0) >= 10)
          throw conflict(
            "This board already has 10 webhooks (the maximum). Delete one before adding more.",
          );
        const [created] = await tx
          .insert(webhooks)
          .values({
            boardId,
            createdBy: user,
            url: parsed.url,
            secret,
            events: parsed.events,
          })
          .returning();
        if (!created) throw new Error("Could not create webhook");
        return created;
      });
      return reply.code(201).send(row);
    },
  );
  app.delete(
    "/boards/:boardId/webhooks/:webhookId",
    authenticate,
    async (request, reply) => {
      const { boardId, webhookId } = request.params as {
        boardId: string;
        webhookId: string;
      };
      await requireNotDemoAccount(userId(request));
      const role = await requireRole(userId(request), boardId, "read");
      if (role !== "owner")
        throw forbidden("Only the board owner can manage webhooks");
      await db
        .delete(webhooks)
        .where(and(eq(webhooks.id, webhookId), eq(webhooks.boardId, boardId)));
      return reply.code(204).send();
    },
  );

  // Card action buttons
  const buttonAction = z.discriminatedUnion("type", [
    z.object({
      type: z.literal("move_to_column"),
      columnId: z.string().uuid(),
    }),
    z.object({
      type: z.literal("add_checklist"),
      items: z.array(z.string().trim().min(1).max(200)).min(1).max(100),
    }),
    z.object({
      type: z.literal("set_priority"),
      priority: z.enum(["none", "low", "medium", "high", "urgent"]),
    }),
    z.object({ type: z.literal("archive") }),
  ]);
  app.get("/boards/:boardId/card-buttons", authenticate, async (request) => {
    const { boardId } = request.params as { boardId: string };
    await requireRole(userId(request), boardId, "read");
    return {
      items: await db
        .select()
        .from(cardButtons)
        .where(eq(cardButtons.boardId, boardId)),
    };
  });
  app.post(
    "/boards/:boardId/card-buttons",
    authenticate,
    async (request, reply) => {
      const { boardId } = request.params as { boardId: string };
      const user = userId(request);
      await requireNotDemoAccount(user);
      await requireRole(user, boardId, "update");
      const parsed = parseBody(
        z.object({
          name: z.string().trim().min(1).max(60),
          action: buttonAction,
        }),
        request.body,
        "Invalid card button",
      );
      const row = await db.transaction(async (tx) => {
        const [board] = await tx
          .select({ id: boards.id })
          .from(boards)
          .where(eq(boards.id, boardId))
          .limit(1)
          .for("update");
        if (!board) throw notFound("Board not found");
        const [countRow] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(cardButtons)
          .where(eq(cardButtons.boardId, boardId));
        if ((countRow?.count ?? 0) >= 25)
          throw conflict(
            "This board already has 25 card buttons (the maximum). Delete one before adding more.",
          );
        const [created] = await tx
          .insert(cardButtons)
          .values({
            boardId,
            name: parsed.name,
            action: parsed.action as unknown as Record<string, unknown>,
            createdBy: user,
          })
          .returning();
        if (!created) throw new Error("Could not create card button");
        return created;
      });
      return reply.code(201).send(row);
    },
  );
  app.delete(
    "/boards/:boardId/card-buttons/:buttonId",
    authenticate,
    async (request, reply) => {
      const { boardId, buttonId } = request.params as {
        boardId: string;
        buttonId: string;
      };
      await requireNotDemoAccount(userId(request));
      await requireRole(userId(request), boardId, "update");
      await db
        .delete(cardButtons)
        .where(
          and(eq(cardButtons.id, buttonId), eq(cardButtons.boardId, boardId)),
        );
      return reply.code(204).send();
    },
  );
  app.post(
    "/boards/:boardId/cards/:cardId/buttons/:buttonId/run",
    authenticate,
    async (request) => {
      const { boardId, cardId, buttonId } = request.params as {
        boardId: string;
        cardId: string;
        buttonId: string;
      };
      const actor = userId(request);
      await requireRole(actor, boardId, "update");
      const [button] = await db
        .select()
        .from(cardButtons)
        .where(
          and(eq(cardButtons.id, buttonId), eq(cardButtons.boardId, boardId)),
        )
        .limit(1);
      if (!button) throw notFound("Card button not found");
      // A button is its creator's standing instruction: if they are
      // no longer an editor/owner it must not run (departure and
      // demotion also delete buttons; this covers any that remain).
      if (button.createdBy) {
        const creatorRole = await getRole(db, button.createdBy, boardId);
        if (creatorRole !== "owner" && creatorRole !== "editor")
          throw forbidden(
            "This card button's creator is no longer an editor on the board",
          );
      }
      const action = buttonAction.parse(button.action);
      const [existing] = await db
        .select({ card: cards, columnName: columns.name })
        .from(cards)
        .innerJoin(columns, eq(cards.columnId, columns.id))
        .where(and(eq(cards.id, cardId), eq(columns.boardId, boardId)))
        .limit(1);
      if (!existing) throw notFound("Card not found");
      if (action.type === "set_priority" && existing.card.archivedAt)
        throw conflict("Archived cards are read-only. Restore it first.");
      if (action.type === "archive") {
        const result = await archiveCard(boardId, cardId, actor);
        await publishMutationWithActivity(
          realtime,
          boardId,
          result.seq,
          actor,
          { type: "card.archived", cardId, columnId: result.columnId },
          result.activity,
        );
      } else if (action.type === "move_to_column") {
        const result = await moveCard(
          boardId,
          cardId,
          {
            columnId: action.columnId,
            beforeCardId: null,
            afterCardId: null,
            version: existing.card.version,
          },
          actor,
        );
        await publishFinalizedMutations(
          realtime,
          boardId,
          actor,
          result.events,
        );
      } else if (action.type === "add_checklist") {
        for (const title of action.items) {
          const result = await createChecklistItem(boardId, cardId, actor, {
            title,
          });
          await publishFinalizedMutations(
            realtime,
            boardId,
            actor,
            result.events,
          );
        }
      } else {
        const result = await db.transaction(async (tx) => {
          const [row] = await tx
            .update(cards)
            .set({
              priority: action.priority,
              version: sql`${cards.version} + 1`,
              updatedAt: new Date(),
            })
            .where(and(eq(cards.id, cardId), isNull(cards.archivedAt)))
            .returning();
          if (!row) throw conflict("Archived cards are read-only.");
          const updated = await withLabels(tx, row);
          const seq = await allocateBoardSeq(tx, boardId, 2);
          if (seq === null) throw notFound("Board not found");
          const activity = await recordActivity(tx, {
            boardId,
            actorId: actor,
            entityType: "card",
            entityId: cardId,
            action: "card.updated",
            metadata: {
              title: updated.title,
              columnId: existing.card.columnId,
              columnName: existing.columnName,
              changedFields: ["priority"],
            },
            seq: seq + 1,
          });
          return { updated, seq, activity };
        });
        await publishMutationWithActivity(
          realtime,
          boardId,
          result.seq,
          actor,
          { type: "card.updated", card: result.updated },
          result.activity,
        );
      }
      return { ok: true };
    },
  );
}
