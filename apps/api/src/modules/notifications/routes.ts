import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  lte,
  or,
  sql,
} from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { updatePreferencesSchema, type MyTask } from "@flowboard/shared";
import { isDemoEmail } from "../../platform/demo-account.js";
import { db } from "../../platform/db/index.js";
import {
  boardLabels,
  boards,
  cardComments,
  cardLabels,
  cards,
  columns,
  commentMentions,
  memberships,
  ownershipTransfers,
  userPreferences,
  users,
} from "../../platform/db/schema.js";
import {
  badRequest,
  conflict,
  forbidden,
  notFound,
} from "../../platform/errors.js";
import {
  authenticate,
  parseBody,
  parsePageLimit,
  requireNotDemoAccount,
  requireRole,
  userId,
} from "../../platform/http/helpers.js";
import {
  recordActivity,
  publishMutationWithActivity,
} from "../activity/service.js";
import {
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  notify,
  publishNotifications,
} from "./service.js";
import {
  allocateBoardSeq,
  type RealtimeHub,
} from "../../platform/realtime/hub.js";
import { disableDepartedCreatorArtifacts } from "../automations/service.js";

async function myTasks(user: string): Promise<MyTask[]> {
  const memberBoards = await db
    .select({ boardId: memberships.boardId })
    .from(memberships)
    .where(eq(memberships.userId, user));
  const boardIds = memberBoards.map((row) => row.boardId);
  if (!boardIds.length) return [];
  const mentioned = await db
    .select({ cardId: cardComments.cardId })
    .from(commentMentions)
    .innerJoin(cardComments, eq(commentMentions.commentId, cardComments.id))
    .where(eq(commentMentions.userId, user))
    .limit(1000);
  const participating = await db
    .select({ cardId: cardComments.cardId })
    .from(cardComments)
    .where(eq(cardComments.authorId, user))
    .limit(1000);
  const mentionedIds = new Set(mentioned.map((row) => row.cardId));
  const participatingIds = new Set(participating.map((row) => row.cardId));
  const relevantIds = [...new Set([...mentionedIds, ...participatingIds])];
  const rows = await db
    .select({
      card: cards,
      boardId: boards.id,
      boardName: boards.name,
      columnName: columns.name,
      labelName: boardLabels.name,
    })
    .from(cards)
    .innerJoin(columns, eq(cards.columnId, columns.id))
    .innerJoin(boards, eq(columns.boardId, boards.id))
    .leftJoin(cardLabels, eq(cardLabels.cardId, cards.id))
    .leftJoin(boardLabels, eq(boardLabels.id, cardLabels.labelId))
    .where(
      and(
        inArray(boards.id, boardIds),
        isNull(cards.archivedAt),
        isNull(columns.archivedAt),
        or(
          eq(cards.assigneeId, user),
          relevantIds.length ? inArray(cards.id, relevantIds) : sql`false`,
        ),
      ),
    )
    .orderBy(asc(cards.dueDate), desc(cards.updatedAt))
    .limit(2000);
  const byId = new Map<string, MyTask>();
  for (const row of rows) {
    let task = byId.get(row.card.id);
    if (!task) {
      task = {
        id: row.card.id,
        boardId: row.boardId,
        boardName: row.boardName,
        columnId: row.card.columnId,
        columnName: row.columnName,
        title: row.card.title,
        priority: (row.card.priority ?? "none") as MyTask["priority"],
        startDate: row.card.startDate?.toISOString() ?? null,
        dueDate: row.card.dueDate?.toISOString() ?? null,
        labels: [],
        reason:
          row.card.assigneeId === user
            ? "assigned"
            : mentionedIds.has(row.card.id)
              ? "mentioned"
              : "participating",
        updatedAt: row.card.updatedAt.toISOString(),
      };
      byId.set(task.id, task);
    }
    if (row.labelName && !task.labels.includes(row.labelName))
      task.labels.push(row.labelName);
  }
  return [...byId.values()]
    .sort((a, b) => {
      const ad = a.dueDate ? new Date(a.dueDate).getTime() : Infinity;
      const bd = b.dueDate ? new Date(b.dueDate).getTime() : Infinity;
      return ad - bd || b.updatedAt.localeCompare(a.updatedAt);
    })
    .slice(0, 500);
}

async function syncDueNotifications(user: string, realtime: RealtimeHub) {
  const soon = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const rows = await db
    .select({ card: cards, boardId: boards.id, boardName: boards.name })
    .from(cards)
    .innerJoin(columns, eq(cards.columnId, columns.id))
    .innerJoin(boards, eq(columns.boardId, boards.id))
    .innerJoin(
      memberships,
      and(eq(memberships.boardId, boards.id), eq(memberships.userId, user)),
    )
    .where(
      and(
        eq(cards.assigneeId, user),
        isNull(cards.archivedAt),
        isNull(columns.archivedAt),
        lte(cards.dueDate, soon),
      ),
    )
    .limit(100);
  const records = [];
  for (const row of rows) {
    if (!row.card.dueDate) continue;
    const overdue = row.card.dueDate.getTime() < Date.now();
    const day = row.card.dueDate.toISOString().slice(0, 10);
    const record = await notify(db, {
      userId: user,
      boardId: row.boardId,
      cardId: row.card.id,
      type: overdue ? "due_overdue" : "due_soon",
      title: overdue ? "Card overdue" : "Card due soon",
      body: `${row.card.title} · ${row.boardName}`,
      groupKey: `due:${row.card.id}:${overdue ? "overdue" : "soon"}`,
      dedupeKey: `due:${row.card.id}:${day}:${overdue ? "overdue" : "soon"}`,
    });
    if (record) records.push(record);
  }
  await publishNotifications(realtime, records);
  return records.length;
}

export function registerCollaborationRoutes(
  app: FastifyInstance,
  realtime: RealtimeHub,
) {
  app.get("/notifications", authenticate, async (request) => {
    const query = request.query as { limit?: string; cursor?: string };
    await syncDueNotifications(userId(request), realtime).catch(() => 0);
    return listNotifications(
      userId(request),
      parsePageLimit(query.limit, 30, 100),
      query.cursor,
    );
  });
  app.post(
    "/notifications/:notificationId/read",
    authenticate,
    async (request) => {
      // Demo identity/settings stay read-only in a sandbox.
      await requireNotDemoAccount(userId(request));
      const { notificationId } = request.params as { notificationId: string };
      const record = await markNotificationRead(
        userId(request),
        notificationId,
      );
      if (!record) throw notFound("Notification not found");
      return record;
    },
  );
  app.post("/notifications/read-all", authenticate, async (request) => {
    await requireNotDemoAccount(userId(request));
    await markAllNotificationsRead(userId(request));
    return { ok: true };
  });
  app.get("/my-tasks", authenticate, async (request) => ({
    items: await myTasks(userId(request)),
  }));
  app.get("/preferences", authenticate, async (request) => {
    const [row] = await db
      .select()
      .from(userPreferences)
      .where(eq(userPreferences.userId, userId(request)))
      .limit(1);
    return {
      dismissed: row?.onboardingDismissed ?? false,
      steps: row?.onboardingSteps ?? {},
      locale: row?.locale === "es" ? "es" : "en",
    };
  });
  app.patch("/preferences", authenticate, async (request) => {
    // Locale/onboarding are per-account: the demo visitor's choice
    // must not become every visitor's. The web UI keeps the demo
    // language in localStorage only.
    await requireNotDemoAccount(userId(request));
    const parsed = parseBody(
      updatePreferencesSchema,
      request.body,
      "Invalid preferences",
    );
    const user = userId(request);
    const [existing] = await db
      .select()
      .from(userPreferences)
      .where(eq(userPreferences.userId, user))
      .limit(1);
    const values = {
      userId: user,
      locale: parsed.locale ?? existing?.locale ?? "en",
      onboardingDismissed:
        parsed.onboardingDismissed ?? existing?.onboardingDismissed ?? false,
      onboardingSteps: {
        ...(existing?.onboardingSteps ?? {}),
        ...(parsed.onboardingSteps ?? {}),
      },
      updatedAt: new Date(),
    };
    await db
      .insert(userPreferences)
      .values(values)
      .onConflictDoUpdate({ target: userPreferences.userId, set: values });
    return {
      dismissed: values.onboardingDismissed,
      steps: values.onboardingSteps,
      locale: values.locale,
    };
  });

  app.post(
    "/boards/:boardId/ownership-transfer",
    authenticate,
    async (request, reply) => {
      const { boardId } = request.params as { boardId: string };
      const actor = userId(request);
      await requireRole(actor, boardId, "manage-members");
      const body = parseBody(
        z.object({ toUserId: z.string().uuid() }),
        request.body,
        "Invalid ownership transfer",
      );
      const result = await db.transaction(async (tx) => {
        const [actorUser] = await tx
          .select({ email: users.email })
          .from(users)
          .where(eq(users.id, actor))
          .limit(1);
        if (isDemoEmail(actorUser?.email))
          throw forbidden("The demo account cannot transfer ownership");
        const [target] = await tx
          .select({
            userId: memberships.userId,
            role: memberships.role,
            displayName: users.displayName,
            email: users.email,
          })
          .from(memberships)
          .innerJoin(users, eq(users.id, memberships.userId))
          .where(
            and(
              eq(memberships.boardId, boardId),
              eq(memberships.userId, body.toUserId),
            ),
          )
          .limit(1);
        if (!target || target.role === "owner")
          throw badRequest("Choose a current non-owner member");
        if (isDemoEmail(target.email))
          throw forbidden(
            "Ownership cannot be transferred to the demo account",
          );
        await tx
          .update(ownershipTransfers)
          .set({ status: "cancelled", resolvedAt: new Date() })
          .where(
            and(
              eq(ownershipTransfers.boardId, boardId),
              eq(ownershipTransfers.status, "pending"),
            ),
          );
        const [transfer] = await tx
          .insert(ownershipTransfers)
          .values({
            boardId,
            fromUserId: actor,
            toUserId: target.userId,
            expiresAt: new Date(Date.now() + 7 * 86_400_000),
          })
          .returning();
        if (!transfer) throw new Error("Could not create transfer");
        const seq = await allocateBoardSeq(tx, boardId, 2);
        if (seq === null) throw notFound("Board not found");
        const activity = await recordActivity(tx, {
          boardId,
          actorId: actor,
          entityType: "member",
          entityId: target.userId,
          action: "ownership.requested",
          metadata: { toName: target.displayName },
          seq: seq + 1,
        });
        const notification = await notify(tx, {
          userId: target.userId,
          boardId,
          actorId: actor,
          type: "ownership",
          title: "Ownership offered",
          body: "Accept to become the board owner.",
          groupKey: `ownership:${transfer.id}`,
        });
        return { transfer, target, seq, activity, notification };
      });
      await publishMutationWithActivity(
        realtime,
        boardId,
        result.seq,
        actor,
        {
          type: "member.updated",
          member: {
            id: result.target.userId,
            email: result.target.email,
            displayName: result.target.displayName,
            role: result.target.role as "editor" | "viewer",
          },
          previousRole: result.target.role as "editor" | "viewer",
        },
        result.activity,
      );
      if (result.notification)
        await publishNotifications(realtime, [result.notification]);
      return reply.code(201).send({
        id: result.transfer.id,
        boardId,
        fromUserId: actor,
        toUserId: result.target.userId,
        toName: result.target.displayName,
        status: result.transfer.status,
        expiresAt: result.transfer.expiresAt.toISOString(),
        createdAt: result.transfer.createdAt.toISOString(),
      });
    },
  );

  app.get(
    "/boards/:boardId/ownership-transfer",
    authenticate,
    async (request) => {
      const { boardId } = request.params as { boardId: string };
      await requireRole(userId(request), boardId, "read");
      const [row] = await db
        .select({ transfer: ownershipTransfers, toName: users.displayName })
        .from(ownershipTransfers)
        .innerJoin(users, eq(users.id, ownershipTransfers.toUserId))
        .where(
          and(
            eq(ownershipTransfers.boardId, boardId),
            eq(ownershipTransfers.status, "pending"),
            gt(ownershipTransfers.expiresAt, new Date()),
          ),
        )
        .limit(1);
      if (!row) return { transfer: null };
      return {
        transfer: {
          id: row.transfer.id,
          boardId,
          fromUserId: row.transfer.fromUserId,
          toUserId: row.transfer.toUserId,
          toName: row.toName,
          status: row.transfer.status,
          expiresAt: row.transfer.expiresAt.toISOString(),
          createdAt: row.transfer.createdAt.toISOString(),
        },
      };
    },
  );

  app.post(
    "/boards/:boardId/ownership-transfer/:transferId/accept",
    authenticate,
    async (request) => {
      const { boardId, transferId } = request.params as {
        boardId: string;
        transferId: string;
      };
      const actor = userId(request);
      await requireNotDemoAccount(actor);
      const result = await db.transaction(async (tx) => {
        const [transfer] = await tx
          .select()
          .from(ownershipTransfers)
          .where(
            and(
              eq(ownershipTransfers.id, transferId),
              eq(ownershipTransfers.boardId, boardId),
              eq(ownershipTransfers.toUserId, actor),
              eq(ownershipTransfers.status, "pending"),
              gt(ownershipTransfers.expiresAt, new Date()),
            ),
          )
          .limit(1)
          .for("update");
        if (!transfer) throw conflict("Ownership offer is no longer available");
        const owners = await tx
          .select({ userId: memberships.userId })
          .from(memberships)
          .where(
            and(
              eq(memberships.boardId, boardId),
              eq(memberships.role, "owner"),
            ),
          )
          .for("update");
        if (owners.length !== 1 || owners[0]?.userId !== transfer.fromUserId)
          throw conflict("Board ownership changed");
        // The recipient must still be a member at accept time: an
        // offer made before they were removed/left must not demote
        // the owner and leave the board ownerless (the membership
        // update below would silently match zero rows).
        const [recipient] = await tx
          .select({ role: memberships.role })
          .from(memberships)
          .where(
            and(
              eq(memberships.boardId, boardId),
              eq(memberships.userId, actor),
            ),
          )
          .limit(1)
          .for("update");
        if (!recipient || recipient.role === "owner")
          throw conflict("Ownership offer is no longer available");
        const demoted = await tx
          .update(memberships)
          .set({ role: "editor" })
          .where(
            and(
              eq(memberships.boardId, boardId),
              eq(memberships.userId, transfer.fromUserId),
              eq(memberships.role, "owner"),
            ),
          )
          .returning({ userId: memberships.userId });
        if (demoted.length !== 1) throw conflict("Board ownership changed");
        const promoted = await tx
          .update(memberships)
          .set({ role: "owner" })
          .where(
            and(
              eq(memberships.boardId, boardId),
              eq(memberships.userId, actor),
            ),
          )
          .returning({ userId: memberships.userId });
        if (promoted.length !== 1)
          throw conflict("Ownership offer is no longer available");
        await tx
          .update(ownershipTransfers)
          .set({ status: "accepted", resolvedAt: new Date() })
          .where(eq(ownershipTransfers.id, transfer.id));
        // The outgoing owner stays on as editor, so their
        // automations/card buttons keep working — but webhooks
        // exfiltrate board activity and are owner-only machinery,
        // so theirs switch off with the transfer.
        await disableDepartedCreatorArtifacts(tx, {
          boardId,
          actorId: actor,
          userId: transfer.fromUserId,
          displayName: "",
          webhooks: true,
          automations: false,
          cardButtons: false,
        });
        const [me] = await tx
          .select({ displayName: users.displayName, email: users.email })
          .from(users)
          .where(eq(users.id, actor))
          .limit(1);
        const seq = await allocateBoardSeq(tx, boardId, 2);
        if (seq === null) throw notFound("Board not found");
        const activity = await recordActivity(tx, {
          boardId,
          actorId: actor,
          entityType: "member",
          entityId: actor,
          action: "ownership.transferred",
          metadata: { toName: me?.displayName ?? "" },
          seq: seq + 1,
        });
        const notification = await notify(tx, {
          userId: transfer.fromUserId,
          boardId,
          actorId: actor,
          type: "ownership",
          title: "Ownership transferred",
          body: `${me?.displayName ?? "The new owner"} is now the board owner.`,
          groupKey: `ownership-done:${transfer.id}`,
        });
        return { transfer, me, seq, activity, notification };
      });
      await publishMutationWithActivity(
        realtime,
        boardId,
        result.seq,
        actor,
        {
          type: "member.updated",
          member: {
            id: actor,
            email: result.me?.email ?? "",
            displayName: result.me?.displayName ?? "",
            role: "owner",
          },
          previousRole: "editor",
        },
        result.activity,
      );
      if (result.notification)
        await publishNotifications(realtime, [result.notification]);
      return { ok: true, role: "owner" };
    },
  );

  app.delete(
    "/boards/:boardId/ownership-transfer/:transferId",
    authenticate,
    async (request, reply) => {
      const { boardId, transferId } = request.params as {
        boardId: string;
        transferId: string;
      };
      const actor = userId(request);
      await requireRole(actor, boardId, "read");
      const [updated] = await db
        .update(ownershipTransfers)
        .set({ status: "cancelled", resolvedAt: new Date() })
        .where(
          and(
            eq(ownershipTransfers.id, transferId),
            eq(ownershipTransfers.boardId, boardId),
            eq(ownershipTransfers.status, "pending"),
            or(
              eq(ownershipTransfers.fromUserId, actor),
              eq(ownershipTransfers.toUserId, actor),
            ),
          ),
        )
        .returning();
      if (!updated) throw notFound("Ownership offer not found");
      return reply.code(204).send();
    },
  );
}
