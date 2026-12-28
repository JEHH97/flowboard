import net from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "@api/platform/config";
import { terminalJobPayload } from "@api/platform/jobs";
import {
  assertStartTlsAdvertised,
  extensionsFromEhlo,
  sendMail,
  smtpSecurityMode,
} from "@api/platform/mail/mailer";

/**
 * Fake plaintext SMTP server. It records every byte received so tests
 * can prove credentials/AUTH never appear on an unencrypted wire.
 * Real TLS handshakes are intentionally not faked here: fail-closed
 * behaviour is proven by the abort happening before AUTH, and the
 * STARTTLS upgrade path by the client starting a TLS handshake
 * (ClientHello) instead of continuing in plaintext.
 */
interface FakeSmtp {
  port: number;
  received: () => string;
  connections: () => number;
  close: () => Promise<void>;
}

const servers: FakeSmtp[] = [];

async function startFakeSmtp(
  onLine: (line: string, socket: net.Socket) => void,
  greeting: string | null = "220 fake.example ESMTP\r\n",
): Promise<FakeSmtp> {
  const chunks: Buffer[] = [];
  const sockets = new Set<net.Socket>();
  let connectionCount = 0;
  const server = net.createServer((socket) => {
    connectionCount += 1;
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => undefined);
    if (greeting) socket.write(greeting);
    let buffer = "";
    socket.on("data", (chunk) => {
      chunks.push(chunk);
      buffer += chunk.toString("latin1");
      for (;;) {
        const end = buffer.indexOf("\n");
        if (end === -1) break;
        const line = buffer.slice(0, end).replace(/\r$/, "");
        buffer = buffer.slice(end + 1);
        if (line) onLine(line, socket);
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const fake: FakeSmtp = {
    port: (server.address() as net.AddressInfo).port,
    received: () => Buffer.concat(chunks).toString("latin1"),
    connections: () => connectionCount,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
  servers.push(fake);
  return fake;
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

const mail = {
  to: "invitee@example.com",
  subject: "You were invited to a Flowboard board",
  text: "Open https://flowboard.example.com/invite/secret-token",
};

function configFor(smtpUrl: string, extra: Record<string, string> = {}) {
  return loadConfig({ SMTP_URL: smtpUrl, ...extra });
}

describe("SMTP transport policy", () => {
  it("selects implicit TLS for smtps and STARTTLS for smtp", () => {
    expect(
      smtpSecurityMode(new URL("smtps://u:p@smtp.example.com"), false),
    ).toBe("implicit-tls");
    expect(
      smtpSecurityMode(new URL("smtp://u:p@smtp.example.com"), false),
    ).toBe("starttls");
    expect(smtpSecurityMode(new URL("smtp://relay.local"), true)).toBe(
      "plaintext",
    );
  });

  it("refuses plaintext with credentials and unknown schemes", () => {
    expect(() =>
      smtpSecurityMode(new URL("smtp://u:p@relay.local"), true),
    ).toThrow(/plaintext SMTP with credentials/);
    expect(() =>
      smtpSecurityMode(new URL("http://smtp.example.com"), false),
    ).toThrow(/smtp:\/\//);
  });

  it("parses multiline EHLO extensions", () => {
    const extensions = extensionsFromEhlo({
      code: 250,
      lines: [
        "smtp.example.com greets flowboard",
        "STARTTLS",
        "AUTH LOGIN PLAIN",
        "SIZE 10485760",
      ],
    });
    expect(extensions.has("STARTTLS")).toBe(true);
    expect(extensions.get("AUTH")).toBe("LOGIN PLAIN");
    expect(() => assertStartTlsAdvertised(extensions)).not.toThrow();

    const legacy = extensionsFromEhlo({
      code: 250,
      lines: ["smtp.example.com", "AUTH=LOGIN"],
    });
    expect(legacy.get("AUTH")).toBe("LOGIN");
    expect(() => assertStartTlsAdvertised(legacy)).toThrow(/STARTTLS/);
  });
});

describe("sendMail fail-closed behaviour", () => {
  it("aborts before AUTH when STARTTLS is not advertised", async () => {
    const fake = await startFakeSmtp((line, socket) => {
      if (line.startsWith("EHLO"))
        socket.write("250-fake.example greets flowboard\r\n250 AUTH LOGIN\r\n");
    });
    const config = configFor(
      `smtp://alice:s3cret-password@127.0.0.1:${fake.port}`,
    );
    await expect(sendMail(config, mail)).rejects.toThrow(/STARTTLS/);
    const received = fake.received();
    expect(received).toContain("EHLO");
    expect(received).not.toContain("AUTH");
    expect(received).not.toContain("MAIL FROM");
    expect(received).not.toContain(Buffer.from("alice").toString("base64"));
    expect(received).not.toContain(
      Buffer.from("s3cret-password").toString("base64"),
    );
    expect(received).not.toContain("secret-token");
  });

  it("aborts before AUTH when STARTTLS is refused", async () => {
    const fake = await startFakeSmtp((line, socket) => {
      if (line.startsWith("EHLO"))
        socket.write("250-fake.example\r\n250 STARTTLS\r\n");
      else if (line === "STARTTLS") socket.write("454 TLS not available\r\n");
    });
    const config = configFor(
      `smtp://alice:s3cret-password@127.0.0.1:${fake.port}`,
    );
    await expect(sendMail(config, mail)).rejects.toThrow(/454/);
    expect(fake.received()).not.toContain("AUTH");
    expect(fake.received()).not.toContain("MAIL FROM");
  });

  it("starts a TLS handshake after STARTTLS instead of sending AUTH in plaintext", async () => {
    const fake = await startFakeSmtp((line, socket) => {
      if (line.startsWith("EHLO"))
        socket.write("250-fake.example\r\n250 STARTTLS\r\n");
      else if (line === "STARTTLS") {
        socket.write("220 Ready to start TLS\r\n");
        // Then speak plaintext garbage: the TLS handshake must fail
        // and the client must not fall back to plaintext AUTH.
        socket.write("250 this is not TLS\r\n");
      }
    });
    const config = configFor(
      `smtp://alice:s3cret-password@127.0.0.1:${fake.port}`,
    );
    await expect(sendMail(config, mail)).rejects.toThrow(/STARTTLS|TLS/);
    const received = fake.received();
    expect(received).toContain("STARTTLS");
    expect(received).not.toContain("AUTH");
    expect(received).not.toContain(
      Buffer.from("s3cret-password").toString("base64"),
    );
  });

  it("never sends AUTH or MAIL in plaintext to an smtps endpoint", async () => {
    const fake = await startFakeSmtp(() => undefined);
    const config = configFor(
      `smtps://alice:s3cret-password@127.0.0.1:${fake.port}`,
    );
    await expect(sendMail(config, mail)).rejects.toThrow(/TLS/);
    const received = fake.received();
    expect(received).not.toContain("AUTH");
    expect(received).not.toContain("MAIL FROM");
    expect(received).not.toContain("EHLO");
  });

  it("refuses plaintext-with-credentials before connecting", async () => {
    const fake = await startFakeSmtp(() => undefined);
    // Bypass loadConfig validation to prove the mailer itself refuses.
    const config = {
      ...loadConfig({}),
      smtpUrl: `smtp://alice:s3cret-password@127.0.0.1:${fake.port}`,
      smtpAllowPlaintext: true,
    };
    await expect(sendMail(config, mail)).rejects.toThrow(/plaintext/);
    expect(fake.connections()).toBe(0);
  });

  it("rejects promptly when the server closes the connection", async () => {
    const fake = await startFakeSmtp((_line, socket) => socket.destroy());
    const config = configFor(`smtp://127.0.0.1:${fake.port}`, {
      SMTP_ALLOW_PLAINTEXT: "true",
    });
    await expect(sendMail(config, mail)).rejects.toThrow(/closed/);
  });

  it("rejects on timeout instead of hanging", async () => {
    const fake = await startFakeSmtp(() => undefined, null);
    const config = configFor(`smtp://127.0.0.1:${fake.port}`, {
      SMTP_ALLOW_PLAINTEXT: "true",
    });
    await expect(sendMail(config, mail, { timeoutMs: 200 })).rejects.toThrow(
      /timeout/i,
    );
  });

  it("sends over plaintext only with the explicit opt-in and no credentials", async () => {
    let inData = false;
    const fake = await startFakeSmtp((line, socket) => {
      if (inData) {
        if (line === ".") {
          inData = false;
          socket.write("250 queued\r\n");
        }
        return;
      }
      if (line.startsWith("EHLO"))
        socket.write(
          "250-fake.example greets flowboard\r\n250 SIZE 10485760\r\n",
        );
      else if (line.startsWith("MAIL FROM")) socket.write("250 ok\r\n");
      else if (line.startsWith("RCPT TO")) socket.write("250 ok\r\n");
      else if (line === "DATA") {
        inData = true;
        socket.write("354 end with .\r\n");
      } else if (line === "QUIT") socket.write("221 bye\r\n");
    });
    const config = configFor(`smtp://127.0.0.1:${fake.port}`, {
      SMTP_ALLOW_PLAINTEXT: "true",
    });
    await expect(sendMail(config, mail)).resolves.toBe("sent");
    const received = fake.received();
    expect(received).toContain("MAIL FROM:<no-reply@localhost>");
    expect(received).toContain("RCPT TO:<invitee@example.com>");
    expect(received).toContain("secret-token");
    expect(received).not.toContain("AUTH");
  });

  it("is a no-op without SMTP configured", async () => {
    await expect(sendMail(loadConfig({}), mail)).resolves.toBe("skipped");
  });
});

describe("mail-related configuration", () => {
  it("resolves APP_PUBLIC_URL and falls back to the first WEB_ORIGIN", () => {
    expect(loadConfig({}).appPublicUrl).toBe("http://localhost:3000");
    expect(
      loadConfig({ WEB_ORIGIN: "https://a.example.com,https://b.example.com" })
        .appPublicUrl,
    ).toBe("https://a.example.com");
    expect(
      loadConfig({
        WEB_ORIGIN: "https://a.example.com",
        APP_PUBLIC_URL: "https://app.example.com/",
      }).appPublicUrl,
    ).toBe("https://app.example.com");
  });

  it("rejects non-origin APP_PUBLIC_URL values", () => {
    expect(() =>
      loadConfig({
        APP_PUBLIC_URL: "https://a.example.com,https://b.example.com",
      }),
    ).toThrow(/single origin/);
    expect(() =>
      loadConfig({ APP_PUBLIC_URL: "https://a.example.com/invite" }),
    ).toThrow(/bare origin/);
    expect(() =>
      loadConfig({ APP_PUBLIC_URL: "https://user:pass@a.example.com" }),
    ).toThrow(/bare origin/);
  });

  it("requires https APP_PUBLIC_URL in production", () => {
    const production = {
      NODE_ENV: "production",
      DATABASE_URL: "postgres://x",
      JWT_SECRET: "a".repeat(48),
      REFRESH_TOKEN_SECRET: "b".repeat(48),
      WEB_ORIGIN: "https://flowboard.example.com",
    };
    expect(() =>
      loadConfig({ ...production, APP_PUBLIC_URL: "http://app.example.com" }),
    ).toThrow(/https:\/\/ in production/);
    expect(
      loadConfig({ ...production, APP_PUBLIC_URL: "https://app.example.com" })
        .appPublicUrl,
    ).toBe("https://app.example.com");
  });

  it("validates SMTP_URL and the plaintext opt-in at startup", () => {
    expect(loadConfig({}).smtpAllowPlaintext).toBe(false);
    expect(() => loadConfig({ SMTP_URL: "http://smtp.example.com" })).toThrow(
      /smtp:\/\//,
    );
    expect(() =>
      loadConfig({
        SMTP_URL: "smtp://alice:secret@relay.local:25",
        SMTP_ALLOW_PLAINTEXT: "true",
      }),
    ).toThrow(/SMTP_ALLOW_PLAINTEXT/);
    expect(
      loadConfig({
        SMTP_URL: "smtp://relay.local:25",
        SMTP_ALLOW_PLAINTEXT: "true",
      }).smtpAllowPlaintext,
    ).toBe(true);
  });
});

describe("job payload redaction", () => {
  it("redacts mail.send payloads at terminal state only", () => {
    const payload = {
      to: "invitee@example.com",
      text: "https://flowboard.example.com/invite/secret-token",
      inviteTokenHash: "abc123",
    };
    expect(terminalJobPayload("mail.send", payload)).toEqual({
      redacted: true,
    });
    expect(terminalJobPayload("webhook.deliver", payload)).toBe(payload);
  });
});
