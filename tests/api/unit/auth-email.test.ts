import { describe, expect, it } from "vitest";
import { loadConfig } from "@api/platform/config";
import {
  authEmailTemplate,
  authEmailTokenHash,
} from "@api/platform/mail/auth-email";
import {
  authMailJobPayload,
  mailTextFromJobPayload,
} from "@api/platform/mail/job-payload";

const prod = {
  NODE_ENV: "production",
  DATABASE_URL: "postgres://flowboard:secret@db/flowboard",
  JWT_SECRET: "a".repeat(48),
  REFRESH_TOKEN_SECRET: "b".repeat(48),
  WEB_ORIGIN: "https://flowboard.example.com",
  SMTP_URL: "smtps://user:pass@smtp.example.com:465",
};

describe("auth email configuration", () => {
  it("derives auto/off/required and fails fast when required is unusable", () => {
    expect(loadConfig({}).authEmailEnabled).toBe(false);
    expect(
      loadConfig({ SMTP_URL: "smtp://relay.local:25" }).authEmailEnabled,
    ).toBe(true);
    expect(
      loadConfig({
        SMTP_URL: "smtp://relay.local:25",
        AUTH_EMAIL_MODE: "off",
      }).authEmailEnabled,
    ).toBe(false);
    expect(() => loadConfig({ AUTH_EMAIL_MODE: "required" })).toThrow(
      /SMTP_URL/,
    );
    expect(() =>
      loadConfig({
        AUTH_EMAIL_MODE: "required",
        SMTP_URL: "smtp://relay.local:25",
        RUN_SEED: "true",
      }),
    ).toThrow(/demo mode/);
    expect(() => loadConfig({ AUTH_EMAIL_MODE: "sometimes" })).toThrow(
      /AUTH_EMAIL_MODE/,
    );
  });

  it("requires explicit public URL and sender in production", () => {
    expect(() => loadConfig(prod)).toThrow(/APP_PUBLIC_URL/);
    expect(() =>
      loadConfig({ ...prod, APP_PUBLIC_URL: "https://flowboard.example.com" }),
    ).toThrow(/MAIL_FROM/);
    expect(
      loadConfig({
        ...prod,
        APP_PUBLIC_URL: "https://flowboard.example.com",
        MAIL_FROM: "Flowboard <no-reply@example.com>",
      }).authEmailEnabled,
    ).toBe(true);
    expect(
      loadConfig({ ...prod, AUTH_EMAIL_MODE: "off" }).authEmailEnabled,
    ).toBe(false);
  });
});

describe("auth email tokens and templates", () => {
  it("separates token hashes by purpose", () => {
    expect(authEmailTokenHash("verify_email", "token")).not.toBe(
      authEmailTokenHash("password_reset", "token"),
    );
    expect(authEmailTokenHash("verify_email", "token")).toHaveLength(64);
  });

  it("renders Spanish and English plain-text templates", () => {
    expect(
      authEmailTemplate("activation", "es", "https://x.test/#token=t").text,
    ).toContain("24 horas");
    expect(
      authEmailTemplate("reset", "en", "https://x.test/#token=t").text,
    ).toContain("60 minutes");
    expect(authEmailTemplate("password_changed", "es").subject).toContain(
      "contraseña",
    );
  });

  it("encrypts v2 payloads bound to recipient, purpose and token hash", () => {
    const payload = authMailJobPayload("secret", {
      to: "person@example.com",
      subject: "Reset",
      text: "https://flowboard.example.com/auth/reset-password#token=live",
      authPurpose: "password_reset",
      authTokenHash: "abc123",
    });
    expect(JSON.stringify(payload)).not.toContain("live");
    expect(mailTextFromJobPayload("secret", payload)).toContain("#token=live");
    expect(
      mailTextFromJobPayload("secret", { ...payload, to: "other@example.com" }),
    ).toBeNull();
    expect(
      mailTextFromJobPayload("secret", {
        ...payload,
        authPurpose: "verify_email",
      }),
    ).toBeNull();
  });
});
