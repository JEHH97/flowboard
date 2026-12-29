import { and, eq, gt, isNotNull, isNull, sql } from "drizzle-orm";
import type { ApiConfig } from "../../platform/config.js";
import { db } from "../../platform/db/index.js";
import {
  authEmailTokens,
  boardAutomations,
  cards,
  columns,
  invitations,
  memberships,
  notifications,
  users,
} from "../../platform/db/schema.js";
import { enqueueJob, type JobHandlers } from "../../platform/jobs.js";
import { mailTextFromJobPayload } from "../../platform/mail/job-payload.js";
import { sendMail } from "../../platform/mail/mailer.js";
import { cleanupAuthEmailState } from "../../platform/mail/auth-email.js";
import {
  finalizePendingMutations,
  publishFinalizedMutations,
} from "../activity/service.js";
import { runAutomations } from "../automations/service.js";
import { deliverWebhook } from "../webhooks/service.js";
import type { RealtimeHub } from "../../platform/realtime/hub.js";
import { purgeExpiredDemoSandboxes } from "../demo/service.js";
import { isDemoEmail } from "../../platform/demo-account.js";
import { sweepOrphanUploads } from "../../platform/attachments.js";

export function jobHandlers(
  config: ApiConfig,
  realtime?: RealtimeHub,
): JobHandlers {
  return {
    "webhook.deliver": deliverWebhook,
    "mail.send": async (payload) => {
      // Invitation mail carries a live token in its link. Only send
      // while that exact invitation still exists, is unexpired, and
      // still belongs to the recipient; a revoked, replaced (re-invite
      // deletes the old row) or expired invitation is discarded
      // silently. Finishing as `done` also redacts the payload, so
      // the token does not stay at rest in the jobs table.
      if (typeof payload.inviteTokenHash === "string") {
        const [invite] = await db
          .select({ id: invitations.id })
          .from(invitations)
          .where(
            and(
              eq(invitations.tokenHash, payload.inviteTokenHash),
              eq(invitations.email, String(payload.to ?? "").toLowerCase()),
              gt(invitations.expiresAt, new Date()),
            ),
          )
          .limit(1);
        if (!invite) return;
      }
      if (typeof payload.authPurpose === "string") {
        const to = String(payload.to ?? "").toLowerCase();
        if (!to || isDemoEmail(to)) return;
        if (
          payload.authPurpose === "verify_email" ||
          payload.authPurpose === "password_reset"
        ) {
          const [row] = await db
            .select({
              id: authEmailTokens.id,
              email: users.email,
              emailVerifiedAt: users.emailVerifiedAt,
              passwordHash: users.passwordHash,
            })
            .from(authEmailTokens)
            .innerJoin(users, eq(users.id, authEmailTokens.userId))
            .where(
              and(
                eq(
                  authEmailTokens.tokenHash,
                  String(payload.authTokenHash ?? ""),
                ),
                eq(authEmailTokens.purpose, payload.authPurpose),
                eq(authEmailTokens.email, to),
                isNull(authEmailTokens.consumedAt),
                gt(authEmailTokens.expiresAt, new Date()),
              ),
            )
            .limit(1);
          if (!row || row.email.toLowerCase() !== to) return;
          if (payload.authPurpose === "verify_email" && row.emailVerifiedAt)
            return;
          if (payload.authPurpose === "password_reset" && !row.passwordHash)
            return;
        } else {
          const [user] = await db
            .select({ id: users.id })
            .from(users)
            .where(eq(users.email, to))
            .limit(1);
          if (!user) return;
        }
      }
      // Current payloads store the text encrypted (it carries the
      // invite token); legacy clear-text payloads are still honoured.
      // An undecryptable payload (tampered, or the instance secret
      // rotated while pending) is discarded like a dead invitation:
      // finishing as `done` redacts it instead of retrying forever.
      const text = mailTextFromJobPayload(config.refreshTokenSecret, payload);
      if (text === null) return;
      await sendMail(config, {
        to: String(payload.to ?? ""),
        subject: String(payload.subject ?? "Flowboard"),
        text,
      });
    },
    "mail.digest": async () => {
      await cleanupAuthEmailState().catch(() => undefined);
      if (config.smtpUrl && !config.demoMode) {
        const rows = await db
          .select({
            email: users.email,
            displayName: users.displayName,
            count: sql<number>`count(*)::int`,
          })
          .from(notifications)
          .innerJoin(users, eq(users.id, notifications.userId))
          .where(
            and(isNull(notifications.readAt), isNotNull(users.emailVerifiedAt)),
          )
          .groupBy(users.email, users.displayName)
          .limit(500);
        for (const row of rows) {
          // Never mail a sandbox/showcase identity, even on an
          // instance where demo mode was later switched off.
          if (isDemoEmail(row.email)) continue;
          await sendMail(config, {
            to: row.email,
            subject: `Flowboard: ${row.count} unread notification${row.count === 1 ? "" : "s"}`,
            text: `Hi ${row.displayName},\n\nYou have ${row.count} unread Flowboard notification(s). Open Flowboard to review them.\n`,
          }).catch(() => undefined);
        }
      }
      await enqueueJob(
        db,
        "mail.digest",
        {},
        {
          runAt: new Date(Date.now() + 24 * 3600_000),
          dedupeKey: "mail.digest",
        },
      );
    },
    "automations.due-scan": async () => {
      const rules = await db
        .select()
        .from(boardAutomations)
        .where(eq(boardAutomations.enabled, true));
      const dueRules = rules.filter(
        (rule) =>
          rule.trigger.type === "card.due_soon" ||
          rule.trigger.type === "card.due_overdue",
      );
      for (const rule of dueRules) {
        const dueCards = await db
          .select({ card: cards })
          .from(cards)
          .innerJoin(columns, eq(cards.columnId, columns.id))
          .where(
            and(
              eq(columns.boardId, rule.boardId),
              isNull(cards.archivedAt),
              rule.trigger.type === "card.due_soon"
                ? sql`${cards.dueDate} between now() and now() + interval '24 hours'`
                : sql`${cards.dueDate} < now() and ${cards.dueDate} > now() - interval '7 days'`,
            ),
          )
          .limit(200);
        const [owner] = await db
          .select({ userId: memberships.userId })
          .from(memberships)
          .where(
            and(
              eq(memberships.boardId, rule.boardId),
              eq(memberships.role, "owner"),
            ),
          )
          .limit(1);
        if (!owner) continue;
        for (const { card } of dueCards) {
          // Dedupe per rule/card/day through a marker job row.
          const marker = await enqueueJob(
            db,
            "automations.due-fired",
            { ruleId: rule.id, cardId: card.id },
            {
              dedupeKey: `due:${rule.id}:${card.id}:${new Date().toISOString().slice(0, 10)}`,
            },
          );
          if (!marker) continue;
          const finalized = await db.transaction(async (tx) => {
            const result = await runAutomations(tx, {
              boardId: rule.boardId,
              actorId: owner.userId,
              cardId: card.id,
              event: { type: rule.trigger.type as "card.due_soon" },
            });
            return finalizePendingMutations(tx, rule.boardId, result.pending);
          });
          if (realtime && finalized.length)
            await publishFinalizedMutations(
              realtime,
              rule.boardId,
              owner.userId,
              finalized,
            );
        }
      }
      await enqueueJob(
        db,
        "automations.due-scan",
        {},
        {
          runAt: new Date(Date.now() + 3600_000),
          dedupeKey: "automations.due-scan",
        },
      );
    },
    "automations.due-fired": async () => undefined,
    "retention.cleanup": async () => {
      // Abandoned demo sandboxes (tab closed without logout) are
      // reaped here; logout deletes immediately.
      await purgeExpiredDemoSandboxes(config.uploadDir).catch(() => undefined);
      if (config.activityRetentionDays)
        await db.execute(sql`
          delete from board_activity
          where created_at < now() - (${config.activityRetentionDays} * interval '1 day')
        `);
      await db.execute(sql`
        delete from board_event_log
        where created_at < now() - (${config.eventLogRetentionHours} * interval '1 hour')
      `);
      await db.execute(sql`
        delete from notifications where read_at is not null and read_at < now() - interval '90 days'
      `);
      // Terminal job rows (webhook deliveries with board payloads,
      // due-fired markers, recurring scans) do not accumulate
      // forever: payloads are redacted at terminal state and the
      // rows themselves are purged once old.
      await db.execute(sql`
        delete from jobs
        where status in ('done','failed')
          and updated_at < now() - interval '30 days'
      `);
      await db.execute(sql`
        delete from jobs
        where type = 'automations.due-fired'
          and status in ('done','failed')
          and updated_at < now() - interval '7 days'
      `);
      // Attachment files no row references (failed cleanups,
      // crashed uploads), only once safely old.
      await sweepOrphanUploads(config.uploadDir).catch(() => undefined);
      await enqueueJob(
        db,
        "retention.cleanup",
        {},
        {
          runAt: new Date(Date.now() + 3600_000),
          dedupeKey: "retention.cleanup",
        },
      );
    },
  };
}

export async function scheduleRecurringJobs() {
  await enqueueJob(
    db,
    "retention.cleanup",
    {},
    {
      dedupeKey: "retention.cleanup",
    },
  );
  await enqueueJob(
    db,
    "automations.due-scan",
    {},
    {
      dedupeKey: "automations.due-scan",
    },
  );
  await enqueueJob(db, "mail.digest", {}, { dedupeKey: "mail.digest" });
}
