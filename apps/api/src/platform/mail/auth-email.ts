import { randomBytes } from "node:crypto";
import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import type { ApiConfig } from "../config.js";
import { isDemoEmail } from "../demo-account.js";
import { db, type Executor } from "../db/index.js";
import { authEmailTokens, users } from "../db/schema.js";
import { sha256 } from "../hash.js";
import { enqueueJob } from "../jobs.js";
import { authMailJobPayload } from "./job-payload.js";

export type AuthEmailPurpose = "verify_email" | "password_reset";
export type AuthEmailLocale = "en" | "es";
export type AuthEmailKind =
  | "activation"
  | "verification"
  | "reset"
  | "account_exists"
  | "password_changed";

export const authEmailTokenHash = (purpose: AuthEmailPurpose, token: string) =>
  sha256(`flowboard:auth-email:v1:${purpose}:${token}`);

export function authEmailTemplate(
  kind: AuthEmailKind,
  locale: AuthEmailLocale,
  url?: string,
): { subject: string; text: string } {
  const es = locale === "es";
  const link = url ? `\n\n${url}\n` : "\n";
  switch (kind) {
    case "activation":
      return es
        ? {
            subject: "Activa tu cuenta de Flowboard",
            text: `Crea tu contraseña y activa tu cuenta de Flowboard desde este enlace. Caduca en 24 horas y solo puede usarse una vez.${link}\nSi no creaste esta cuenta, ignora este correo.`,
          }
        : {
            subject: "Activate your Flowboard account",
            text: `Create your password and activate your Flowboard account from this link. It expires in 24 hours and can be used only once.${link}\nIf you did not create this account, ignore this email.`,
          };
    case "verification":
      return es
        ? {
            subject: "Verifica tu email de Flowboard",
            text: `Verifica que este email es tuyo desde este enlace. Caduca en 24 horas y solo puede usarse una vez.${link}\nSi no pediste esta verificación, ignora este correo.`,
          }
        : {
            subject: "Verify your Flowboard email",
            text: `Verify that this email address is yours from this link. It expires in 24 hours and can be used only once.${link}\nIf you did not request this verification, ignore this email.`,
          };
    case "reset":
      return es
        ? {
            subject: "Restablece tu contraseña de Flowboard",
            text: `Elige una contraseña nueva desde este enlace. Caduca en 60 minutos y solo puede usarse una vez.${link}\nSi no pediste este cambio, ignora este correo; tu contraseña actual seguirá funcionando.`,
          }
        : {
            subject: "Reset your Flowboard password",
            text: `Choose a new password from this link. It expires in 60 minutes and can be used only once.${link}\nIf you did not request this change, ignore this email; your current password will keep working.`,
          };
    case "account_exists":
      return es
        ? {
            subject: "Ya tienes una cuenta de Flowboard",
            text: `Alguien intentó registrar este email, pero ya existe una cuenta de Flowboard con él. Entra con tu contraseña o usa la opción de contraseña olvidada:${link}\nSi no fuiste tú, ignora este correo.`,
          }
        : {
            subject: "You already have a Flowboard account",
            text: `Someone tried to register this email address, but a Flowboard account already exists for it. Sign in with your password or use the forgotten-password option:${link}\nIf this was not you, ignore this email.`,
          };
    case "password_changed":
      return es
        ? {
            subject: "Tu contraseña de Flowboard cambió",
            text: "La contraseña de tu cuenta de Flowboard se cambió y las demás sesiones se cerraron.\n\nSi no hiciste este cambio, restablece tu contraseña de inmediato desde Flowboard.",
          }
        : {
            subject: "Your Flowboard password was changed",
            text: "Your Flowboard account password was changed and other sessions were signed out.\n\nIf you did not make this change, reset your password immediately from Flowboard.",
          };
  }
}

interface AuthEmailUser {
  id: string;
  email: string;
  displayName: string;
}

/**
 * Issues the single live token for a purpose and queues its encrypted
 * email in the caller's transaction. Cooldown and the daily cap are
 * counted from token rows, so they hold across API instances.
 */
export async function issueAuthEmail(
  tx: Executor,
  config: ApiConfig,
  user: AuthEmailUser,
  purpose: AuthEmailPurpose,
  locale: AuthEmailLocale,
  kind: "activation" | "verification" | "reset",
): Promise<boolean> {
  if (!config.authEmailEnabled || isDemoEmail(user.email)) return false;
  await tx
    .select({ id: users.id })
    .from(users)
    .where(eq(users.id, user.id))
    .limit(1)
    .for("update");
  const now = new Date();
  const recent = await tx
    .select({ createdAt: authEmailTokens.createdAt })
    .from(authEmailTokens)
    .where(
      and(
        eq(authEmailTokens.userId, user.id),
        eq(authEmailTokens.purpose, purpose),
        gt(authEmailTokens.createdAt, new Date(now.getTime() - 86_400_000)),
      ),
    )
    .orderBy(desc(authEmailTokens.createdAt));
  if (recent.length >= 5) return false;
  if (recent[0] && now.getTime() - recent[0].createdAt.getTime() < 60_000)
    return false;
  await tx
    .update(authEmailTokens)
    .set({ consumedAt: now })
    .where(
      and(
        eq(authEmailTokens.userId, user.id),
        eq(authEmailTokens.purpose, purpose),
        isNull(authEmailTokens.consumedAt),
      ),
    );
  const token = randomBytes(32).toString("base64url");
  const tokenHash = authEmailTokenHash(purpose, token);
  await tx.insert(authEmailTokens).values({
    userId: user.id,
    purpose,
    email: user.email.toLowerCase(),
    tokenHash,
    expiresAt: new Date(
      now.getTime() + (purpose === "verify_email" ? 86_400_000 : 3_600_000),
    ),
  });
  const path =
    purpose === "verify_email" ? "/auth/verify-email" : "/auth/reset-password";
  const message = authEmailTemplate(
    kind,
    locale,
    `${config.appPublicUrl}${path}#token=${token}`,
  );
  await enqueueJob(
    tx,
    "mail.send",
    authMailJobPayload(config.refreshTokenSecret, {
      to: user.email.toLowerCase(),
      subject: message.subject,
      text: message.text,
      authPurpose: purpose,
      authTokenHash: tokenHash,
    }),
  );
  return true;
}

export async function queueAuthNotice(
  tx: Executor,
  config: ApiConfig,
  user: AuthEmailUser,
  kind: "account_exists" | "password_changed",
  locale: AuthEmailLocale,
): Promise<void> {
  if (!config.authEmailEnabled || isDemoEmail(user.email)) return;
  const message = authEmailTemplate(
    kind,
    locale,
    kind === "account_exists" ? `${config.appPublicUrl}/` : undefined,
  );
  await enqueueJob(
    tx,
    "mail.send",
    authMailJobPayload(config.refreshTokenSecret, {
      to: user.email.toLowerCase(),
      subject: message.subject,
      text: message.text,
      authPurpose: kind,
      authTokenHash: sha256(`flowboard:auth-notice:v1:${kind}:${user.id}`),
    }),
  );
}

/** Deletes stale token rows and abandoned pending accounts. */
export async function cleanupAuthEmailState(
  executor: Executor = db,
  now = new Date(),
): Promise<void> {
  const cutoff = new Date(now.getTime() - 7 * 86_400_000);
  await executor.execute(sql`
    delete from auth_email_tokens
    where coalesce(consumed_at, expires_at) < ${cutoff}
  `);
  await executor.execute(sql`
    delete from users u
    where u.password_hash is null
      and u.email_verified_at is null
      and u.created_at < ${cutoff}
      and not exists (select 1 from workspaces w where w.owner_id = u.id)
      and not exists (select 1 from memberships m where m.user_id = u.id)
  `);
}
