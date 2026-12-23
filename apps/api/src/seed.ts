import { pool } from "./db/index.js";
import { DEMO_EMAIL, seedDemoSprint } from "./demo-seed.js";

if (process.env.NODE_ENV === "production" && !process.env.DEMO_PASSWORD)
  throw new Error("DEMO_PASSWORD must be set to seed the demo in production");

try {
  const result = await seedDemoSprint({
    demoPassword: process.env.DEMO_PASSWORD ?? "flowboard-demo-password",
  });
  console.log(
    `Demo sprint ready for ${DEMO_EMAIL}: board ${result.boardId} ` +
      `(${result.initialized ? "seeded" : "refreshed"}, ` +
      `${result.columns} columns, ${result.cards} cards, ` +
      `${result.labels} labels, ${result.members} members).`,
  );
} finally {
  await pool.end();
}
