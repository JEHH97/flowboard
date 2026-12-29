import { db, type Transaction } from "./index.js";

/**
 * Bounded retry for transactions Postgres aborts to break a
 * deadlock (40P01) or a serialization failure (40001). Both are
 * transient by definition: the whole transaction rolled back, so
 * re-running it from scratch is safe and turns a spurious 500
 * (e.g. a visitor restoring a card while the demo seed refresh
 * rewrites canonical rows) into a short wait. Any other error —
 * including domain conflicts thrown inside the transaction —
 * propagates immediately.
 */
const RETRYABLE_CODES = new Set(["40P01", "40001"]);

function errorCode(error: unknown): string | null {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current; depth += 1) {
    if (typeof current === "object" && "code" in current) {
      const code = (current as { code?: unknown }).code;
      if (typeof code === "string") return code;
    }
    current =
      typeof current === "object" && "cause" in current
        ? (current as { cause?: unknown }).cause
        : null;
  }
  return null;
}

export async function withDeadlockRetry<T>(
  run: () => Promise<T>,
  attempts = 3,
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await run();
    } catch (error) {
      const code = errorCode(error);
      if (!code || !RETRYABLE_CODES.has(code) || attempt >= attempts)
        throw error;
      // Small jittered backoff so the two sides of the deadlock
      // do not immediately collide again in lockstep.
      await new Promise((resolve) =>
        setTimeout(resolve, attempt * 25 + Math.random() * 25),
      );
    }
  }
}

/** db.transaction with deadlock/serialization retry (see above). */
export function transact<T>(run: (tx: Transaction) => Promise<T>): Promise<T> {
  return withDeadlockRetry(() => db.transaction(run));
}
