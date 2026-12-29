import { X509Certificate } from "node:crypto";
import { readFile, readFileSync } from "node:fs";
import { promisify } from "node:util";

const readFileAsync = promisify(readFile);

/**
 * Operator-provided SMTP CA bundle (SMTP_CA_FILE), for relays whose
 * certificate chains to a private CA. The bundle is an *additional*
 * trust anchor on top of the system roots; certificate verification
 * itself is never relaxed. Loading is fail-closed: an unreadable or
 * unparsable file aborts startup / the send instead of silently
 * falling back to system roots only, which would either break the
 * private relay or mask a misconfiguration.
 */
export function parseSmtpCaBundle(content: string): string {
  if (/PRIVATE KEY/.test(content))
    throw new Error(
      "SMTP_CA_FILE must contain CA certificates only, not a private key",
    );
  const blocks = content.match(
    /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g,
  );
  if (!blocks?.length)
    throw new Error("SMTP_CA_FILE does not contain a PEM certificate");
  for (const block of blocks) {
    try {
      // createSecureContext silently ignores garbage, so parse each
      // certificate explicitly to fail closed on a bad bundle.
      new X509Certificate(block);
    } catch {
      throw new Error("SMTP_CA_FILE contains an invalid PEM certificate");
    }
  }
  return content;
}

export function loadSmtpCaSync(path: string): string {
  let content: string;
  try {
    content = readFileSync(path, "utf8");
  } catch {
    throw new Error(`SMTP_CA_FILE cannot be read: ${path}`);
  }
  return parseSmtpCaBundle(content);
}

export async function loadSmtpCa(path: string): Promise<string> {
  let content: string;
  try {
    content = await readFileAsync(path, "utf8");
  } catch {
    throw new Error(`SMTP_CA_FILE cannot be read: ${path}`);
  }
  return parseSmtpCaBundle(content);
}
