import { describe, expect, it } from "vitest";
import { terminalJobPayload } from "@api/platform/jobs";
import {
  decryptMailText,
  encryptMailText,
  inviteMailJobPayload,
  mailTextFromJobPayload,
} from "@api/platform/mail/job-payload";

const SECRET = "instance-secret-for-tests-only";
const TOKEN = "live-invite-token-value";
const TEXT = `Open this link:\nhttps://flowboard.example.com/invite/${TOKEN}\n`;
const CONTEXT = { to: "Invitee@Example.com", inviteTokenHash: "abc123hash" };

describe("mail.send payload encryption", () => {
  it("never persists the invite token in clear", () => {
    const payload = inviteMailJobPayload(SECRET, {
      to: "invitee@example.com",
      subject: "You were invited to a Flowboard board",
      text: TEXT,
      inviteTokenHash: CONTEXT.inviteTokenHash,
    });
    const persisted = JSON.stringify(payload);
    expect(persisted).not.toContain(TOKEN);
    expect(persisted).not.toContain("invite/");
    expect(payload).not.toHaveProperty("text");
    expect(payload.to).toBe("invitee@example.com");
    expect(payload.inviteTokenHash).toBe(CONTEXT.inviteTokenHash);
    expect(mailTextFromJobPayload(SECRET, payload)).toBe(TEXT);
  });

  it("uses a fresh IV per payload", () => {
    const first = encryptMailText(SECRET, TEXT, CONTEXT);
    const second = encryptMailText(SECRET, TEXT, CONTEXT);
    expect(first.iv).not.toBe(second.iv);
    expect(first.data).not.toBe(second.data);
    expect(decryptMailText(SECRET, first, CONTEXT)).toBe(TEXT);
    expect(decryptMailText(SECRET, second, CONTEXT)).toBe(TEXT);
  });

  it("rejects tampering, wrong secrets and transplanted ciphertexts", () => {
    const envelope = encryptMailText(SECRET, TEXT, CONTEXT);
    const flip = (value: string) =>
      (value.startsWith("A") ? "B" : "A") + value.slice(1);
    expect(
      decryptMailText(
        SECRET,
        { ...envelope, data: flip(envelope.data) },
        CONTEXT,
      ),
    ).toBeNull();
    expect(
      decryptMailText(
        SECRET,
        { ...envelope, tag: flip(envelope.tag) },
        CONTEXT,
      ),
    ).toBeNull();
    expect(
      decryptMailText(SECRET, { ...envelope, iv: flip(envelope.iv) }, CONTEXT),
    ).toBeNull();
    expect(
      decryptMailText("a-different-instance-secret", envelope, CONTEXT),
    ).toBeNull();
    // AAD binding: same ciphertext, other recipient or invitation.
    expect(
      decryptMailText(SECRET, envelope, {
        ...CONTEXT,
        to: "other@example.com",
      }),
    ).toBeNull();
    expect(
      decryptMailText(SECRET, envelope, {
        ...CONTEXT,
        inviteTokenHash: "anotherhash",
      }),
    ).toBeNull();
    expect(decryptMailText(SECRET, null, CONTEXT)).toBeNull();
    expect(decryptMailText(SECRET, { v: 2 }, CONTEXT)).toBeNull();
    expect(decryptMailText(SECRET, "garbage", CONTEXT)).toBeNull();
  });

  it("honours legacy clear-text payloads and drops unrecoverable ones", () => {
    // Enqueued before encryption existed: still deliverable.
    expect(
      mailTextFromJobPayload(SECRET, {
        to: "invitee@example.com",
        text: TEXT,
        inviteTokenHash: CONTEXT.inviteTokenHash,
      }),
    ).toBe(TEXT);
    expect(
      mailTextFromJobPayload(SECRET, { to: "invitee@example.com" }),
    ).toBeNull();
    expect(
      mailTextFromJobPayload(SECRET, {
        to: "invitee@example.com",
        encryptedText: { v: 1, alg: "A256GCM", iv: "x", tag: "y", data: "z" },
        inviteTokenHash: CONTEXT.inviteTokenHash,
      }),
    ).toBeNull();
    expect(
      mailTextFromJobPayload(SECRET, {
        encryptedText: encryptMailText(SECRET, TEXT, CONTEXT),
      }),
    ).toBeNull();
  });

  it("still redacts the payload at terminal state", () => {
    const payload = inviteMailJobPayload(SECRET, {
      to: "invitee@example.com",
      subject: "You were invited to a Flowboard board",
      text: TEXT,
      inviteTokenHash: CONTEXT.inviteTokenHash,
    });
    expect(terminalJobPayload("mail.send", payload)).toEqual({
      redacted: true,
    });
  });
});
