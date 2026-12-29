import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from "node:crypto";

/**
 * Encryption for `mail.send` job payloads at rest.
 *
 * An invitation email contains a live invite token in its link, and
 * the job row may sit pending (or retrying) in the database for a
 * while. The message text is therefore stored AES-256-GCM encrypted
 * under a key derived (HKDF-SHA256, domain-separated) from the
 * instance refresh-token secret, instead of in clear. The recipient
 * and the invitation token hash stay in clear so the handler can
 * verify the invitation is still live before decrypting; both are
 * bound into the GCM additional data, so a ciphertext cannot be
 * transplanted onto another recipient or invitation.
 *
 * Compatibility: payloads enqueued before this change carry a clear
 * `text` field and are still honoured, so an upgrade does not lose
 * pending invitation mail. Terminal payloads are redacted either
 * way (see terminalJobPayload). Rotating REFRESH_TOKEN_SECRET makes
 * still-pending encrypted payloads undecryptable; the handler
 * discards those sends (the invite link was also returned to the
 * inviter, who can re-invite).
 */

export interface EncryptedMailText {
  v: 1 | 2;
  alg: "A256GCM";
  iv: string;
  tag: string;
  data: string;
}

function deriveKey(instanceSecret: string): Buffer {
  return Buffer.from(
    hkdfSync(
      "sha256",
      instanceSecret,
      "flowboard",
      "mail.send payload encryption v1",
      32,
    ),
  );
}

export type MailPayloadContext =
  | { to: string; inviteTokenHash: string }
  | { to: string; authPurpose: string; authTokenHash: string };

function additionalData(context: MailPayloadContext): Buffer {
  return Buffer.from(
    "inviteTokenHash" in context
      ? `flowboard:mail.send:v1:${context.to.toLowerCase()}:${context.inviteTokenHash}`
      : `flowboard:mail.send:v2:${context.to.toLowerCase()}:${context.authPurpose}:${context.authTokenHash}`,
    "utf8",
  );
}

export function encryptMailText(
  instanceSecret: string,
  plaintext: string,
  context: MailPayloadContext,
): EncryptedMailText {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", deriveKey(instanceSecret), iv);
  cipher.setAAD(additionalData(context));
  const data = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  return {
    v: "inviteTokenHash" in context ? 1 : 2,
    alg: "A256GCM",
    iv: iv.toString("base64url"),
    tag: cipher.getAuthTag().toString("base64url"),
    data: data.toString("base64url"),
  };
}

/** Returns null for any malformed, tampered or wrong-key envelope. */
export function decryptMailText(
  instanceSecret: string,
  envelope: unknown,
  context: MailPayloadContext,
): string | null {
  if (!envelope || typeof envelope !== "object") return null;
  const { v, alg, iv, tag, data } = envelope as Record<string, unknown>;
  if (v !== ("inviteTokenHash" in context ? 1 : 2) || alg !== "A256GCM")
    return null;
  if (
    typeof iv !== "string" ||
    typeof tag !== "string" ||
    typeof data !== "string"
  )
    return null;
  try {
    const ivBytes = Buffer.from(iv, "base64url");
    const tagBytes = Buffer.from(tag, "base64url");
    if (ivBytes.length !== 12 || tagBytes.length !== 16) return null;
    const decipher = createDecipheriv(
      "aes-256-gcm",
      deriveKey(instanceSecret),
      ivBytes,
    );
    decipher.setAAD(additionalData(context));
    decipher.setAuthTag(tagBytes);
    return Buffer.concat([
      decipher.update(Buffer.from(data, "base64url")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    return null;
  }
}

/** Builds the persisted payload for an invitation email job. */
export function inviteMailJobPayload(
  instanceSecret: string,
  input: {
    to: string;
    subject: string;
    text: string;
    inviteTokenHash: string;
  },
): Record<string, unknown> {
  return {
    to: input.to,
    subject: input.subject,
    inviteTokenHash: input.inviteTokenHash,
    encryptedText: encryptMailText(instanceSecret, input.text, input),
  };
}

/** Builds the persisted payload for an authentication email job. */
export function authMailJobPayload(
  instanceSecret: string,
  input: {
    to: string;
    subject: string;
    text: string;
    authPurpose: string;
    authTokenHash: string;
  },
): Record<string, unknown> {
  return {
    to: input.to,
    subject: input.subject,
    authPurpose: input.authPurpose,
    authTokenHash: input.authTokenHash,
    encryptedText: encryptMailText(instanceSecret, input.text, input),
  };
}

/**
 * Resolves the message text from a persisted payload: decrypts the
 * current envelope, honours legacy clear-text payloads enqueued
 * before encryption existed, and returns null when the text cannot
 * be recovered (tampered, or the instance secret rotated).
 */
export function mailTextFromJobPayload(
  instanceSecret: string,
  payload: Record<string, unknown>,
): string | null {
  if (payload.encryptedText !== undefined) {
    if (typeof payload.to !== "string") return null;
    if (typeof payload.inviteTokenHash === "string")
      return decryptMailText(instanceSecret, payload.encryptedText, {
        to: payload.to,
        inviteTokenHash: payload.inviteTokenHash,
      });
    if (
      typeof payload.authPurpose === "string" &&
      typeof payload.authTokenHash === "string"
    )
      return decryptMailText(instanceSecret, payload.encryptedText, {
        to: payload.to,
        authPurpose: payload.authPurpose,
        authTokenHash: payload.authTokenHash,
      });
    return null;
  }
  return typeof payload.text === "string" ? payload.text : null;
}
