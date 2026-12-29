import { and, asc, eq, inArray } from "drizzle-orm";
import {
  boardLabels,
  boards,
  columns,
  workspaces,
} from "../../../platform/db/schema.js";
import {
  DEMO_BOARD_NAME,
  DEMO_WORKSPACE_NAME,
  LEGACY_DEMO_BOARD_NAME,
} from "../data/identity.js";
import { DEMO_COLUMNS } from "../data/board.js";
import type { Executor } from "../../../platform/db/index.js";

/**
 * Locate the managed demo board (canonical columns win, then
 * legacy/sprint adoption, then creation) and reset adopted
 * contents wholesale on first initialization.
 */
export async function locateOrCreateBoard(
  tx: Executor,
  demoUserId: string,
): Promise<{ boardId: string; alreadyInitialized: boolean }> {
  // Locate the managed board: canonical columns inside a demo-owned
  // workspace win; otherwise adopt the legacy/sprint board by name.
  const canonicalColumns = await tx
    .select({ id: columns.id, boardId: columns.boardId })
    .from(columns)
    .innerJoin(boards, eq(boards.id, columns.boardId))
    .innerJoin(workspaces, eq(workspaces.id, boards.workspaceId))
    .where(
      and(
        eq(workspaces.ownerId, demoUserId),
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
      .where(eq(workspaces.ownerId, demoUserId))
      .orderBy(asc(boards.createdAt));
    const adoptable = demoBoards.find(
      (board) =>
        board.name === DEMO_BOARD_NAME || board.name === LEGACY_DEMO_BOARD_NAME,
    );
    if (adoptable) {
      boardId = adoptable.id;
      workspaceId = adoptable.workspaceId;
    } else {
      const [workspace] = await tx
        .select({ id: workspaces.id })
        .from(workspaces)
        .where(eq(workspaces.ownerId, demoUserId))
        .orderBy(asc(workspaces.id))
        .limit(1);
      workspaceId =
        workspace?.id ??
        (
          await tx
            .insert(workspaces)
            .values({ name: DEMO_WORKSPACE_NAME, ownerId: demoUserId })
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
      .where(eq(workspaces.ownerId, demoUserId))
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

  return { boardId, alreadyInitialized };
}
