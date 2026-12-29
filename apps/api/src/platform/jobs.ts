import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { db, type Executor } from "./db/index.js";
import { jobs } from "./db/schema.js";

export type JobHandler = (payload: Record<string, unknown>) => Promise<void>;
export type JobHandlers = Record<string, JobHandler>;

/**
 * Payload persisted once a job reaches a terminal state (done or
 * failed). `mail.send` and `webhook.deliver` payloads can carry
 * secrets and board content; `mail.send` payloads can carry secrets — an invitation
 * email contains the invite token in its link — so they are redacted
 * instead of being kept at rest in the jobs table forever. This also
 * covers sends the handler skipped/discarded (no SMTP configured, or
 * the invitation was no longer live), which finish as `done`.
 * Payloads of jobs still pending retry are kept intact, since the
 * handler needs them to deliver the mail; the sensitive text inside
 * them is stored encrypted (see platform/mail/job-payload.ts), so a
 * pending row never holds a live invite token in clear.
 */
export function terminalJobPayload(
  type: string,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  return type === "mail.send" || type === "webhook.deliver"
    ? { redacted: true }
    : payload;
}

/** Outbox enqueue: call with the mutation transaction executor. */
export async function enqueueJob(
  executor: Executor,
  type: string,
  payload: Record<string, unknown> = {},
  options: { runAt?: Date; dedupeKey?: string; maxAttempts?: number } = {},
) {
  const [row] = await executor
    .insert(jobs)
    .values({
      type,
      payload,
      runAt: options.runAt ?? new Date(),
      dedupeKey: options.dedupeKey ?? null,
      maxAttempts: options.maxAttempts ?? 5,
    })
    .onConflictDoNothing()
    .returning();
  return row ?? null;
}

export async function runDueJobs(
  handlers: JobHandlers,
  workerId = randomUUID(),
  limit = 20,
): Promise<number> {
  // Only claim job types this worker can actually handle: claiming
  // an unknown type would burn its attempts on "No handler" retries
  // (and, in a backlog, starve the jobs this worker could run).
  // Unknown types stay pending for a worker that knows them.
  const types = Object.keys(handlers);
  if (!types.length) return 0;
  let processed = 0;
  for (let i = 0; i < limit; i += 1) {
    const claimed = await db.execute(sql`
      update jobs set status='running', locked_at=now(), locked_by=${workerId},
        attempts=attempts+1, updated_at=now()
      where id = (
        select id from jobs
        where status='pending' and run_at <= now()
          and type in (${sql.join(
            types.map((type) => sql`${type}`),
            sql`, `,
          )})
        order by run_at, created_at
        for update skip locked
        limit 1
      )
      returning id, type, payload, attempts, max_attempts as "maxAttempts"
    `);
    const row = (claimed as unknown as { rows: Array<Record<string, unknown>> })
      .rows[0];
    if (!row) break;
    processed += 1;
    try {
      const handler = handlers[String(row.type)];
      if (!handler) throw new Error(`No handler for job ${String(row.type)}`);
      await handler(row.payload as Record<string, unknown>);
      const terminalPayload = JSON.stringify(
        terminalJobPayload(
          String(row.type),
          row.payload as Record<string, unknown>,
        ),
      );
      await db.execute(
        sql`update jobs set status='done', payload=${terminalPayload}::jsonb, locked_at=null, locked_by=null, updated_at=now() where id=${row.id}::uuid`,
      );
    } catch (error) {
      const attempts = Number(row.attempts);
      const max = Number(row.maxAttempts);
      const message = error instanceof Error ? error.message : String(error);
      if (attempts >= max) {
        const terminalPayload = JSON.stringify(
          terminalJobPayload(
            String(row.type),
            row.payload as Record<string, unknown>,
          ),
        );
        await db.execute(
          sql`update jobs set status='failed', payload=${terminalPayload}::jsonb, last_error=${message}, locked_at=null, locked_by=null, updated_at=now() where id=${row.id}::uuid`,
        );
      } else {
        const delaySeconds = Math.min(3600, 30 * 2 ** attempts);
        await db.execute(
          sql`update jobs set status='pending', last_error=${message}, locked_at=null, locked_by=null, run_at=now() + (${delaySeconds} * interval '1 second'), updated_at=now() where id=${row.id}::uuid`,
        );
      }
    }
  }
  return processed;
}

export function startJobWorker(
  handlers: JobHandlers,
  logger: { error: (obj: object, msg: string) => void },
  intervalMs = 5_000,
) {
  const workerId = randomUUID();
  let running = false;
  const timer = setInterval(() => {
    // Anti-overlap: a slow batch (webhook retries, digest mail)
    // must not stack concurrent runs of this worker on itself.
    if (running) return;
    running = true;
    void runDueJobs(handlers, workerId)
      .catch((error: unknown) =>
        logger.error({ err: error }, "job worker failed"),
      )
      .finally(() => {
        running = false;
      });
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
