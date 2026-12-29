import argon2 from "argon2";
import { ApiError } from "./errors.js";

/**
 * Argon2 is deliberately expensive, which makes unbounded parallel
 * credential checks a CPU/memory denial of service: a burst of
 * login/register attempts would each allocate ~64 MB and saturate
 * every core, starving the board traffic the instance exists for.
 * Credential hashing therefore runs through a small semaphore with
 * a short queue; beyond that the request fails fast with 429
 * instead of queueing unbounded work. Normal login volume (a
 * handful of concurrent humans) never notices.
 */
const MAX_CONCURRENT = 4;
const MAX_QUEUED = 32;

let running = 0;
const waiters: Array<() => void> = [];

async function withSlot<T>(work: () => Promise<T>): Promise<T> {
  if (running >= MAX_CONCURRENT) {
    if (waiters.length >= MAX_QUEUED)
      throw new ApiError(
        429,
        "RATE_LIMITED",
        "Too many credential checks in flight; try again in a moment",
      );
    await new Promise<void>((resolve) => waiters.push(resolve));
  } else {
    running += 1;
  }
  try {
    return await work();
  } finally {
    const next = waiters.shift();
    if (next) next();
    else running -= 1;
  }
}

export function hashPassword(password: string): Promise<string> {
  return withSlot(() => argon2.hash(password));
}

export function verifyPassword(
  hash: string,
  password: string,
): Promise<boolean> {
  return withSlot(() => argon2.verify(hash, password));
}

/** Test seam: current semaphore occupancy. */
export function passwordQueueState(): { running: number; queued: number } {
  return { running, queued: waiters.length };
}
