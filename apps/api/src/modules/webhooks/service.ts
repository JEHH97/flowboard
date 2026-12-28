import { createHmac } from "node:crypto";
import dns from "node:dns/promises";
import net from "node:net";
import { eq } from "drizzle-orm";
import { db, type Executor } from "../../platform/db/index.js";
import { webhooks } from "../../platform/db/schema.js";
import { enqueueJob } from "../../platform/jobs.js";

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number) as [number, number];
    return (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  const lower = ip.toLowerCase();
  return (
    lower === "::1" ||
    lower.startsWith("fe80:") ||
    lower.startsWith("fc") ||
    lower.startsWith("fd") ||
    lower === "::"
  );
}

export async function assertPublicWebhookUrl(raw: string): Promise<URL> {
  const url = new URL(raw);
  if (url.protocol !== "https:") throw new Error("Webhook URL must use https");
  if (url.username || url.password)
    throw new Error("Webhook URL must not contain credentials");
  const host = url.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  )
    throw new Error("Webhook URL must be public");
  const addresses = net.isIP(host)
    ? [{ address: host }]
    : await dns.lookup(host, { all: true });
  if (
    !addresses.length ||
    addresses.some((entry) => isPrivateIp(entry.address))
  )
    throw new Error("Webhook URL resolves to a private address");
  return url;
}

/** Enqueue deliveries in the caller's transaction (outbox). */
export async function enqueueWebhookDeliveries(
  executor: Executor,
  boardId: string,
  eventType: string,
  payload: Record<string, unknown>,
) {
  if (process.env.WEBHOOKS_ENABLED === "false") return;
  const hooks = await executor
    .select()
    .from(webhooks)
    .where(eq(webhooks.boardId, boardId));
  for (const hook of hooks) {
    if (!hook.enabled) continue;
    if (!hook.events.includes("*") && !hook.events.includes(eventType))
      continue;
    await enqueueJob(executor, "webhook.deliver", {
      webhookId: hook.id,
      eventType,
      payload,
    });
  }
}

export async function deliverWebhook(payload: Record<string, unknown>) {
  const webhookId = String(payload.webhookId ?? "");
  const [hook] = await db
    .select()
    .from(webhooks)
    .where(eq(webhooks.id, webhookId))
    .limit(1);
  if (!hook || !hook.enabled) return;
  const url = await assertPublicWebhookUrl(hook.url);
  const body = JSON.stringify({
    event: payload.eventType,
    boardId: hook.boardId,
    data: payload.payload,
    sentAt: new Date().toISOString(),
  });
  const signature = createHmac("sha256", hook.secret)
    .update(body)
    .digest("hex");
  try {
    const response = await fetch(url, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(5_000),
      headers: {
        "content-type": "application/json",
        "x-flowboard-event": String(payload.eventType ?? ""),
        "x-flowboard-signature": `sha256=${signature}`,
      },
      body,
    });
    await db
      .update(webhooks)
      .set({
        lastStatus: response.status,
        lastError: response.ok ? null : `HTTP ${response.status}`,
        updatedAt: new Date(),
      })
      .where(eq(webhooks.id, hook.id));
    if (!response.ok)
      throw new Error(`Webhook returned HTTP ${response.status}`);
  } catch (error) {
    await db
      .update(webhooks)
      .set({
        lastError: error instanceof Error ? error.message : String(error),
        updatedAt: new Date(),
      })
      .where(eq(webhooks.id, hook.id))
      .catch(() => undefined);
    throw error;
  }
}
