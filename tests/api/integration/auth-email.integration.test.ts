import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { desc, eq, sql } from "drizzle-orm";
import { buildApp } from "@api/app";
import { loadConfig } from "@api/platform/config";
import { db } from "@api/platform/db/index";
import {
  authEmailTokens,
  jobs,
  users,
  workspaces,
} from "@api/platform/db/schema";
import {
  authMailJobPayload,
  mailTextFromJobPayload,
} from "@api/platform/mail/job-payload";
import { cleanupAuthEmailState } from "@api/platform/mail/auth-email";
import { jobHandlers } from "@api/modules/jobs/handlers";

const suite = process.env.DATABASE_URL ? describe : describe.skip;
const stamp = Date.now();
const email = (name: string) => `${name}-${stamp}@example.com`;

function cookieOf(headers: Record<string, unknown>): string {
  const raw = headers["set-cookie"];
  return (Array.isArray(raw) ? raw : raw ? [raw] : [])
    .map((value) => String(value).split(";")[0])
    .join("; ");
}

suite("email verification and activation", () => {
  let app: FastifyInstance;
  let legacyApp: FastifyInstance;
  const config = loadConfig({
    DATABASE_URL: process.env.DATABASE_URL,
    JWT_SECRET: "a".repeat(48),
    REFRESH_TOKEN_SECRET: "b".repeat(48),
    WEB_ORIGIN: "http://localhost:3001",
    APP_PUBLIC_URL: "http://localhost:3001",
    SMTP_URL: "smtp://relay.local:25",
    SMTP_ALLOW_PLAINTEXT: "true",
    AUTH_EMAIL_MODE: "required",
  });

  beforeAll(async () => {
    app = await buildApp({ config });
    legacyApp = await buildApp({
      config: { ...config, authEmailMode: "off", authEmailEnabled: false },
    });
  });
  afterAll(async () => {
    await app.close();
    await legacyApp.close();
  });

  async function latestToken(to: string, purpose: string): Promise<string> {
    const [job] = await db
      .select({ payload: jobs.payload })
      .from(jobs)
      .where(
        sql`${jobs.payload}->>'to' = ${to} and ${jobs.payload}->>'authPurpose' = ${purpose}`,
      )
      .orderBy(desc(jobs.createdAt))
      .limit(1);
    expect(job).toBeTruthy();
    const text = mailTextFromJobPayload(
      config.refreshTokenSecret,
      job!.payload,
    );
    const token = text?.match(/#token=([A-Za-z0-9_-]+)/)?.[1];
    expect(token).toBeTruthy();
    return token as string;
  }

  async function activate(to: string, password = "safe-test-password") {
    const token = await latestToken(to, "verify_email");
    const verified = await app.inject({
      method: "POST",
      url: "/auth/verify-email",
      payload: { token, password },
    });
    expect(verified.statusCode).toBe(200);
    const login = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: to, password },
    });
    expect(login.statusCode).toBe(200);
    return { token, cookie: cookieOf(login.headers), user: login.json() };
  }

  it("registers pending generically, activates once and creates the first board", async () => {
    const to = email("pending");
    const capabilities = await app.inject({
      method: "GET",
      url: "/auth/capabilities",
    });
    expect(capabilities.json()).toMatchObject({
      authEmailEnabled: true,
      emailVerification: "required",
      passwordReset: true,
    });
    const registered = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email: to, displayName: "Pending", locale: "es" },
    });
    expect(registered.statusCode).toBe(202);
    expect(registered.json()).toEqual({ status: "check_email" });
    expect(registered.headers["set-cookie"]).toBeUndefined();
    const [pending] = await db.select().from(users).where(eq(users.email, to));
    expect(pending?.passwordHash).toBeNull();
    expect(pending?.emailVerifiedAt).toBeNull();
    expect(
      await db
        .select()
        .from(workspaces)
        .where(eq(workspaces.ownerId, pending!.id)),
    ).toHaveLength(0);

    const { token, cookie } = await activate(to);
    const reuse = await app.inject({
      method: "POST",
      url: "/auth/verify-email",
      payload: { token, password: "another-safe-password" },
    });
    expect(reuse.statusCode).toBe(400);
    const me = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { cookie },
    });
    expect(me.json()).toMatchObject({ email: to, emailVerified: true });
    const boards = await app.inject({
      method: "GET",
      url: "/boards",
      headers: { cookie },
    });
    expect(boards.json()).toHaveLength(1);

    const again = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email: to, displayName: "Again" },
    });
    expect(again.statusCode).toBe(202);
    expect(again.json()).toEqual({ status: "check_email" });
    const reserved = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email: "demo@flowboard.dev" },
    });
    expect(reserved.statusCode).toBe(202);
    expect(reserved.json()).toEqual({ status: "check_email" });
  });

  it("gates legacy invite acceptance and persistent access until verified", async () => {
    const ownerEmail = email("owner");
    await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email: ownerEmail, displayName: "Owner" },
    });
    const owner = await activate(ownerEmail);
    const boards = await app.inject({
      method: "GET",
      url: "/boards",
      headers: { cookie: owner.cookie },
    });
    const boardId = boards.json()[0].id as string;

    const legacyEmail = email("legacy");
    const legacyRegister = await legacyApp.inject({
      method: "POST",
      url: "/auth/register",
      payload: {
        email: legacyEmail,
        password: "legacy-test-password",
        displayName: "Legacy",
      },
    });
    expect(legacyRegister.statusCode).toBe(201);
    const legacyCookie = cookieOf(legacyRegister.headers);
    const tokenAttempt = await app.inject({
      method: "POST",
      url: "/api-tokens",
      headers: { cookie: legacyCookie },
      payload: { name: "blocked" },
    });
    expect(tokenAttempt.statusCode).toBe(403);
    expect(tokenAttempt.json().code).toBe("EMAIL_NOT_VERIFIED");

    const invite = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/invites`,
      headers: { cookie: owner.cookie },
      payload: { email: legacyEmail, role: "editor" },
    });
    expect(invite.statusCode).toBe(201);
    const inviteToken = invite.json().inviteUrl.split("/invite/")[1];
    const blocked = await app.inject({
      method: "POST",
      url: `/invites/${inviteToken}/accept`,
      headers: { cookie: legacyCookie },
      payload: {},
    });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().code).toBe("EMAIL_NOT_VERIFIED");

    const resend = await app.inject({
      method: "POST",
      url: "/auth/resend-verification",
      payload: { email: legacyEmail, locale: "en" },
    });
    expect(resend.statusCode).toBe(202);
    const verifyToken = await latestToken(legacyEmail, "verify_email");
    const verified = await app.inject({
      method: "POST",
      url: "/auth/verify-email",
      headers: { cookie: legacyCookie },
      payload: { token: verifyToken },
    });
    expect(verified.statusCode).toBe(200);
    const accepted = await app.inject({
      method: "POST",
      url: `/invites/${inviteToken}/accept`,
      headers: { cookie: legacyCookie },
      payload: {},
    });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json()).toMatchObject({ accepted: true, role: "editor" });
  });
  it("forgot is generic and reset revokes sessions and API tokens", async () => {
    const to = email("reset");
    await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email: to, displayName: "Reset" },
    });
    const account = await activate(to, "old-safe-password");
    const createdToken = await app.inject({
      method: "POST",
      url: "/api-tokens",
      headers: { cookie: account.cookie },
      payload: { name: "before reset" },
    });
    expect(createdToken.statusCode).toBe(201);

    const missing = await app.inject({
      method: "POST",
      url: "/auth/forgot-password",
      payload: { email: email("missing") },
    });
    const forgot = await app.inject({
      method: "POST",
      url: "/auth/forgot-password",
      payload: { email: to, locale: "es" },
    });
    expect(missing.statusCode).toBe(202);
    expect(forgot.statusCode).toBe(202);
    expect(forgot.json()).toEqual(missing.json());
    const stillSignedIn = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { cookie: account.cookie },
    });
    expect(stillSignedIn.statusCode).toBe(200);

    const token = await latestToken(to, "password_reset");
    const reset = await app.inject({
      method: "POST",
      url: "/auth/reset-password",
      payload: { token, password: "new-safe-password", locale: "es" },
    });
    expect(reset.statusCode).toBe(200);
    const reuse = await app.inject({
      method: "POST",
      url: "/auth/reset-password",
      payload: { token, password: "third-safe-password" },
    });
    expect(reuse.statusCode).toBe(400);
    const oldSession = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { cookie: account.cookie },
    });
    expect(oldSession.statusCode).toBe(401);
    const oldLogin = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: to, password: "old-safe-password" },
    });
    expect(oldLogin.statusCode).toBe(401);
    const newLogin = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: to, password: "new-safe-password" },
    });
    expect(newLogin.statusCode).toBe(200);
    expect(newLogin.json()).toMatchObject({ emailVerified: true });
    const tokens = await app.inject({
      method: "GET",
      url: "/api-tokens",
      headers: { cookie: cookieOf(newLogin.headers) },
    });
    expect(tokens.json().items[0].revokedAt).toBeTruthy();
  });

  it("forgot on a pending account sends activation, not reset", async () => {
    const to = email("pending-forgot");
    await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email: to, displayName: "Pending Forgot" },
    });
    // Move past the resend cooldown without waiting in the test.
    await db.execute(
      sql`update auth_email_tokens set created_at = now() - interval '2 minutes' where email = ${to}`,
    );
    const forgot = await app.inject({
      method: "POST",
      url: "/auth/forgot-password",
      payload: { email: to },
    });
    expect(forgot.statusCode).toBe(202);
    const account = await activate(to);
    expect(account.user).toMatchObject({ email: to, emailVerified: true });
  });
  it("rejects expired/cross-purpose tokens and consumes concurrently once", async () => {
    const expiredEmail = email("expired");
    await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email: expiredEmail, displayName: "Expired" },
    });
    const expiredToken = await latestToken(expiredEmail, "verify_email");
    await db.execute(
      sql`update auth_email_tokens set expires_at = now() - interval '1 minute' where email = ${expiredEmail}`,
    );
    const expired = await app.inject({
      method: "POST",
      url: "/auth/verify-email",
      payload: { token: expiredToken, password: "safe-test-password" },
    });
    expect(expired.statusCode).toBe(400);
    const crossPurpose = await app.inject({
      method: "POST",
      url: "/auth/reset-password",
      payload: { token: expiredToken, password: "safe-test-password" },
    });
    expect(crossPurpose.statusCode).toBe(400);

    const raceEmail = email("race");
    await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email: raceEmail, displayName: "Race" },
    });
    const raceToken = await latestToken(raceEmail, "verify_email");
    const attempts = await Promise.all([
      app.inject({
        method: "POST",
        url: "/auth/verify-email",
        payload: { token: raceToken, password: "race-safe-password" },
      }),
      app.inject({
        method: "POST",
        url: "/auth/verify-email",
        payload: { token: raceToken, password: "race-safe-password" },
      }),
    ]);
    expect(attempts.map((r) => r.statusCode).sort()).toEqual([200, 400]);
  });

  it("cooldown/cap issuance, invalidates prior tokens and cleans pending", async () => {
    const to = email("cooldown");
    await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email: to, displayName: "Cooldown" },
    });
    const first = await latestToken(to, "verify_email");
    await app.inject({
      method: "POST",
      url: "/auth/resend-verification",
      payload: { email: to },
    });
    expect(await latestToken(to, "verify_email")).toBe(first);
    await db.execute(
      sql`update auth_email_tokens set created_at = now() - interval '2 minutes' where email = ${to}`,
    );
    await app.inject({
      method: "POST",
      url: "/auth/resend-verification",
      payload: { email: to },
    });
    const second = await latestToken(to, "verify_email");
    expect(second).not.toBe(first);
    const old = await app.inject({
      method: "POST",
      url: "/auth/verify-email",
      payload: { token: first, password: "safe-test-password" },
    });
    expect(old.statusCode).toBe(400);

    await db.execute(
      sql`update users set created_at = now() - interval '8 days' where email = ${to}`,
    );
    await cleanupAuthEmailState();
    expect(
      await db.select().from(users).where(eq(users.email, to)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(authEmailTokens)
        .where(eq(authEmailTokens.email, to)),
    ).toHaveLength(0);
  });

  it("off/demo modes send nothing and obsolete mail jobs discard", async () => {
    const capabilities = await legacyApp.inject({
      method: "GET",
      url: "/auth/capabilities",
    });
    expect(capabilities.json()).toMatchObject({
      authEmailEnabled: false,
      emailVerification: "unavailable",
      passwordReset: false,
    });
    const before = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(jobs)
      .where(sql`${jobs.payload}->>'to' = 'demo@flowboard.dev'`);
    const demoForgot = await app.inject({
      method: "POST",
      url: "/auth/forgot-password",
      payload: { email: "demo@flowboard.dev" },
    });
    expect(demoForgot.statusCode).toBe(202);
    const after = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(jobs)
      .where(sql`${jobs.payload}->>'to' = 'demo@flowboard.dev'`);
    expect(after[0]?.count).toBe(before[0]?.count);

    const to = email("obsolete-job");
    await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email: to, displayName: "Obsolete" },
    });
    await activate(to);
    const [row] = await db
      .select()
      .from(authEmailTokens)
      .where(eq(authEmailTokens.email, to));
    const payload = authMailJobPayload(config.refreshTokenSecret, {
      to,
      subject: "Verify",
      text: "https://localhost:3001/auth/verify-email#token=obsolete",
      authPurpose: "verify_email",
      authTokenHash: row!.tokenHash,
    });
    await expect(
      jobHandlers(config)["mail.send"]!(payload),
    ).resolves.toBeUndefined();
  });
});
