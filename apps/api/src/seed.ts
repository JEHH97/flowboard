import { eq } from "drizzle-orm";
import { db, pool } from "./db/index.js";
import { upsertDemoUser } from "./demo-user.js";
import {
  boardLabels,
  boards,
  cardLabels,
  cards,
  columns,
  memberships,
  workspaces,
} from "./db/schema.js";

const email = "demo@flowboard.dev";
if (process.env.NODE_ENV === "production" && !process.env.DEMO_PASSWORD)
  throw new Error("DEMO_PASSWORD must be set to seed the demo in production");
const user = await upsertDemoUser(
  email,
  "Flowboard Demo",
  process.env.DEMO_PASSWORD ?? "flowboard-demo-password",
);
if (user) {
  let [workspace] = await db
    .select()
    .from(workspaces)
    .where(eq(workspaces.ownerId, user.id))
    .limit(1);
  if (!workspace)
    [workspace] = await db
      .insert(workspaces)
      .values({ name: "Product Studio", ownerId: user.id })
      .returning();
  if (workspace) {
    let [board] = await db
      .select()
      .from(boards)
      .where(eq(boards.workspaceId, workspace.id))
      .limit(1);
    if (!board)
      [board] = await db
        .insert(boards)
        .values({ workspaceId: workspace.id, name: "Product Launch" })
        .returning();
    if (board) {
      await db
        .insert(memberships)
        .values({ userId: user.id, boardId: board.id, role: "owner" })
        .onConflictDoNothing();
      await db
        .insert(boardLabels)
        .values([
          { boardId: board.id, name: "Research", color: "#d8e9c9" },
          { boardId: board.id, name: "Planning", color: "#dce7f5" },
        ])
        .onConflictDoNothing();
      const existing = await db
        .select()
        .from(columns)
        .where(eq(columns.boardId, board.id));
      if (!existing.length) {
        const createdColumns = await db
          .insert(columns)
          .values([
            { boardId: board.id, name: "Ideas", order: 1024 },
            { boardId: board.id, name: "In progress", order: 2048 },
            { boardId: board.id, name: "Done", order: 3072 },
          ])
          .returning();
        const firstColumn = createdColumns[0];
        if (firstColumn) {
          const seedCards = await db
            .insert(cards)
            .values([
              {
                columnId: firstColumn.id,
                title: "Map the first customer journey",
                order: 1024,
              },
              {
                columnId: firstColumn.id,
                title: "Agree on the launch checklist",
                order: 2048,
              },
            ])
            .returning();
          const labelRows = await db
            .select()
            .from(boardLabels)
            .where(eq(boardLabels.boardId, board.id));
          const labelId = (name: string) =>
            labelRows.find((label) => label.name === name)?.id;
          const links = [
            { card: seedCards[0], label: labelId("Research") },
            { card: seedCards[1], label: labelId("Planning") },
          ].flatMap(({ card, label }) =>
            card && label ? [{ cardId: card.id, labelId: label }] : [],
          );
          if (links.length) await db.insert(cardLabels).values(links);
        }
      }
    }
  }
}
await pool.end();
console.log(`Demo workspace ready for ${email}.`);
