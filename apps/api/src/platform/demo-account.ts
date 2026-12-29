/**
 * The public demo identity. `demo@flowboard.dev` owns the canonical
 * Sprint board that every sandbox is cloned from; nobody signs in as
 * that account any more. Each demo session is an ephemeral user
 * (`demo+<uuid>@flowboard.dev`, `users.demo_expires_at` set) with its
 * own clone, discarded on logout or when it expires: 2 hours
 * without authenticated activity, 8 hours at most from creation.
 */
export const DEMO_EMAIL = "demo@flowboard.dev";

const EPHEMERAL_DEMO_EMAIL =
  /^demo\+[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}@flowboard\.dev$/;

/** Canonical account or any ephemeral sandbox session. */
export function isDemoEmail(email: string | null | undefined): boolean {
  return email === DEMO_EMAIL || EPHEMERAL_DEMO_EMAIL.test(email ?? "");
}

/** Idle window: authenticated activity renews the sandbox. */
export const DEMO_SANDBOX_IDLE_HOURS = 2;
/** Absolute cap from creation, however active the visitor is. */
export const DEMO_SANDBOX_MAX_HOURS = 8;
/**
 * Activity writes are throttled: at most one renewal write per
 * sandbox per this many minutes, however many requests arrive.
 */
export const DEMO_SANDBOX_ACTIVITY_THROTTLE_MINUTES = 5;

/** Effective expiry: idle deadline, never past the absolute cap. */
export function demoSandboxEffectiveExpiry(
  now: Date,
  absoluteExpiresAt: Date,
): Date {
  return new Date(
    Math.min(
      now.getTime() + DEMO_SANDBOX_IDLE_HOURS * 3600_000,
      absoluteExpiresAt.getTime(),
    ),
  );
}
/** Anti-abuse caps inside one sandbox (canonical clone included). */
export const DEMO_SANDBOX_MAX_BOARDS = 10;
export const DEMO_SANDBOX_MAX_CARDS = 500;

/** Stable seed ids: canonical rows are recognised by this prefix. */
export const DEMO_STABLE_ID_PREFIX = "f10b0a00-0b00-4000-a000-";
export const isCanonicalDemoId = (id: string) =>
  id.startsWith(DEMO_STABLE_ID_PREFIX);
