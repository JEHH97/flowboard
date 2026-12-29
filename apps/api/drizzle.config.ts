import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/platform/db/schema.ts",
  out: "./migrations",
  verbose: true,
  dbCredentials: {
    url: process.env.DATABASE_URL!,
  },
});
