import net from "node:net";
import tls from "node:tls";
import type { ApiConfig } from "../config.js";
import { loadSmtpCa } from "./ca.js";

/**
 * Minimal optional SMTP sender (operator-provided SMTP_URL).
 * Flowboard works fully without email; when SMTP is unset this is a
 * no-op that reports `skipped`. No third-party mail service is
 * contacted by default.
 *
 * Transport security is fail-closed:
 * - `smtps://` uses implicit TLS from the first byte.
 * - `smtp://` requires the server to advertise STARTTLS in EHLO and
 *   upgrades before anything sensitive is sent; without STARTTLS the
 *   send aborts before AUTH and before MAIL FROM.
 * - Plaintext is only possible with the explicit operator opt-in
 *   SMTP_ALLOW_PLAINTEXT=true, and never with credentials: AUTH is
 *   only ever sent over an encrypted connection.
 * TLS always verifies the certificate (rejectUnauthorized) with SNI
 * and a TLS 1.2 floor. SMTP_CA_FILE adds the operator's own CA as an
 * extra trust anchor for both STARTTLS and implicit TLS; an
 * unreadable/invalid bundle aborts the send before connecting.
 */

export type SmtpSecurityMode = "implicit-tls" | "starttls" | "plaintext";

/**
 * Decides the transport security mode for an SMTP URL, rejecting any
 * combination that could put credentials on an unencrypted wire.
 * Throws before any network connection is made.
 */
export function smtpSecurityMode(
  url: URL,
  allowPlaintext: boolean,
): SmtpSecurityMode {
  if (url.protocol !== "smtp:" && url.protocol !== "smtps:")
    throw new Error("SMTP_URL must use the smtp:// or smtps:// scheme");
  if (!url.hostname) throw new Error("SMTP_URL must include a host");
  const hasCredentials = Boolean(url.username || url.password);
  if (url.protocol === "smtps:") return "implicit-tls";
  if (allowPlaintext) {
    if (hasCredentials)
      throw new Error(
        "Refusing plaintext SMTP with credentials: AUTH is only sent " +
          "over TLS (use smtps:// or STARTTLS, or drop the credentials)",
      );
    return "plaintext";
  }
  return "starttls";
}

export interface SmtpReply {
  code: number;
  /** Text of each reply line, without the `250-` / `250 ` prefix. */
  lines: string[];
}

/**
 * Extracts EHLO extensions from a (possibly multiline) 250 reply,
 * e.g. `250-STARTTLS`, `250-AUTH LOGIN PLAIN`, `250 AUTH=LOGIN`.
 * Returns a map of upper-case extension name to its parameters.
 */
export function extensionsFromEhlo(reply: SmtpReply): Map<string, string> {
  const extensions = new Map<string, string>();
  // The first line is the server greeting/domain, not an extension.
  for (const line of reply.lines.slice(1)) {
    const match = /^([A-Za-z0-9][A-Za-z0-9-]*)(?:[ =](.*))?$/.exec(line.trim());
    if (match) extensions.set(match[1].toUpperCase(), (match[2] ?? "").trim());
  }
  return extensions;
}

/** Aborts unless the EHLO reply advertised STARTTLS. */
export function assertStartTlsAdvertised(
  extensions: Map<string, string>,
): void {
  if (!extensions.has("STARTTLS"))
    throw new Error(
      "SMTP server does not advertise STARTTLS; refusing to send " +
        "without TLS (set SMTP_ALLOW_PLAINTEXT=true only for a trusted " +
        "local relay without credentials)",
    );
}

const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * One SMTP session over a socket that may be upgraded to TLS in place.
 * Replies are parsed as complete (possibly multiline) SMTP replies;
 * socket error/timeout/close rejects any pending waiter immediately
 * instead of leaving the caller hanging until a polling deadline.
 */
class SmtpSession {
  private socket: net.Socket;
  private buffer = "";
  private partial: { code: number; lines: string[] } | null = null;
  private readonly replies: SmtpReply[] = [];
  private waiter: {
    resolve: (reply: SmtpReply) => void;
    reject: (error: Error) => void;
  } | null = null;
  private failure: Error | null = null;
  private closedByUs = false;
  encrypted = false;

  constructor(
    socket: net.Socket,
    private readonly timeoutMs: number,
  ) {
    this.socket = socket;
    this.attach(socket);
  }

  private attach(socket: net.Socket) {
    socket.setTimeout(this.timeoutMs);
    socket.on("data", (chunk: Buffer) => this.onData(chunk));
    socket.on("timeout", () => {
      this.fail(new Error("SMTP timeout"));
      socket.destroy();
    });
    socket.on("error", (error: Error) => {
      this.fail(new Error(`SMTP connection error: ${error.message}`));
    });
    socket.on("close", () => {
      if (!this.closedByUs)
        this.fail(new Error("SMTP connection closed unexpectedly"));
    });
  }

  private detach(socket: net.Socket) {
    socket.removeAllListeners("data");
    socket.removeAllListeners("timeout");
    socket.removeAllListeners("error");
    socket.removeAllListeners("close");
    socket.setTimeout(0);
  }

  private fail(error: Error) {
    if (!this.failure) this.failure = error;
    const waiter = this.waiter;
    this.waiter = null;
    waiter?.reject(this.failure);
  }

  private onData(chunk: Buffer) {
    this.buffer += chunk.toString("utf8");
    for (;;) {
      const end = this.buffer.indexOf("\n");
      if (end === -1) return;
      const line = this.buffer.slice(0, end).replace(/\r$/, "");
      this.buffer = this.buffer.slice(end + 1);
      if (line === "") continue;
      const match = /^(\d{3})(?:([ -])(.*))?$/.exec(line);
      if (!match) {
        this.fail(new Error("Malformed SMTP reply"));
        this.socket.destroy();
        return;
      }
      const code = Number(match[1]);
      const separator = match[2];
      const text = match[3] ?? "";
      if (this.partial && this.partial.code !== code) {
        this.fail(new Error("Malformed multiline SMTP reply"));
        this.socket.destroy();
        return;
      }
      this.partial ??= { code, lines: [] };
      this.partial.lines.push(text);
      if (separator === "-") continue;
      const reply: SmtpReply = this.partial;
      this.partial = null;
      const waiter = this.waiter;
      this.waiter = null;
      if (waiter) waiter.resolve(reply);
      else this.replies.push(reply);
    }
  }

  readReply(): Promise<SmtpReply> {
    const queued = this.replies.shift();
    if (queued) return Promise.resolve(queued);
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => {
      this.waiter = { resolve, reject };
    });
  }

  async expect(codes: number[]): Promise<SmtpReply> {
    const reply = await this.readReply();
    if (!codes.includes(reply.code)) {
      // Server text only; never echo anything we sent (credentials,
      // message body) into errors that may be persisted on the job.
      const detail = reply.lines.join(" ").slice(0, 200);
      throw new Error(`SMTP error ${reply.code}: ${detail}`);
    }
    return reply;
  }

  async command(command: string, codes: number[]): Promise<SmtpReply> {
    if (this.failure) throw this.failure;
    this.socket.write(`${command}\r\n`);
    return this.expect(codes);
  }

  /**
   * Upgrades the current plaintext socket to TLS (STARTTLS). Any
   * plaintext bytes still buffered at this point are treated as an
   * injection attempt and abort the send.
   */
  async startTls(hostname: string, ca?: string[]): Promise<void> {
    if (this.buffer !== "" || this.partial !== null || this.replies.length)
      throw new Error(
        "SMTP server sent unexpected plaintext data before STARTTLS; aborting",
      );
    const plain = this.socket;
    this.detach(plain);
    plain.pause();
    const secure = tls.connect({
      socket: plain,
      host: hostname,
      // SNI only for names; IP literals are verified against IP SANs.
      servername: net.isIP(hostname) ? undefined : hostname,
      rejectUnauthorized: true,
      minVersion: "TLSv1.2",
      ca,
    });
    this.socket = secure;
    this.attach(secure);
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) =>
        reject(new Error(`SMTP STARTTLS failed: ${error.message}`));
      secure.once("error", onError);
      secure.once("secureConnect", () => {
        secure.removeListener("error", onError);
        if (!secure.authorized) {
          reject(
            new Error(
              `SMTP STARTTLS certificate not authorized: ${secure.authorizationError?.message ?? "unknown"}`,
            ),
          );
          return;
        }
        resolve();
      });
    }).catch((error: unknown) => {
      secure.destroy();
      throw error;
    });
    this.encrypted = true;
  }

  destroy() {
    this.closedByUs = true;
    this.socket.destroy();
  }
}

function connectImplicitTls(
  hostname: string,
  port: number,
  timeoutMs: number,
  ca?: string[],
): Promise<SmtpSession> {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({
      host: hostname,
      port,
      servername: net.isIP(hostname) ? undefined : hostname,
      rejectUnauthorized: true,
      minVersion: "TLSv1.2",
      ca,
    });
    const session = new SmtpSession(socket, timeoutMs);
    session.encrypted = true;
    const onError = (error: Error) =>
      reject(new Error(`SMTP TLS connection failed: ${error.message}`));
    socket.once("error", onError);
    socket.once("secureConnect", () => {
      socket.removeListener("error", onError);
      if (!socket.authorized) {
        session.destroy();
        reject(
          new Error(
            `SMTP TLS certificate not authorized: ${socket.authorizationError?.message ?? "unknown"}`,
          ),
        );
        return;
      }
      resolve(session);
    });
  });
}

function headerValue(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

export async function sendMail(
  config: ApiConfig,
  input: { to: string; subject: string; text: string },
  options: { timeoutMs?: number } = {},
): Promise<"sent" | "skipped"> {
  if (!config.smtpUrl || config.demoMode) return "skipped";
  const url = new URL(config.smtpUrl);
  // Policy first: plaintext-with-credentials and bad schemes are
  // rejected before any connection (or credential) leaves the process.
  const mode = smtpSecurityMode(url, config.smtpAllowPlaintext);
  const hostname = url.hostname.replace(/^\[(.*)\]$/, "$1");
  const port = Number(url.port || (mode === "implicit-tls" ? 465 : 587));
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (config.smtpCaFile && mode === "plaintext")
    throw new Error(
      "SMTP_CA_FILE cannot be combined with plaintext SMTP; " +
        "a CA only applies to TLS (smtps:// or STARTTLS)",
    );
  // Re-read on every send so CA rotation works without a restart;
  // a bundle that vanished or broke aborts before any connection.
  const ca = config.smtpCaFile
    ? [...tls.rootCertificates, await loadSmtpCa(config.smtpCaFile)]
    : undefined;
  const username = url.username ? decodeURIComponent(url.username) : undefined;
  const password = url.password ? decodeURIComponent(url.password) : "";

  const session =
    mode === "implicit-tls"
      ? await connectImplicitTls(hostname, port, timeoutMs, ca)
      : new SmtpSession(net.connect(port, hostname), timeoutMs);
  try {
    await session.expect([220]);
    let extensions = extensionsFromEhlo(
      await session.command("EHLO flowboard", [250]),
    );
    if (mode === "starttls") {
      assertStartTlsAdvertised(extensions);
      await session.command("STARTTLS", [220]);
      await session.startTls(hostname, ca);
      // Extensions from before the upgrade must not be trusted.
      extensions = extensionsFromEhlo(
        await session.command("EHLO flowboard", [250]),
      );
    }
    if (username !== undefined) {
      if (!session.encrypted)
        throw new Error("Refusing to send SMTP credentials without TLS");
      const authMethods = (extensions.get("AUTH") ?? "")
        .toUpperCase()
        .split(/\s+/)
        .filter(Boolean);
      if (!authMethods.includes("LOGIN"))
        throw new Error(
          "SMTP server does not advertise AUTH LOGIN over TLS; aborting",
        );
      await session.command("AUTH LOGIN", [334]);
      await session.command(Buffer.from(username).toString("base64"), [334]);
      await session.command(Buffer.from(password).toString("base64"), [235]);
    }
    const from = config.mailFrom.match(/<([^>]+)>/)?.[1] ?? config.mailFrom;
    const envelopeFrom = headerValue(from);
    const recipient = headerValue(input.to);
    if (/[<>\s]/.test(envelopeFrom) || /[<>\s]/.test(recipient))
      throw new Error("Invalid mail envelope address");
    await session.command(`MAIL FROM:<${envelopeFrom}>`, [250]);
    await session.command(`RCPT TO:<${recipient}>`, [250, 251]);
    await session.command("DATA", [354]);
    const message = [
      `From: ${headerValue(config.mailFrom)}`,
      `To: ${recipient}`,
      `Subject: ${headerValue(input.subject)}`,
      "Content-Type: text/plain; charset=utf-8",
      "",
      input.text.replace(/^\./gm, ".."),
      ".",
    ].join("\r\n");
    await session.command(message, [250]);
    // QUIT is best-effort: the message was already accepted.
    await session.command("QUIT", [221]).catch(() => undefined);
    return "sent";
  } finally {
    session.destroy();
  }
}
