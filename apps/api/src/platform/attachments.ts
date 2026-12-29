import { readdir, rm, stat } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { db } from "./db/index.js";
import { cardAttachments } from "./db/schema.js";

/**
 * Attachment file cleanup. Rows cascade away with their card,
 * column or board, so every permanent deletion captures the
 * storage keys inside its transaction and removes the files after
 * commit (best-effort: a leftover file must not fail the request,
 * and the retention sweep below eventually reaps it). Every path
 * is confined to the uploads directory.
 */
export async function removeStoredAttachmentFiles(
  uploadDir: string,
  storageKeys: readonly string[],
  logger?: { warn: (obj: object, msg: string) => void },
): Promise<void> {
  const root = resolve(uploadDir);
  for (const storageKey of storageKeys) {
    const target = resolve(join(root, storageKey));
    if (!target.startsWith(root + sep)) continue;
    await rm(target, { force: true }).catch((error: unknown) =>
      logger?.warn({ err: error }, "Attachment cleanup failed"),
    );
  }
}

/** Minimum age before the sweep may reap a file (uploads in flight). */
export const ORPHAN_SWEEP_MIN_AGE_MS = 24 * 3600_000;

/**
 * Reaps files under the uploads directory that no attachment row
 * references any more (permanent deletions whose file cleanup
 * failed, crashed uploads). Conservative by construction: only
 * regular files strictly inside the uploads dir, only when older
 * than the minimum age so an upload whose row has not committed
 * yet is never touched, and never following symlinks out of the
 * tree. Returns how many files were removed.
 */
export async function sweepOrphanUploads(
  uploadDir: string,
  options: { minAgeMs?: number; now?: Date } = {},
): Promise<number> {
  const root = resolve(uploadDir);
  const minAgeMs = options.minAgeMs ?? ORPHAN_SWEEP_MIN_AGE_MS;
  const cutoff = (options.now ?? new Date()).getTime() - minAgeMs;
  const rows = await db
    .select({ storageKey: cardAttachments.storageKey })
    .from(cardAttachments);
  const referenced = new Set(
    rows.map((row) => resolve(join(root, row.storageKey))),
  );
  let removed = 0;
  async function walk(dir: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const target = join(dir, entry.name);
      if (!resolve(target).startsWith(root + sep)) continue;
      if (entry.isDirectory()) {
        await walk(target);
        continue;
      }
      if (!entry.isFile() || referenced.has(resolve(target))) continue;
      const info = await stat(target).catch(() => null);
      if (!info?.isFile() || info.mtimeMs > cutoff) continue;
      await rm(target, { force: true })
        .then(() => {
          removed += 1;
        })
        .catch(() => undefined);
    }
  }
  await walk(root);
  return removed;
}
