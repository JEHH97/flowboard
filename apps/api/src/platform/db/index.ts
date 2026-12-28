import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema.js";

export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
});
pool.on("error", (error) => {
  console.error("Unexpected PostgreSQL pool error", error);
});
export const db = drizzle(pool, { schema });

export type Database = NodePgDatabase<typeof schema>;
export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
export type Executor = Database | Transaction;

export async function closeDatabase(): Promise<void> {
  await pool.end();
}
