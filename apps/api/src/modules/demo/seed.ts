import { randomBytes } from "node:crypto";
import argon2 from "argon2";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { db, type Executor } from "../../platform/db/index.js";
import {
  boardActivity,
  boardAutomations,
  boardLabels,
  boards,
  cardComments,
  cardLabels,
  cards,
  checklistItems,
  columns,
  commentMentions,
  memberships,
  refreshSessions,
  users,
  workspaces,
} from "../../platform/db/schema.js";
import { allocateBoardSeq } from "../../platform/realtime/hub.js";

import {
  DEMO_BOARD_NAME,
  DEMO_EMAIL,
  DEMO_WORKSPACE_NAME,
  LEGACY_DEMO_BOARD_NAME,
  stableId,
} from "./data/identity.js";
import { DEMO_TEAM, type DemoTeamMember } from "./data/team.js";
import { DEMO_COLUMNS, DEMO_LABELS, type DemoColumnKey } from "./data/board.js";
import { DEMO_CARDS } from "./data/cards.js";
import { DEMO_ACTIVITY } from "./data/activity.js";
import { DEMO_COMMENTS } from "./data/comments.js";
import { DEMO_CHECKLIST } from "./data/checklists.js";
import { DEMO_ARCHIVED_CARDS, DEMO_ARCHIVED_COLUMN } from "./data/archive.js";
import { DEMO_AUTOMATIONS } from "./data/automations.js";
import { demoDueDate } from "./data/dates.js";

// The canonical dataset lives in ./data/* by domain; re-exported
// here so existing importers (server, seed CLI, integration tests)
// keep one entry point.
export {
  DEMO_BOARD_NAME,
  DEMO_EMAIL,
  DEMO_WORKSPACE_NAME,
} from "./data/identity.js";
export { DEMO_TEAM, type DemoTeamMember } from "./data/team.js";
export { DEMO_COLUMNS, DEMO_LABELS, type DemoColumnKey } from "./data/board.js";
export { DEMO_CARDS, type DemoCard } from "./data/cards.js";
export { DEMO_ACTIVITY, type DemoActivity } from "./data/activity.js";
export { DEMO_COMMENTS, type DemoComment } from "./data/comments.js";
export { DEMO_CHECKLIST, type DemoChecklistItem } from "./data/checklists.js";
export {
  DEMO_ARCHIVED_CARDS,
  DEMO_ARCHIVED_COLUMN,
  type DemoArchivedCard,
} from "./data/archive.js";
export { DEMO_AUTOMATIONS } from "./data/automations.js";
export { demoDueDate } from "./data/dates.js";

export interface DemoSeedResult {
  boardId: string;
  /** True when this run created/adopted the board; false on refresh runs. */
  initialized: boolean;
  columns: number;
  cards: number;
  comments: number;
  checklistItems: number;
  archivedCards: number;
  archivedColumns: number;
  automations: number;
  labels: number;
  members: number;
}

async function upsertDemoAccount(
  tx: Executor,
  passwordHash: string,
): Promise<{ id: string }> {
  const [user] = await tx
    .insert(users)
    .values({
      email: DEMO_EMAIL,
      displayName: "Flowboard Demo",
      passwordHash,
    })
    .onConflictDoUpdate({
      target: users.email,
      set: { displayName: "Flowboard Demo", passwordHash },
    })
    .returning({ id: users.id });
  if (!user) throw new Error("Could not seed the demo account");
  return user;
}

/**
 * Ensures a showcase teammate exists. If the reserved email (or stable id)
 * is already taken by a different account, that account is left completely
 * untouched and the teammate is skipped rather than hijacked.
 */
async function ensureTeamMember(
  tx: Executor,
  member: DemoTeamMember,
  passwordHash: string,
): Promise<string | null> {
  const [inserted] = await tx
    .insert(users)
    .values({
      id: member.id,
      email: member.email,
      displayName: member.displayName,
      passwordHash,
    })
    .onConflictDoNothing()
    .returning({ id: users.id });
  if (inserted) return inserted.id;

  const [existing] = await tx
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(eq(users.id, member.id))
    .limit(1);
  if (!existing || existing.email !== member.email) return null;
  await tx
    .update(users)
    .set({ displayName: member.displayName, passwordHash })
    .where(eq(users.id, member.id));
  return member.id;
}

/**
 * Seeds (or refreshes) the public demo sprint board.
 *
 * Behaviour, by design:
 * - Only the demo account's own workspace is ever touched. Real users'
 *   boards, and other boards in the demo workspace, are left alone.
 * - First run on an empty database creates the board. First run over the
 *   legacy demo ("Product Launch") adopts that board in place and replaces
 *   its columns/cards/labels with the sprint dataset — no volume reset and
 *   no duplicate board. If neither board exists, a fresh sprint board is
 *   created next to whatever else the demo workspace holds.
 * - Later runs recognise the board by its stable column ids and only
 *   refresh what keeps the showcase alive: canonical cards get fresh
 *   relative due dates, and any canonical column/card/label/member a
 *   visitor deleted is restored. Visitor edits, extra cards, extra columns
 *   and renames are preserved.
 * - Deleting every canonical column is the reset switch: the next run
 *   treats the board as uninitialised and rebuilds the dataset.
 */
export async function seedDemoSprint(options: {
  demoPassword: string;
  now?: Date;
}): Promise<DemoSeedResult> {
  const now = options.now ?? new Date();
  // Hash before opening the transaction so argon2 never holds the lock.
  const [demoPasswordHash, ...teamPasswordHashes] = await Promise.all([
    argon2.hash(options.demoPassword),
    ...DEMO_TEAM.map(() => argon2.hash(randomBytes(32).toString("base64url"))),
  ]);

  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext('flowboard-demo-sprint-seed'))`,
    );
    const demoUser = await upsertDemoAccount(tx, demoPasswordHash as string);

    const teamIds = new Map<string, string>();
    for (const [index, member] of DEMO_TEAM.entries()) {
      const id = await ensureTeamMember(
        tx,
        member,
        teamPasswordHashes[index] as string,
      );
      if (id) teamIds.set(member.key, id);
    }

    // Locate the managed board: canonical columns inside a demo-owned
    // workspace win; otherwise adopt the legacy/sprint board by name.
    const canonicalColumns = await tx
      .select({ id: columns.id, boardId: columns.boardId })
      .from(columns)
      .innerJoin(boards, eq(boards.id, columns.boardId))
      .innerJoin(workspaces, eq(workspaces.id, boards.workspaceId))
      .where(
        and(
          eq(workspaces.ownerId, demoUser.id),
          inArray(
            columns.id,
            DEMO_COLUMNS.map((column) => column.id),
          ),
        ),
      );

    let boardId = canonicalColumns[0]?.boardId;
    let workspaceId: string | undefined;
    if (!boardId) {
      const demoBoards = await tx
        .select({
          id: boards.id,
          name: boards.name,
          workspaceId: boards.workspaceId,
        })
        .from(boards)
        .innerJoin(workspaces, eq(workspaces.id, boards.workspaceId))
        .where(eq(workspaces.ownerId, demoUser.id))
        .orderBy(asc(boards.createdAt));
      const adoptable = demoBoards.find(
        (board) =>
          board.name === DEMO_BOARD_NAME ||
          board.name === LEGACY_DEMO_BOARD_NAME,
      );
      if (adoptable) {
        boardId = adoptable.id;
        workspaceId = adoptable.workspaceId;
      } else {
        const [workspace] = await tx
          .select({ id: workspaces.id })
          .from(workspaces)
          .where(eq(workspaces.ownerId, demoUser.id))
          .orderBy(asc(workspaces.id))
          .limit(1);
        workspaceId =
          workspace?.id ??
          (
            await tx
              .insert(workspaces)
              .values({ name: DEMO_WORKSPACE_NAME, ownerId: demoUser.id })
              .returning({ id: workspaces.id })
          )[0]?.id;
        if (!workspaceId) throw new Error("Could not seed demo workspace");
        const [board] = await tx
          .insert(boards)
          .values({ workspaceId, name: DEMO_BOARD_NAME })
          .returning({ id: boards.id });
        if (!board) throw new Error("Could not seed demo board");
        boardId = board.id;
      }
    }
    if (!workspaceId) {
      const [board] = await tx
        .select({ workspaceId: boards.workspaceId })
        .from(boards)
        .where(eq(boards.id, boardId))
        .limit(1);
      workspaceId = board?.workspaceId;
    }

    const alreadyInitialized = canonicalColumns.some(
      (column) => column.boardId === boardId,
    );
    if (!alreadyInitialized) {
      // Adoption/creation: replace the old demo contents wholesale. Only
      // this board's columns (cascading to cards) and labels go; memberships
      // and every other board stay untouched.
      await tx.delete(columns).where(eq(columns.boardId, boardId));
      await tx.delete(boardLabels).where(eq(boardLabels.boardId, boardId));
      await tx
        .update(boards)
        .set({ name: DEMO_BOARD_NAME })
        .where(eq(boards.id, boardId));
      // The board list opens the oldest board first; make sure the sprint
      // is what a demo visitor lands on even if other demo boards exist.
      const [oldest] = await tx
        .select({ id: boards.id, createdAt: boards.createdAt })
        .from(boards)
        .innerJoin(workspaces, eq(workspaces.id, boards.workspaceId))
        .where(eq(workspaces.ownerId, demoUser.id))
        .orderBy(asc(boards.createdAt))
        .limit(1);
      if (oldest && oldest.id !== boardId)
        await tx
          .update(boards)
          .set({ createdAt: new Date(oldest.createdAt.getTime() - 1000) })
          .where(eq(boards.id, boardId));
      if (workspaceId)
        await tx
          .update(workspaces)
          .set({ name: DEMO_WORKSPACE_NAME })
          .where(eq(workspaces.id, workspaceId));
    }

    // Memberships: demo owner plus the showcase team.
    await tx
      .insert(memberships)
      .values({ userId: demoUser.id, boardId, role: "owner" })
      .onConflictDoUpdate({
        target: [memberships.userId, memberships.boardId],
        set: { role: "owner" },
      });
    for (const member of DEMO_TEAM) {
      const userId = teamIds.get(member.key);
      if (!userId) continue;
      await tx
        .insert(memberships)
        .values({ userId, boardId, role: member.role })
        .onConflictDoUpdate({
          target: [memberships.userId, memberships.boardId],
          set: { role: member.role },
        });
    }

    // Passwords were just re-synced above; revoke existing refresh
    // sessions so rotating DEMO_PASSWORD actually signs old sessions out.
    const seededUserIds = [demoUser.id, ...teamIds.values()];
    await tx
      .update(refreshSessions)
      .set({ revokedAt: new Date() })
      .where(
        and(
          inArray(refreshSessions.userId, seededUserIds),
          sql`${refreshSessions.revokedAt} is null`,
        ),
      );

    // Labels are identified by name within the board, so a label a visitor
    // recreated by hand is reused instead of duplicated.
    const labelIds = new Map<string, string>();
    const existingLabels = await tx
      .select({ id: boardLabels.id, name: boardLabels.name })
      .from(boardLabels)
      .where(eq(boardLabels.boardId, boardId));
    for (const label of existingLabels) labelIds.set(label.name, label.id);
    for (const label of DEMO_LABELS) {
      if (labelIds.has(label.name)) continue;
      const [inserted] = await tx
        .insert(boardLabels)
        .values({ id: label.id, boardId, name: label.name, color: label.color })
        .onConflictDoNothing()
        .returning({ id: boardLabels.id });
      if (inserted) {
        labelIds.set(label.name, inserted.id);
        continue;
      }
      // Stable id already used elsewhere: fall back to a fresh id rather
      // than touching the other board's label.
      const [fallback] = await tx
        .insert(boardLabels)
        .values({ boardId, name: label.name, color: label.color })
        .onConflictDoNothing()
        .returning({ id: boardLabels.id });
      if (fallback) labelIds.set(label.name, fallback.id);
    }

    // Columns: restore any canonical column a visitor deleted; existing
    // ones keep their (possibly renamed/reordered) state.
    const columnIds = new Map<DemoColumnKey, string>();
    const existingColumns = await tx
      .select({ id: columns.id, name: columns.name })
      .from(columns)
      .where(eq(columns.boardId, boardId));
    const existingColumnIds = new Set(existingColumns.map((c) => c.id));
    for (const [index, column] of DEMO_COLUMNS.entries()) {
      if (existingColumnIds.has(column.id)) {
        columnIds.set(column.key, column.id);
        continue;
      }
      const [inserted] = await tx
        .insert(columns)
        .values({
          id: column.id,
          boardId,
          name: column.name,
          order: (index + 1) * 1024,
          wipLimit:
            column.key === "in-progress"
              ? 5
              : column.key === "in-review"
                ? 4
                : column.key === "qa"
                  ? 3
                  : null,
        })
        .onConflictDoNothing()
        .returning({ id: columns.id });
      if (inserted) {
        columnIds.set(column.key, inserted.id);
        continue;
      }
      const byName = existingColumns.find((c) => c.name === column.name);
      if (byName) {
        columnIds.set(column.key, byName.id);
        continue;
      }
      const [fallback] = await tx
        .insert(columns)
        .values({ boardId, name: column.name, order: (index + 1) * 1024 })
        .returning({ id: columns.id });
      if (fallback) columnIds.set(column.key, fallback.id);
    }

    // Cards: existing canonical cards get fresh due dates and return
    // to their canonical column/order (Phase 3f: an automation may
    // have moved one; the demo restarts pristine), while visitor
    // edits to titles/descriptions and all visitor cards are kept.
    // Missing canonical cards are restored in full.
    const existingCards = await tx
      .select({ id: cards.id })
      .from(cards)
      .innerJoin(columns, eq(columns.id, cards.columnId))
      .where(eq(columns.boardId, boardId));
    const existingCardIds = new Set(existingCards.map((c) => c.id));
    // Canonical position within each column, so a restored card lands back
    // in its original slot instead of colliding with the first card.
    const canonicalPosition = new Map<string, number>();
    const seenByColumn = new Map<DemoColumnKey, number>();
    for (const demoCard of DEMO_CARDS) {
      const position = (seenByColumn.get(demoCard.column) ?? 0) + 1;
      seenByColumn.set(demoCard.column, position);
      canonicalPosition.set(demoCard.id, position);
    }

    for (const demoCard of DEMO_CARDS) {
      const dueDate = demoDueDate(now, demoCard.dueOffsetDays);
      const startDate = dueDate
        ? new Date(dueDate.getTime() - 2 * 86_400_000)
        : null;
      const priority = demoCard.labels.includes("Urgent")
        ? ("urgent" as const)
        : demoCard.labels.includes("Bug") ||
            demoCard.labels.includes("Security")
          ? ("high" as const)
          : demoCard.column === "in-progress"
            ? ("medium" as const)
            : ("low" as const);
      if (existingCardIds.has(demoCard.id)) {
        const canonicalColumnId = columnIds.get(demoCard.column);
        await tx
          .update(cards)
          .set({
            dueDate,
            startDate,
            priority,
            ...(canonicalColumnId
              ? {
                  columnId: canonicalColumnId,
                  order: (canonicalPosition.get(demoCard.id) ?? 1) * 1024,
                  archivedAt: null,
                  archivedBy: null,
                }
              : {}),
            version: sql`${cards.version} + 1`,
            updatedAt: new Date(),
          })
          .where(eq(cards.id, demoCard.id));
        continue;
      }
      const columnId = columnIds.get(demoCard.column);
      if (!columnId) continue;
      const position = canonicalPosition.get(demoCard.id) ?? 1;
      const assigneeId =
        demoCard.assignee === "demo"
          ? demoUser.id
          : demoCard.assignee
            ? (teamIds.get(demoCard.assignee) ?? null)
            : null;
      const [inserted] = await tx
        .insert(cards)
        .values({
          id: demoCard.id,
          columnId,
          title: demoCard.title,
          description: demoCard.description ?? null,
          order: position * 1024,
          assigneeId,
          dueDate,
          startDate,
          priority,
        })
        .onConflictDoNothing()
        .returning({ id: cards.id });
      if (!inserted) continue; // Stable id lives on another board: skip it.
      const links = demoCard.labels.flatMap((name) => {
        const labelId = labelIds.get(name);
        return labelId ? [{ cardId: inserted.id, labelId }] : [];
      });
      if (links.length)
        await tx.insert(cardLabels).values(links).onConflictDoNothing();
    }

    // Canonical trash (Phase 3d): see DEMO_ARCHIVED_CARDS for the
    // refresh criterion. Only canonical ids on this board are ever
    // written; visitor-archived rows are untouched, and a canonical
    // row with a permanent-deletion activity entry stays deleted.
    const resolveSeedUser = (key: string) =>
      key === "demo" ? demoUser.id : (teamIds.get(key) ?? null);
    const permanentlyDeleted = async (
      entityType: "card" | "column",
      entityId: string,
    ) => {
      const [entry] = await tx
        .select({ id: boardActivity.id })
        .from(boardActivity)
        .where(
          and(
            eq(boardActivity.boardId, boardId),
            eq(boardActivity.entityType, entityType),
            eq(boardActivity.entityId, entityId),
            eq(boardActivity.action, `${entityType}.deleted`),
          ),
        )
        .limit(1);
      return Boolean(entry);
    };
    const archivedColumnAt = new Date(
      now.getTime() - DEMO_ARCHIVED_COLUMN.archivedMinutesAgo * 60_000,
    );
    let archivedColumnId: string | null = null;
    {
      const [existing] = await tx
        .select({ id: columns.id, boardId: columns.boardId })
        .from(columns)
        .where(eq(columns.id, DEMO_ARCHIVED_COLUMN.id))
        .limit(1);
      if (existing && existing.boardId === boardId) {
        archivedColumnId = existing.id;
        await tx
          .update(columns)
          .set({
            archivedAt: archivedColumnAt,
            archivedBy: resolveSeedUser(DEMO_ARCHIVED_COLUMN.archivedBy),
          })
          .where(eq(columns.id, existing.id));
      } else if (
        !existing &&
        !(await permanentlyDeleted("column", DEMO_ARCHIVED_COLUMN.id))
      ) {
        const [inserted] = await tx
          .insert(columns)
          .values({
            id: DEMO_ARCHIVED_COLUMN.id,
            boardId,
            name: DEMO_ARCHIVED_COLUMN.name,
            // Parked before Backlog: restoring the column brings it
            // back at the head of the board, where last sprint sat.
            order: 512,
            archivedAt: archivedColumnAt,
            archivedBy: resolveSeedUser(DEMO_ARCHIVED_COLUMN.archivedBy),
          })
          .onConflictDoNothing()
          .returning({ id: columns.id });
        archivedColumnId = inserted?.id ?? null;
      }
    }
    const archivedPosition = new Map<string, number>();
    {
      const seen = new Map<string, number>();
      for (const entry of DEMO_ARCHIVED_CARDS) {
        const position = (seen.get(entry.column) ?? 0) + 1;
        seen.set(entry.column, position);
        archivedPosition.set(entry.id, position);
      }
    }
    for (const entry of DEMO_ARCHIVED_CARDS) {
      const columnId =
        entry.column === "archived-column"
          ? archivedColumnId
          : (columnIds.get(entry.column) ?? null);
      if (!columnId) continue;
      const archivedAt =
        entry.archivedMinutesAgo === null
          ? null
          : new Date(now.getTime() - entry.archivedMinutesAgo * 60_000);
      const archivedBy = entry.archivedBy
        ? resolveSeedUser(entry.archivedBy)
        : null;
      const [existing] = await tx
        .select({ id: cards.id, columnId: cards.columnId })
        .from(cards)
        .innerJoin(columns, eq(columns.id, cards.columnId))
        .where(and(eq(cards.id, entry.id), eq(columns.boardId, boardId)))
        .limit(1);
      if (existing) {
        // Canonical archived state wins; visitor title edits and a
        // visitor move to another column are preserved.
        await tx
          .update(cards)
          .set({ archivedAt, archivedBy, updatedAt: new Date() })
          .where(eq(cards.id, entry.id));
        continue;
      }
      if (await permanentlyDeleted("card", entry.id)) continue;
      const [inserted] = await tx
        .insert(cards)
        .values({
          id: entry.id,
          columnId,
          title: entry.title,
          description: entry.description,
          // Standalone archived cards park after the active tail of
          // their column so a restore lands at the end, not on top
          // of live work; Sprint 23 cards keep their own sequence.
          order:
            entry.column === "archived-column"
              ? (archivedPosition.get(entry.id) ?? 1) * 1024
              : 100_000 + (archivedPosition.get(entry.id) ?? 1) * 1024,
          assigneeId: entry.assignee ? resolveSeedUser(entry.assignee) : null,
          dueDate: null,
          archivedAt,
          archivedBy,
        })
        .onConflictDoNothing()
        .returning({ id: cards.id });
      if (!inserted) continue;
      const links = entry.labels.flatMap((name) => {
        const labelId = labelIds.get(name);
        return labelId ? [{ cardId: inserted.id, labelId }] : [];
      });
      if (links.length)
        await tx.insert(cardLabels).values(links).onConflictDoNothing();
    }
    // One canonical comment + checklist on the retired-endpoint card,
    // so the trash shows preserved conversation/progress and the
    // permanent-delete confirmation has real counts to name.
    {
      const retired = DEMO_ARCHIVED_CARDS[0];
      const authorId = resolveSeedUser("sofia");
      const [cardRow] = retired
        ? await tx
            .select({ id: cards.id })
            .from(cards)
            .innerJoin(columns, eq(columns.id, cards.columnId))
            .where(and(eq(cards.id, retired.id), eq(columns.boardId, boardId)))
            .limit(1)
        : [];
      if (retired && authorId && cardRow) {
        const createdAt = new Date(now.getTime() - 60 * 24 * 2 * 60_000);
        await tx
          .insert(cardComments)
          .values({
            id: stableId(1301),
            cardId: retired.id,
            boardId,
            authorId,
            body: "Traffic has been zero for two sprints. Archiving this instead of deleting it, so the reasoning stays in the trash if anyone asks.",
            createdAt,
            updatedAt: createdAt,
          })
          .onConflictDoUpdate({
            target: cardComments.id,
            set: { createdAt, updatedAt: createdAt },
          });
        const items = [
          "Confirm zero traffic for two sprints",
          "Remove the v1 route and its tests",
        ];
        for (const [index, title] of items.entries())
          await tx
            .insert(checklistItems)
            .values({
              id: stableId(1311 + index),
              cardId: retired.id,
              boardId,
              title,
              done: true,
              doneBy: authorId,
              doneAt: createdAt,
              order: (index + 1) * 1024,
              createdAt,
              updatedAt: createdAt,
            })
            .onConflictDoUpdate({
              target: checklistItems.id,
              set: { done: true, doneBy: authorId, doneAt: createdAt },
            });
      }
    }
    // Canonical archive activity, refreshed like the rest of the
    // story. Skipped when the row was permanently deleted: the
    // deletion entry is the end of that story.
    {
      const archiveActivity: Array<{
        id: string;
        actor: string;
        entityType: "card" | "column";
        entityId: string;
        action: string;
        metadata: Record<string, string | number | boolean | null>;
        minutesAgo: number;
      }> = [
        {
          id: stableId(1201),
          actor: "demo",
          entityType: "column",
          entityId: DEMO_ARCHIVED_COLUMN.id,
          action: "column.archived",
          metadata: { name: DEMO_ARCHIVED_COLUMN.name, cardCount: 2 },
          minutesAgo: DEMO_ARCHIVED_COLUMN.archivedMinutesAgo,
        },
        {
          id: stableId(1202),
          actor: "maya",
          entityType: "card",
          entityId: DEMO_ARCHIVED_CARDS[0]?.id as string,
          action: "card.archived",
          metadata: {
            title: DEMO_ARCHIVED_CARDS[0]?.title as string,
            columnName: "Done",
          },
          minutesAgo: 60 * 24 * 2,
        },
        {
          id: stableId(1203),
          actor: "maya",
          entityType: "card",
          entityId: DEMO_ARCHIVED_CARDS[1]?.id as string,
          action: "card.archived",
          metadata: {
            title: DEMO_ARCHIVED_CARDS[1]?.title as string,
            columnName: "Backlog",
          },
          minutesAgo: 60 * 30,
        },
      ];
      for (const entry of archiveActivity) {
        const actorId = resolveSeedUser(entry.actor);
        if (!actorId) continue;
        if (
          await permanentlyDeleted(
            entry.entityType as "card" | "column",
            entry.entityId,
          )
        )
          continue;
        const values = {
          id: entry.id,
          boardId,
          actorId,
          actorName:
            entry.actor === "demo"
              ? "Flowboard Demo"
              : (DEMO_TEAM.find((member) => member.key === entry.actor)
                  ?.displayName ?? null),
          entityType: entry.entityType,
          entityId: entry.entityId,
          action: entry.action,
          metadata: entry.metadata,
          seq: null,
          createdAt: new Date(now.getTime() - entry.minutesAgo * 60_000),
        };
        const [inserted] = await tx
          .insert(boardActivity)
          .values(values)
          .onConflictDoNothing()
          .returning({ id: boardActivity.id });
        if (!inserted)
          await tx
            .update(boardActivity)
            .set({
              actorId: values.actorId,
              actorName: values.actorName,
              metadata: values.metadata,
              createdAt: values.createdAt,
            })
            .where(
              and(
                eq(boardActivity.id, entry.id),
                eq(boardActivity.boardId, boardId),
              ),
            );
      }
    }

    // Canonical comments: upsert the sprint conversation with fresh
    // relative timestamps, exactly like canonical activity. Only rows
    // with canonical ids on this board (and card) are ever updated, so
    // visitor comments always survive and a canonical id squatted on
    // another board is left completely alone — mentions included.
    const resolveDemoUser = (key: string) =>
      key === "demo" ? demoUser.id : (teamIds.get(key) ?? null);
    const demoDisplayName = (key: string) =>
      key === "demo"
        ? "Flowboard Demo"
        : (DEMO_TEAM.find((member) => member.key === key)?.displayName ?? null);
    for (const [index, entry] of DEMO_COMMENTS.entries()) {
      const card = DEMO_CARDS[entry.cardIndex];
      const authorId = resolveDemoUser(entry.author);
      if (!card || !authorId) continue;
      const [cardRow] = await tx
        .select({ id: cards.id })
        .from(cards)
        .innerJoin(columns, eq(columns.id, cards.columnId))
        .where(and(eq(cards.id, card.id), eq(columns.boardId, boardId)))
        .limit(1);
      if (!cardRow) continue;
      const createdAt = new Date(now.getTime() - entry.minutesAgo * 60_000);
      const editedAt = entry.editedMinutesAgo
        ? new Date(now.getTime() - entry.editedMinutesAgo * 60_000)
        : null;
      const values = {
        id: entry.id,
        cardId: card.id,
        boardId,
        authorId,
        body: entry.body,
        createdAt,
        updatedAt: editedAt ?? createdAt,
        editedAt,
      };
      const [inserted] = await tx
        .insert(cardComments)
        .values(values)
        .onConflictDoNothing()
        .returning({ id: cardComments.id });
      if (!inserted) {
        const [updated] = await tx
          .update(cardComments)
          .set({
            authorId: values.authorId,
            body: values.body,
            createdAt: values.createdAt,
            updatedAt: values.updatedAt,
            editedAt: values.editedAt,
          })
          .where(
            and(
              eq(cardComments.id, entry.id),
              eq(cardComments.boardId, boardId),
              eq(cardComments.cardId, card.id),
            ),
          )
          .returning({ id: cardComments.id });
        if (!updated) continue;
      }
      const mentionIds = entry.mentions.flatMap((key) => {
        const id = resolveDemoUser(key);
        return id ? [id] : [];
      });
      await tx
        .delete(commentMentions)
        .where(eq(commentMentions.commentId, entry.id));
      if (mentionIds.length)
        await tx
          .insert(commentMentions)
          .values(mentionIds.map((userId) => ({ commentId: entry.id, userId })))
          .onConflictDoNothing();
      // The matching activity entry, so the panel and the card
      // history tell the same story as the conversation.
      const activityValues = {
        id: stableId(801 + index),
        boardId,
        actorId: authorId,
        actorName: demoDisplayName(entry.author),
        entityType: "comment",
        entityId: entry.id,
        action: "comment.created",
        metadata: {
          title: card.title,
          cardId: card.id,
          commentId: entry.id,
          mentionedNames: entry.mentions.flatMap((key) => {
            const name = demoDisplayName(key);
            return name ? [name] : [];
          }),
        },
        seq: null,
        createdAt,
      };
      const [activityInserted] = await tx
        .insert(boardActivity)
        .values(activityValues)
        .onConflictDoNothing()
        .returning({ id: boardActivity.id });
      if (!activityInserted)
        await tx
          .update(boardActivity)
          .set({
            actorId: activityValues.actorId,
            actorName: activityValues.actorName,
            entityType: activityValues.entityType,
            entityId: activityValues.entityId,
            action: activityValues.action,
            metadata: activityValues.metadata,
            createdAt: activityValues.createdAt,
          })
          .where(
            and(
              eq(boardActivity.id, activityValues.id),
              eq(boardActivity.boardId, boardId),
            ),
          );
    }

    // Canonical checklist items: upsert the acceptance lists with
    // fresh relative completion times, exactly like canonical
    // comments. Only rows with canonical ids on this board (and
    // card) are ever updated, so visitor items always survive and a
    // canonical id squatted on another board is left alone. The
    // version only bumps when canonical content actually changed, so
    // a routine reseed does not 409 an open dialog.
    const checklistPosition = new Map<string, number>();
    const seenChecklistByCard = new Map<number, number>();
    for (const entry of DEMO_CHECKLIST) {
      const position = (seenChecklistByCard.get(entry.cardIndex) ?? 0) + 1;
      seenChecklistByCard.set(entry.cardIndex, position);
      checklistPosition.set(entry.id, position);
    }
    for (const entry of DEMO_CHECKLIST) {
      const card = DEMO_CARDS[entry.cardIndex];
      if (!card) continue;
      const [cardRow] = await tx
        .select({ id: cards.id })
        .from(cards)
        .innerJoin(columns, eq(columns.id, cards.columnId))
        .where(and(eq(cards.id, card.id), eq(columns.boardId, boardId)))
        .limit(1);
      if (!cardRow) continue;
      const doneBy = entry.doneBy ? resolveDemoUser(entry.doneBy) : null;
      const doneAt =
        entry.done && entry.doneMinutesAgo !== null
          ? new Date(now.getTime() - entry.doneMinutesAgo * 60_000)
          : null;
      const order = (checklistPosition.get(entry.id) ?? 1) * 1024;
      const values = {
        id: entry.id,
        cardId: card.id,
        boardId,
        title: entry.title,
        done: entry.done,
        doneBy,
        doneAt,
        order,
        createdAt: new Date(now.getTime() - 60 * 24 * 3 * 60_000),
        updatedAt: doneAt ?? now,
      };
      const [inserted] = await tx
        .insert(checklistItems)
        .values(values)
        .onConflictDoNothing()
        .returning({ id: checklistItems.id });
      if (!inserted) {
        const [existing] = await tx
          .select()
          .from(checklistItems)
          .where(
            and(
              eq(checklistItems.id, entry.id),
              eq(checklistItems.boardId, boardId),
              eq(checklistItems.cardId, card.id),
            ),
          )
          .limit(1);
        if (!existing) continue;
        const changed =
          existing.title !== values.title ||
          existing.done !== values.done ||
          existing.doneBy !== values.doneBy ||
          existing.order !== values.order;
        await tx
          .update(checklistItems)
          .set({
            title: values.title,
            done: values.done,
            doneBy: values.doneBy,
            doneAt: values.doneAt,
            order: values.order,
            updatedAt: values.updatedAt,
            ...(changed ? { version: sql`${checklistItems.version} + 1` } : {}),
          })
          .where(eq(checklistItems.id, entry.id));
      }
    }

    // A few canonical checklist completions in the activity log, so
    // the panel and card histories match the ticked items above.
    const demoChecklistActivity = [
      { itemIndex: 7, actor: "ana", done: 2, total: 3 },
      { itemIndex: 10, actor: "sofia", done: 2, total: 3 },
      { itemIndex: 13, actor: "ana", done: 2, total: 3 },
      { itemIndex: 18, actor: "demo", done: 4, total: 4 },
    ];
    for (const [index, entry] of demoChecklistActivity.entries()) {
      const item = DEMO_CHECKLIST[entry.itemIndex];
      const card = item ? DEMO_CARDS[item.cardIndex] : undefined;
      const actorId = resolveDemoUser(entry.actor);
      if (!item || !card || !actorId || item.doneMinutesAgo === null) continue;
      const activityValues = {
        id: stableId(1001 + index),
        boardId,
        actorId,
        actorName: demoDisplayName(entry.actor),
        entityType: "checklist",
        entityId: item.id,
        action: "checklist.completed",
        metadata: {
          title: card.title,
          cardId: card.id,
          itemId: item.id,
          itemTitle: item.title,
          previousItemTitle: null,
          checklistDone: entry.done,
          checklistTotal: entry.total,
        },
        seq: null,
        createdAt: new Date(now.getTime() - item.doneMinutesAgo * 60_000),
      };
      const [activityInserted] = await tx
        .insert(boardActivity)
        .values(activityValues)
        .onConflictDoNothing()
        .returning({ id: boardActivity.id });
      if (!activityInserted)
        await tx
          .update(boardActivity)
          .set({
            actorId: activityValues.actorId,
            actorName: activityValues.actorName,
            entityType: activityValues.entityType,
            entityId: activityValues.entityId,
            action: activityValues.action,
            metadata: activityValues.metadata,
            createdAt: activityValues.createdAt,
          })
          .where(
            and(
              eq(boardActivity.id, activityValues.id),
              eq(boardActivity.boardId, boardId),
            ),
          );
    }

    // Canonical activity: upsert the sprint story with fresh relative
    // timestamps. Only rows with canonical ids on this board are ever
    // updated, so visitor entries (different ids) always survive, and a
    // canonical id squatted on another board is left alone.
    const actorNameFor = (key: string) =>
      key === "demo"
        ? "Flowboard Demo"
        : (DEMO_TEAM.find((member) => member.key === key)?.displayName ?? null);
    for (const entry of DEMO_ACTIVITY) {
      const actorId =
        entry.actor === "demo"
          ? demoUser.id
          : (teamIds.get(entry.actor) ?? null);
      const entityId =
        entry.entityType === "card"
          ? (DEMO_CARDS[entry.cardIndex ?? -1]?.id ?? boardId)
          : entry.entityType === "column"
            ? (DEMO_COLUMNS.find((column) => column.key === entry.columnKey)
                ?.id ?? boardId)
            : (actorId ?? boardId);
      const values = {
        id: entry.id,
        boardId,
        actorId,
        actorName: actorNameFor(entry.actor),
        entityType: entry.entityType,
        entityId,
        action: entry.action,
        metadata: entry.metadata,
        seq: null,
        createdAt: new Date(now.getTime() - entry.minutesAgo * 60_000),
      };
      const [inserted] = await tx
        .insert(boardActivity)
        .values(values)
        .onConflictDoNothing()
        .returning({ id: boardActivity.id });
      if (!inserted)
        await tx
          .update(boardActivity)
          .set({
            actorId: values.actorId,
            actorName: values.actorName,
            entityType: values.entityType,
            entityId: values.entityId,
            action: values.action,
            metadata: values.metadata,
            createdAt: values.createdAt,
          })
          .where(
            and(
              eq(boardActivity.id, entry.id),
              eq(boardActivity.boardId, boardId),
            ),
          );
    }

    // Canonical automations (Phase 3f): restore the sprint
    // rules; visitor rules on this board are never touched, and a
    // canonical id squatted on another board is left alone.
    for (const [index, rule] of DEMO_AUTOMATIONS.entries()) {
      const conditionColumnId = columnIds.get(rule.conditionColumn);
      const actionColumnId = columnIds.get(rule.actionColumn);
      if (!conditionColumnId || !actionColumnId) continue;
      const values = {
        boardId,
        trigger: { type: rule.trigger },
        conditions: { columnId: conditionColumnId, labelId: null },
        action: {
          type: "move" as const,
          columnId: actionColumnId,
          position: "bottom" as const,
        },
        enabled: true,
        disabledReason: null,
        position: (index + 1) * 1024,
        createdBy: demoUser.id,
        updatedAt: now,
      };
      const [inserted] = await tx
        .insert(boardAutomations)
        .values({ id: rule.id, ...values })
        .onConflictDoNothing()
        .returning({ id: boardAutomations.id });
      if (!inserted)
        await tx
          .update(boardAutomations)
          .set(values)
          .where(
            and(
              eq(boardAutomations.id, rule.id),
              eq(boardAutomations.boardId, boardId),
            ),
          );
    }

    // The seed rewrites canonical rows outside the event stream; bump
    // the board sequence so connected clients detect the change as a
    // gap/hello mismatch and resync instead of keeping stale dates.
    await allocateBoardSeq(tx, boardId);

    // Report what is actually in the database, not the dataset constants:
    // rows skipped over stable-id conflicts must not inflate the log.
    // Sequential: a transaction is one connection, and parallel
    // queries on it are deprecated by pg.
    const countRows = async (rows: Promise<Array<{ id: string }>>) =>
      (await rows).length;
    const columnCount = await countRows(
      tx
        .select({ id: columns.id })
        .from(columns)
        .where(
          and(eq(columns.boardId, boardId), sql`${columns.archivedAt} is null`),
        ),
    );
    const cardCount = await countRows(
      tx
        .select({ id: cards.id })
        .from(cards)
        .innerJoin(columns, eq(columns.id, cards.columnId))
        .where(
          and(
            eq(columns.boardId, boardId),
            sql`${columns.archivedAt} is null`,
            sql`${cards.archivedAt} is null`,
          ),
        ),
    );
    const archivedColumnCount = await countRows(
      tx
        .select({ id: columns.id })
        .from(columns)
        .where(
          and(
            eq(columns.boardId, boardId),
            sql`${columns.archivedAt} is not null`,
          ),
        ),
    );
    const archivedCardCount = await countRows(
      tx
        .select({ id: cards.id })
        .from(cards)
        .innerJoin(columns, eq(columns.id, cards.columnId))
        .where(
          and(
            eq(columns.boardId, boardId),
            sql`(${cards.archivedAt} is not null or ${columns.archivedAt} is not null)`,
          ),
        ),
    );
    const commentCount = await countRows(
      tx
        .select({ id: cardComments.id })
        .from(cardComments)
        .where(eq(cardComments.boardId, boardId)),
    );
    const checklistCount = await countRows(
      tx
        .select({ id: checklistItems.id })
        .from(checklistItems)
        .where(eq(checklistItems.boardId, boardId)),
    );
    const labelCount = await countRows(
      tx
        .select({ id: boardLabels.id })
        .from(boardLabels)
        .where(eq(boardLabels.boardId, boardId)),
    );
    const automationCount = await countRows(
      tx
        .select({ id: boardAutomations.id })
        .from(boardAutomations)
        .where(eq(boardAutomations.boardId, boardId)),
    );
    const memberCount = await countRows(
      tx
        .select({ id: memberships.userId })
        .from(memberships)
        .where(eq(memberships.boardId, boardId)),
    );
    return {
      boardId,
      initialized: !alreadyInitialized,
      columns: columnCount,
      cards: cardCount,
      comments: commentCount,
      checklistItems: checklistCount,
      archivedCards: archivedCardCount,
      archivedColumns: archivedColumnCount,
      automations: automationCount,
      labels: labelCount,
      members: memberCount,
    };
  });
}
