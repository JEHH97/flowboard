import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@api\/(.*)$/, replacement: path.join(root, "apps/api/src/$1") },
      { find: /^@web\/(.*)$/, replacement: path.join(root, "apps/web/src/$1") },
      {
        find: /^@shared\/(.*)$/,
        replacement: path.join(root, "packages/shared/src/$1"),
      },
    ],
  },
  test: {
    include: ["tests/**/*.test.ts"],
    // Integration suites share one Postgres (and Redis): the demo
    // seed's canonical rows and the job queue are global state, so
    // test files running concurrently can claim each other's jobs
    // or deadlock against a concurrent reseed. Serial files keep
    // the suite deterministic; unit files are fast either way.
    fileParallelism: false,
    coverage: {
      provider: "v8",
      include: ["packages/shared/src/domain/**/*.ts"],
      reporter: ["text", "lcov"],
      thresholds: { lines: 70, functions: 70, branches: 70, statements: 70 },
    },
  },
});
