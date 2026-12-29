import { expect, test } from "@playwright/test";

const enabled = process.env.FLOWBOARD_AUTH_EMAIL_E2E === "1";
const mailpit = process.env.MAILPIT_URL ?? "http://localhost:8025";

async function latestLink(email: string, path: string): Promise<string> {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const search = await fetch(
      `${mailpit}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`,
    );
    if (search.ok) {
      const body = (await search.json()) as {
        messages?: Array<{ ID: string }>;
      };
      for (const message of body.messages ?? []) {
        const detail = await fetch(`${mailpit}/api/v1/message/${message.ID}`);
        if (!detail.ok) continue;
        const data = (await detail.json()) as { Text?: string };
        const link = data.Text?.match(
          new RegExp(`https?://[^\\s]+${path}#token=[A-Za-z0-9_-]+`),
        )?.[0];
        if (link) return link;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`No ${path} email for ${email}`);
}

test.describe("auth email with Mailpit", () => {
  test.skip(!enabled, "requires FLOWBOARD_AUTH_EMAIL_E2E=1 and Mailpit");

  test("register, activate, sign in, reset password", async ({ page }) => {
    const email = `auth-e2e-${Date.now()}@example.com`;
    await page.addInitScript(() =>
      window.localStorage.setItem("flowboard-locale", "en"),
    );
    await page.goto("/");
    await page.getByRole("tab", { name: "Create account" }).click();
    await page.getByLabel("Your name").fill("Auth E2E");
    await page.getByLabel("Email").fill(email);
    await page
      .getByRole("button", { name: "Email me an activation link" })
      .click();
    await expect(page.getByText("Check your email.")).toBeVisible();

    await page.goto(await latestLink(email, "/auth/verify-email"));
    await page
      .getByLabel("Create password (new accounts)")
      .fill("auth-e2e-password");
    await page.getByLabel("Confirm password").fill("auth-e2e-password");
    await page.getByRole("button", { name: "Verify email" }).click();
    await expect(page.getByText("You are ready to sign in.")).toBeVisible();
    await page.getByRole("link", { name: "Back to sign in" }).click();
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill("auth-e2e-password");
    await page.getByRole("button", { name: "Open your workspace" }).click();
    await expect(
      page.getByRole("heading", { name: "My first board" }),
    ).toBeVisible();

    await page.context().clearCookies();
    await page.goto("/");
    await page.getByRole("button", { name: "Forgot your password?" }).click();
    await page.getByLabel("Email").fill(email);
    await page.getByRole("button", { name: "Send reset link" }).click();
    await expect(page.getByText("Check your email.")).toBeVisible();
    await page.goto(await latestLink(email, "/auth/reset-password"));
    await page.getByLabel("New password").fill("auth-e2e-new-password");
    await page.getByLabel("Confirm password").fill("auth-e2e-new-password");
    await page.getByRole("button", { name: "Reset password" }).click();
    await expect(page.getByText("You are ready to sign in.")).toBeVisible();
  });
});
