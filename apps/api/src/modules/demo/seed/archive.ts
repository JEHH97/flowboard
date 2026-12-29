import { and, eq } from "drizzle-orm";
import {
  boardActivity,
  cardComments,
  cardLabels,
  cards,
  checklistItems,
  columns,
} from "../../../platform/db/schema.js";
import { stableId } from "../data/identity.js";
import { DEMO_TEAM } from "../data/team.js";
import { type DemoColumnKey } from "../data/board.js";
import { DEMO_ARCHIVED_CARDS, DEMO_ARCHIVED_COLUMN } from "../data/archive.js";
import { resolveUser, type SeedContext } from "./context.js";

/**
 * Canonical trash: archived column/cards, their preserved
 * comment/checklist and archive activity. Permanent deletion
 * from the trash is final and never resurrected.
 */
export async function seedArchive(
  ctx: SeedContext,
  labelIds: Map<string, string>,
  columnIds: Map<DemoColumnKey, string>,
): Promise<void> {
  const { tx, now, boardId } = ctx;
  // Canonical trash (Phase 3d): see DEMO_ARCHIVED_CARDS for the
  // refresh criterion. Only canonical ids on this board are ever
  // written; visitor-archived rows are untouched, and a canonical
  // row with a permanent-deletion activity entry stays deleted.
  const resolveSeedUser = (key: string) => resolveUser(ctx, key);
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
}
