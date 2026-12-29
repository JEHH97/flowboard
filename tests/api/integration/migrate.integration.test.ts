import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { runMigrations } from "@api/platform/db/migrate";

const databaseUrl = process.env.DATABASE_URL;
const suite = databaseUrl ? describe : describe.skip;
const migrationsDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../apps/api/migrations",
);

function urlFor(database: string): string {
  const url = new URL(databaseUrl as string);
  url.pathname = `/${database}`;
  return url.toString();
}

suite("database migrations", () => {
  const created: string[] = [];

  async function freshDatabase(): Promise<pg.Pool> {
    const name = `flowboard_mig_${crypto.randomUUID().replaceAll("-", "")}`;
    const admin = new pg.Pool({ connectionString: urlFor("postgres") });
    await admin.query(`CREATE DATABASE "${name}"`);
    await admin.end();
    created.push(name);
    return new pg.Pool({ connectionString: urlFor(name) });
  }

  afterAll(async () => {
    const admin = new pg.Pool({ connectionString: urlFor("postgres") });
    for (const name of created)
      await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await admin.end();
  });

  it("migrates an empty database and is idempotent", async () => {
    const pool = await freshDatabase();
    try {
      const first = await runMigrations(pool, migrationsDir);
      expect(first.applied).toEqual([
        "0001_init.sql",
        "0002_phase0_stabilization.sql",
        "0003_phase2_realtime.sql",
        "0004_phase3_activity.sql",
        "0005_phase3_comments.sql",
        "0006_phase3_checklists.sql",
        "0007_phase3_archive.sql",
        "0008_phase3_templates.sql",
        "0009_phase3_automations.sql",
        "0010_member_management.sql",
        "0011_collaboration.sql",
        "0012_user_templates.sql",
        "0013_search.sql",
        "0014_portability_links.sql",
        "0015_platform.sql",
        "0016_api_webhooks.sql",
        "0017_rich_cards.sql",
        "0018_demo_sandbox.sql",
        "0019_demo_sandbox_idle_expiry.sql",
        "0020_email_verification_password_reset.sql",
      ]);
      const second = await runMigrations(pool, migrationsDir);
      expect(second.applied).toEqual([]);
      expect(second.skipped).toHaveLength(20);

      const columns = await pool.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
         WHERE table_name = 'cards' ORDER BY column_name`,
      );
      const names = columns.rows.map((row) => row.column_name);
      expect(names).toContain("version");
      expect(names).not.toContain("labels");
      const tables = await pool.query<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables
         WHERE table_schema = 'public'`,
      );
      expect(tables.rows.map((row) => row.table_name)).toContain("card_labels");
      expect(tables.rows.map((row) => row.table_name)).toContain(
        "checklist_items",
      );
      expect(tables.rows.map((row) => row.table_name)).toContain(
        "board_automations",
      );
    } finally {
      await pool.end();
    }
  }, 30000);

  it("upgrades a 0001-only database with data and backfills labels", async () => {
    const pool = await freshDatabase();
    try {
      const init = await readFile(
        path.join(migrationsDir, "0001_init.sql"),
        "utf8",
      );
      await pool.query(init);
      const user = await pool.query<{ id: string }>(
        `INSERT INTO users (email, password_hash, display_name)
         VALUES ('legacy@example.com', 'hash', 'Legacy') RETURNING id`,
      );
      const workspace = await pool.query<{ id: string }>(
        `INSERT INTO workspaces (name, owner_id) VALUES ('Legacy', $1)
         RETURNING id`,
        [user.rows[0]?.id],
      );
      const board = await pool.query<{ id: string }>(
        `INSERT INTO boards (workspace_id, name) VALUES ($1, 'Legacy board')
         RETURNING id`,
        [workspace.rows[0]?.id],
      );
      await pool.query(
        `INSERT INTO board_labels (board_id, name, color)
         VALUES ($1, 'Research', '#d8e9c9')`,
        [board.rows[0]?.id],
      );
      const column = await pool.query<{ id: string }>(
        `INSERT INTO columns (board_id, name, "order")
         VALUES ($1, 'Ideas', 5) RETURNING id`,
        [board.rows[0]?.id],
      );
      const card = await pool.query<{ id: string }>(
        `INSERT INTO cards (column_id, title, "order", labels)
         VALUES ($1, 'Legacy card', 7, '["Research", "LegacyOnly", "Research"]')
         RETURNING id`,
        [column.rows[0]?.id],
      );

      const result = await runMigrations(pool, migrationsDir);
      expect(result.applied).toContain("0002_phase0_stabilization.sql");

      const upgraded = await pool.query<{
        order: number;
        version: number;
        labels: string[];
      }>(
        `SELECT c."order", c.version,
                array_agg(bl.name ORDER BY bl.name) AS labels
         FROM cards c
         JOIN card_labels cl ON cl.card_id = c.id
         JOIN board_labels bl ON bl.id = cl.label_id
         WHERE c.id = $1
         GROUP BY c.id`,
        [card.rows[0]?.id],
      );
      expect(upgraded.rows[0]?.order).toBe(1024);
      expect(upgraded.rows[0]?.version).toBe(1);
      expect(upgraded.rows[0]?.labels).toEqual(["LegacyOnly", "Research"]);

      const rerun = await runMigrations(pool, migrationsDir);
      expect(rerun.applied).toEqual([]);
    } finally {
      await pool.end();
    }
  }, 30000);
});
