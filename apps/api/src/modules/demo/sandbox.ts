import { randomBytes, randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import argon2 from "argon2";
import { and, eq, inArray, isNotNull, lt, sql } from "drizzle-orm";
import { db, type Executor } from "../../platform/db/index.js";
import {
  boardActivity,
  boardAutomations,
  boardLabels,
  boards,
  cardComments,
  cardDependencies,
  cardLabels,
  cards,
  checklistItems,
  checklists,
  columns,
  commentMentions,
  jobs,
  memberships,
  refreshSessions,
  userPreferences,
  users,
  workspaces,
} from "../../platform/db/schema.js";
import {
  DEMO_EMAIL,
  DEMO_SANDBOX_MAX_HOURS,
  DEMO_STABLE_ID_PREFIX,
  demoSandboxEffectiveExpiry,
  isCanonicalDemoId,
} from "../../platform/demo-account.js";
import { ApiError } from "../../platform/errors.js";
import { DEMO_BOARD_NAME, DEMO_WORKSPACE_NAME } from "./data/identity.js";
import { DEMO_COLUMNS } from "./data/board.js";

/**
 * Ephemeral demo sandboxes.
 *
 * Every demo session is its own user with a transactional clone of
 * the canonical Sprint board (canonical/stable rows only, so visitor
 * residue from the old shared-account model never leaks in). The
 * sandbox can create, edit and delete content freely — including its
 * clone of the canonical board — and is deleted whole on logout or
 * on expiry (2 h idle, 8 h maximum). The canonical account/board
 * are only ever
 * read here, never mutated.
 */

const remapJson = (value: unknown, map: Map<string, string>): unknown => {
  if (typeof value === "string") return map.get(value) ?? value;
  if (Array.isArray(value)) return value.map((item) => remapJson(item, map));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, remapJson(item, map)]),
    );
  return value;
};

async function locateCanonicalBoard(
  tx: Executor,
): Promise<{ boardId: string; demoUserId: string } | null> {
  const [demo] = await tx
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, DEMO_EMAIL))
    .limit(1);
  if (!demo) return null;
  const [row] = await tx
    .select({ boardId: columns.boardId })
    .from(columns)
    .innerJoin(boards, eq(boards.id, columns.boardId))
    .innerJoin(workspaces, eq(workspaces.id, boards.workspaceId))
    .where(
      and(
        eq(workspaces.ownerId, demo.id),
        inArray(
          columns.id,
          DEMO_COLUMNS.map((column) => column.id),
        ),
      ),
    )
    .limit(1);
  return row ? { boardId: row.boardId, demoUserId: demo.id } : null;
}

export async function canonicalDemoBoardExists(): Promise<boolean> {
  return (await locateCanonicalBoard(db)) !== null;
}

export interface DemoSandbox {
  userId: string;
  boardId: string;
  expiresAt: Date;
}

export async function createDemoSandbox(): Promise<DemoSandbox> {
  // Random password, hashed before the transaction: the sandbox is
  // entered only through the session endpoint, never by credential.
  const passwordHash = await argon2.hash(randomBytes(32).toString("base64url"));
  const now = new Date();
  const absoluteExpiresAt = new Date(
    now.getTime() + DEMO_SANDBOX_MAX_HOURS * 3600_000,
  );
  const expiresAt = demoSandboxEffectiveExpiry(now, absoluteExpiresAt);
  return db.transaction(async (tx) => {
    const canonical = await locateCanonicalBoard(tx);
    if (!canonical)
      throw new ApiError(
        503,
        "DEMO_UNAVAILABLE",
        "The demo is not available on this instance",
      );
    const sourceBoardId = canonical.boardId;

    const [user] = await tx
      .insert(users)
      .values({
        email: `demo+${randomUUID()}@flowboard.dev`,
        displayName: "Flowboard Demo",
        passwordHash,
        demoExpiresAt: expiresAt,
        demoLastActivityAt: now,
        demoAbsoluteExpiresAt: absoluteExpiresAt,
      })
      .returning({ id: users.id });
    if (!user) throw new Error("Could not create demo sandbox");
    const [workspace] = await tx
      .insert(workspaces)
      .values({ name: DEMO_WORKSPACE_NAME, ownerId: user.id })
      .returning({ id: workspaces.id });
    if (!workspace) throw new Error("Could not create demo workspace");
    const [board] = await tx
      .insert(boards)
      .values({ workspaceId: workspace.id, name: DEMO_BOARD_NAME })
      .returning({ id: boards.id });
    if (!board) throw new Error("Could not create demo board");
    await tx
      .insert(userPreferences)
      .values({ userId: user.id })
      .onConflictDoNothing();

    // Id map: canonical demo user -> sandbox user; every cloned row
    // gets a fresh id. Showcase teammates keep their ids (they cannot
    // sign in; they exist so assignees/authors stay real).
    const map = new Map<string, string>([
      [canonical.demoUserId, user.id],
      [sourceBoardId, board.id],
    ]);
    const fresh = (id: string) => {
      const next = randomUUID();
      map.set(id, next);
      return next;
    };
    // Only canonical rows and the showcase team (canonical ids)
    // cross into a sandbox. Anything else — a real member who was
    // added to the canonical board, their assignments, mentions or
    // authorship — maps to null instead of leaking a real identity
    // (or a dangling reference) into every visitor's clone.
    const mapped = (id: string | null) =>
      id ? (map.get(id) ?? (isCanonicalDemoId(id) ? id : null)) : null;
    const canonicalOnly = <T extends { id: string }>(rows: T[]) =>
      rows.filter((row) => isCanonicalDemoId(row.id));

    // Memberships: sandbox owner plus the showcase team.
    const sourceMembers = await tx
      .select()
      .from(memberships)
      .where(eq(memberships.boardId, sourceBoardId));
    await tx.insert(memberships).values([
      { userId: user.id, boardId: board.id, role: "owner" },
      ...sourceMembers
        .filter((member) => isCanonicalDemoId(member.userId))
        .map((member) => ({
          userId: member.userId,
          boardId: board.id,
          role: member.role,
        })),
    ]);

    const sourceColumns = canonicalOnly(
      await tx.select().from(columns).where(eq(columns.boardId, sourceBoardId)),
    );
    if (sourceColumns.length)
      await tx.insert(columns).values(
        sourceColumns.map((column) => ({
          ...column,
          id: fresh(column.id),
          boardId: board.id,
          archivedBy: mapped(column.archivedBy),
        })),
      );

    const sourceLabels = canonicalOnly(
      await tx
        .select()
        .from(boardLabels)
        .where(eq(boardLabels.boardId, sourceBoardId)),
    );
    if (sourceLabels.length)
      await tx.insert(boardLabels).values(
        sourceLabels.map((label) => ({
          ...label,
          id: fresh(label.id),
          boardId: board.id,
        })),
      );

    const sourceColumnIds = sourceColumns.map((column) => column.id);
    const sourceCards = sourceColumnIds.length
      ? canonicalOnly(
          await tx
            .select()
            .from(cards)
            .where(inArray(cards.columnId, sourceColumnIds)),
        )
      : [];
    if (sourceCards.length)
      await tx.insert(cards).values(
        sourceCards.map((card) => ({
          ...card,
          id: fresh(card.id),
          columnId: mapped(card.columnId) as string,
          assigneeId: mapped(card.assigneeId),
          archivedBy: mapped(card.archivedBy),
        })),
      );
    const sourceCardIds = sourceCards.map((card) => card.id);

    if (sourceCardIds.length) {
      const links = await tx
        .select()
        .from(cardLabels)
        .where(inArray(cardLabels.cardId, sourceCardIds));
      const clonedLinks = links
        .filter((link) => map.has(link.labelId))
        .map((link) => ({
          cardId: mapped(link.cardId) as string,
          labelId: mapped(link.labelId) as string,
        }));
      if (clonedLinks.length) await tx.insert(cardLabels).values(clonedLinks);

      const dependencies = await tx
        .select()
        .from(cardDependencies)
        .where(eq(cardDependencies.boardId, sourceBoardId));
      const clonedDeps = dependencies
        .filter((dep) => map.has(dep.cardId) && map.has(dep.dependsOnCardId))
        .map((dep) => ({
          boardId: board.id,
          cardId: mapped(dep.cardId) as string,
          dependsOnCardId: mapped(dep.dependsOnCardId) as string,
          createdBy: mapped(dep.createdBy),
        }));
      if (clonedDeps.length)
        await tx.insert(cardDependencies).values(clonedDeps);
    }

    const sourceChecklists = sourceCardIds.length
      ? canonicalOnly(
          await tx
            .select()
            .from(checklists)
            .where(inArray(checklists.cardId, sourceCardIds)),
        ).filter((list) => map.has(list.cardId))
      : [];
    if (sourceChecklists.length)
      await tx.insert(checklists).values(
        sourceChecklists.map((list) => ({
          ...list,
          id: fresh(list.id),
          cardId: mapped(list.cardId) as string,
          boardId: board.id,
        })),
      );

    const sourceItems = canonicalOnly(
      await tx
        .select()
        .from(checklistItems)
        .where(eq(checklistItems.boardId, sourceBoardId)),
    ).filter((item) => map.has(item.cardId));
    if (sourceItems.length)
      await tx.insert(checklistItems).values(
        sourceItems.map((item) => ({
          ...item,
          id: fresh(item.id),
          cardId: mapped(item.cardId) as string,
          boardId: board.id,
          checklistId: item.checklistId
            ? (map.get(item.checklistId) ?? null)
            : null,
          doneBy: mapped(item.doneBy),
        })),
      );

    const sourceComments = canonicalOnly(
      await tx
        .select()
        .from(cardComments)
        .where(eq(cardComments.boardId, sourceBoardId)),
    ).filter((comment) => map.has(comment.cardId) && mapped(comment.authorId));
    if (sourceComments.length) {
      await tx.insert(cardComments).values(
        sourceComments.map((comment) => ({
          ...comment,
          id: fresh(comment.id),
          cardId: mapped(comment.cardId) as string,
          boardId: board.id,
          authorId: mapped(comment.authorId) as string,
        })),
      );
      const mentions = await tx
        .select()
        .from(commentMentions)
        .where(
          inArray(
            commentMentions.commentId,
            sourceComments.map((comment) => comment.id),
          ),
        );
      const clonedMentions = mentions
        .filter(
          (mention) => map.has(mention.commentId) && mapped(mention.userId),
        )
        .map((mention) => ({
          commentId: mapped(mention.commentId) as string,
          userId: mapped(mention.userId) as string,
        }));
      if (clonedMentions.length)
        await tx.insert(commentMentions).values(clonedMentions);
    }

    const sourceRules = canonicalOnly(
      await tx
        .select()
        .from(boardAutomations)
        .where(eq(boardAutomations.boardId, sourceBoardId)),
    );
    const clonedRules = sourceRules.filter((rule) => {
      const refs = JSON.stringify([rule.trigger, rule.conditions, rule.action]);
      const uuids =
        refs.match(
          /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
        ) ?? [];
      return uuids.every((id) => map.has(id) || isCanonicalDemoId(id));
    });
    if (clonedRules.length)
      await tx.insert(boardAutomations).values(
        clonedRules.map((rule) => ({
          ...rule,
          id: fresh(rule.id),
          boardId: board.id,
          trigger: remapJson(rule.trigger, map) as typeof rule.trigger,
          conditions: remapJson(rule.conditions, map) as typeof rule.conditions,
          action: remapJson(rule.action, map) as typeof rule.action,
          createdBy: mapped(rule.createdBy),
        })),
      );

    const sourceActivity = canonicalOnly(
      await tx
        .select()
        .from(boardActivity)
        .where(eq(boardActivity.boardId, sourceBoardId)),
    );
    const clonedActivity = sourceActivity.filter((entry) =>
      mapped(entry.entityId),
    );
    if (clonedActivity.length)
      await tx.insert(boardActivity).values(
        clonedActivity.map((entry) => ({
          ...entry,
          id: fresh(entry.id),
          boardId: board.id,
          actorId: mapped(entry.actorId),
          entityId: mapped(entry.entityId) as string,
          metadata: remapJson(entry.metadata, map) as typeof entry.metadata,
          seq: null,
        })),
      );

    return { userId: user.id, boardId: board.id, expiresAt };
  });
}

/**
 * Deletes one sandbox whole: boards (cascading to cards, comments,
 * activity, notifications, attachments rows, event log), jobs that
 * reference it, workspaces, sessions and the user. Attachment files
 * are removed best-effort after the transaction commits.
 */
export async function deleteDemoSandbox(
  userId: string,
  uploadDir: string,
): Promise<boolean> {
  const boardIds = await db.transaction(async (tx) => {
    const [user] = await tx
      .select({ id: users.id, demoExpiresAt: users.demoExpiresAt })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1)
      .for("update");
    if (!user || !user.demoExpiresAt) return null;
    const owned = await tx
      .select({ id: boards.id })
      .from(boards)
      .innerJoin(workspaces, eq(workspaces.id, boards.workspaceId))
      .where(eq(workspaces.ownerId, userId));
    const ids = owned.map((board) => board.id);
    // Pending jobs (webhook/mail/automation payloads) must not
    // outlive the sandbox or fire for deleted boards.
    for (const id of [...ids, userId])
      await tx
        .delete(jobs)
        .where(sql`${jobs.payload}::text like ${"%" + id + "%"}`);
    if (ids.length) await tx.delete(boards).where(inArray(boards.id, ids));
    await tx.delete(workspaces).where(eq(workspaces.ownerId, userId));
    await tx.delete(refreshSessions).where(eq(refreshSessions.userId, userId));
    // Cards elsewhere assigned to the sandbox (it cannot join other
    // boards, but never let an FK block cleanup).
    await tx
      .update(cards)
      .set({ assigneeId: null })
      .where(eq(cards.assigneeId, userId));
    await tx.delete(users).where(eq(users.id, userId));
    return ids;
  });
  if (!boardIds) return false;
  const root = resolve(uploadDir);
  for (const boardId of boardIds) {
    const target = resolve(join(root, boardId));
    if (target.startsWith(root + sep))
      await rm(target, { recursive: true, force: true }).catch(() => undefined);
  }
  return true;
}

/** Expiry cleanup for sandboxes abandoned without logout. */
export async function purgeExpiredDemoSandboxes(
  uploadDir: string,
  now = new Date(),
): Promise<number> {
  const expired = await db
    .select({ id: users.id })
    .from(users)
    .where(and(isNotNull(users.demoExpiresAt), lt(users.demoExpiresAt, now)))
    .limit(200);
  let purged = 0;
  for (const row of expired)
    if (await deleteDemoSandbox(row.id, uploadDir)) purged += 1;
  return purged;
}

export { DEMO_STABLE_ID_PREFIX };
