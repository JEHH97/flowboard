import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type pg from "pg";

export interface MigrationResult {
  applied: string[];
  skipped: string[];
}

const defaultMigrationsDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../migrations",
);

const checksum = (content: string) =>
  createHash("sha256").update(content).digest("hex");

/**
 * Applies every unrecorded .sql migration in filename order.
 *
 * Each migration runs in its own transaction together with its
 * schema_migrations record, and a session advisory lock serializes
 * concurrent migrators (for example two API replicas starting together).
 * 0001_init.sql is idempotent, so a database created before this migrator
 * existed is adopted safely: 0001 is recorded and later migrations upgrade
 * it in place.
 */
export async function runMigrations(
  pool: pg.Pool,
  migrationsDir: string = defaultMigrationsDir,
): Promise<MigrationResult> {
  const files = (await readdir(migrationsDir))
    .filter((file) => file.endsWith(".sql"))
    .sort();
  const client = await pool.connect();
  const applied: string[] = [];
  const skipped: string[] = [];
  try {
    await client.query(
      "SELECT pg_advisory_lock(hashtext('flowboard_migrations'))",
    );
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id text PRIMARY KEY,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    const recorded = new Map<string, string>(
      (
        await client.query<{ id: string; checksum: string }>(
          "SELECT id, checksum FROM schema_migrations",
        )
      ).rows.map((row) => [row.id, row.checksum]),
    );
    for (const file of files) {
      const sql = await readFile(path.join(migrationsDir, file), "utf8");
      const hash = checksum(sql);
      const existing = recorded.get(file);
      if (existing !== undefined) {
        if (existing !== hash)
          throw new Error(
            `Migration ${file} was already applied with different content; ` +
              "applied migrations must not be edited",
          );
        skipped.push(file);
        continue;
      }
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query(
          "INSERT INTO schema_migrations (id, checksum) VALUES ($1, $2)",
          [file, hash],
        );
        await client.query("COMMIT");
        applied.push(file);
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error(`Migration ${file} failed`, { cause: error });
      }
    }
    return { applied, skipped };
  } finally {
    await client
      .query("SELECT pg_advisory_unlock(hashtext('flowboard_migrations'))")
      .catch(() => undefined);
    client.release();
  }
}
