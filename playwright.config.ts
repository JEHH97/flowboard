import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/web/e2e",
  timeout: 60000,
  use: {
    baseURL: "http://localhost:3001",
    headless: true,
    screenshot: "only-on-failure",
  },
  reporter: [["list"]],
});
