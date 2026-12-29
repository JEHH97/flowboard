/**
 * The public demo identity. `demo@flowboard.dev` owns the canonical
 * Sprint board that every sandbox is cloned from; nobody signs in as
 * that account any more. Each demo session is an ephemeral user
 * (`demo+<uuid>@flowboard.dev`, `users.demo_expires_at` set) with its
 * own clone, discarded on logout or when the TTL lapses.
 */
export const DEMO_EMAIL = "demo@flowboard.dev";

const EPHEMERAL_DEMO_EMAIL =
  /^demo\+[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}@flowboard\.dev$/;

/** Canonical account or any ephemeral sandbox session. */
export function isDemoEmail(email: string | null | undefined): boolean {
  return email === DEMO_EMAIL || EPHEMERAL_DEMO_EMAIL.test(email ?? "");
}

/** How long an abandoned demo sandbox may live before cleanup. */
export const DEMO_SANDBOX_TTL_HOURS = 24;
/** Anti-abuse caps inside one sandbox (canonical clone included). */
export const DEMO_SANDBOX_MAX_BOARDS = 10;
export const DEMO_SANDBOX_MAX_CARDS = 500;

/** Stable seed ids: canonical rows are recognised by this prefix. */
export const DEMO_STABLE_ID_PREFIX = "f10b0a00-0b00-4000-a000-";
export const isCanonicalDemoId = (id: string) =>
  id.startsWith(DEMO_STABLE_ID_PREFIX);
