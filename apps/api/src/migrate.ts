import { loadConfig } from "./platform/config.js";
import { closeDatabase, pool } from "./platform/db/index.js";
import { runMigrations } from "./platform/db/migrate.js";

try {
  loadConfig();
  const result = await runMigrations(pool);
  for (const file of result.applied) console.log(`Applied ${file}`);
  console.log(
    result.applied.length
      ? `Database migrations applied (${result.applied.length}).`
      : "Database is already up to date.",
  );
} catch (error) {
  console.error("Database migration failed", error);
  process.exitCode = 1;
} finally {
  await closeDatabase();
}
