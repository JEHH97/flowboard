import { pool } from "./platform/db/index.js";
import { DEMO_EMAIL, seedDemoSprint } from "./modules/demo/seed.js";

if (process.env.NODE_ENV === "production" && !process.env.DEMO_PASSWORD)
  throw new Error("DEMO_PASSWORD must be set to seed the demo in production");
if (
  process.env.DEMO_PASSWORD &&
  (process.env.DEMO_PASSWORD.length < 10 ||
    process.env.DEMO_PASSWORD.length > 128)
)
  throw new Error(
    "DEMO_PASSWORD must be 10-128 characters or the demo login will reject it",
  );

try {
  const result = await seedDemoSprint({
    demoPassword: process.env.DEMO_PASSWORD ?? "flowboard-demo-password",
  });
  console.log(
    `Demo sprint ready for ${DEMO_EMAIL}: board ${result.boardId} ` +
      `(${result.initialized ? "seeded" : "refreshed"}, ` +
      `${result.columns} columns, ${result.cards} cards, ` +
      `${result.comments} comments, ${result.checklistItems} checklist items, ` +
      `${result.archivedCards} archived cards in ${result.archivedColumns} archived columns, ` +
      `${result.labels} labels, ${result.members} members).`,
  );
} finally {
  await pool.end();
}
