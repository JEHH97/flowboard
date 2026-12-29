import { randomBytes } from "node:crypto";
import argon2 from "argon2";
import { sql } from "drizzle-orm";
import { transact } from "../../platform/db/transaction.js";
import { allocateBoardSeq } from "../../platform/realtime/hub.js";
import { DEMO_TEAM } from "./data/team.js";
import {
  ensureTeamMember,
  seedMemberships,
  upsertDemoAccount,
} from "./seed/accounts.js";
import { locateOrCreateBoard } from "./seed/board-setup.js";
import { seedBoardContent } from "./seed/board-content.js";
import { seedArchive } from "./seed/archive.js";
import { seedConversation } from "./seed/conversation.js";
import { seedActivityAndAutomations } from "./seed/activity.js";
import { seedReport } from "./seed/report.js";
import type { DemoSeedResult, SeedContext } from "./seed/context.js";

export type { DemoSeedResult } from "./seed/context.js";
// The canonical dataset lives in ./data/* by domain; re-exported
// here so existing importers (server, seed CLI, integration tests)
// keep one entry point.
export {
  DEMO_BOARD_NAME,
  DEMO_EMAIL,
  DEMO_WORKSPACE_NAME,
} from "./data/identity.js";
export { DEMO_TEAM, type DemoTeamMember } from "./data/team.js";
export { DEMO_COLUMNS, DEMO_LABELS, type DemoColumnKey } from "./data/board.js";
export { DEMO_CARDS, type DemoCard } from "./data/cards.js";
export { DEMO_ACTIVITY, type DemoActivity } from "./data/activity.js";
export { DEMO_COMMENTS, type DemoComment } from "./data/comments.js";
export { DEMO_CHECKLIST, type DemoChecklistItem } from "./data/checklists.js";
export {
  DEMO_ARCHIVED_CARDS,
  DEMO_ARCHIVED_COLUMN,
  type DemoArchivedCard,
} from "./data/archive.js";
export { DEMO_AUTOMATIONS } from "./data/automations.js";
export { demoDueDate } from "./data/dates.js";

/**
 * Seeds (or refreshes) the public demo sprint board.
 *
 * Behaviour, by design:
 * - Only the demo account's own workspace is ever touched. Real users'
 *   boards, and other boards in the demo workspace, are left alone.
 * - First run on an empty database creates the board. First run over the
 *   legacy demo ("Product Launch") adopts that board in place and replaces
 *   its columns/cards/labels with the sprint dataset — no volume reset and
 *   no duplicate board. If neither board exists, a fresh sprint board is
 *   created next to whatever else the demo workspace holds.
 * - Later runs recognise the board by its stable column ids and only
 *   refresh what keeps the showcase alive: canonical cards get fresh
 *   relative due dates, and any canonical column/card/label/member a
 *   visitor deleted is restored. Visitor edits, extra cards, extra columns
 *   and renames are preserved.
 * - Deleting every canonical column is the reset switch: the next run
 *   treats the board as uninitialised and rebuilds the dataset.
 *
 * The dataset lives in ./data/* and each refresh step in ./seed/*;
 * this orchestrator only hashes passwords, opens the transaction
 * and runs the steps in order.
 */
export async function seedDemoSprint(options: {
  demoPassword: string;
  now?: Date;
}): Promise<DemoSeedResult> {
  const now = options.now ?? new Date();
  // Hash before opening the transaction so argon2 never holds the lock.
  const [demoPasswordHash, ...teamPasswordHashes] = await Promise.all([
    argon2.hash(options.demoPassword),
    ...DEMO_TEAM.map(() => argon2.hash(randomBytes(32).toString("base64url"))),
  ]);

  return transact(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext('flowboard-demo-sprint-seed'))`,
    );
    const demoUser = await upsertDemoAccount(tx, demoPasswordHash as string);

    const teamIds = new Map<string, string>();
    for (const [index, member] of DEMO_TEAM.entries()) {
      const id = await ensureTeamMember(
        tx,
        member,
        teamPasswordHashes[index] as string,
      );
      if (id) teamIds.set(member.key, id);
    }

    const { boardId, alreadyInitialized } = await locateOrCreateBoard(
      tx,
      demoUser.id,
    );
    const ctx: SeedContext = {
      tx,
      now,
      demoUserId: demoUser.id,
      teamIds,
      boardId,
    };

    await seedMemberships(ctx);
    const { labelIds, columnIds } = await seedBoardContent(ctx);
    await seedArchive(ctx, labelIds, columnIds);
    await seedConversation(ctx);
    await seedActivityAndAutomations(ctx, columnIds);

    // The seed rewrites canonical rows outside the event stream; bump
    // the board sequence so connected clients detect the change as a
    // gap/hello mismatch and resync instead of keeping stale dates.
    await allocateBoardSeq(tx, boardId);

    return seedReport(ctx, alreadyInitialized);
  });
}
