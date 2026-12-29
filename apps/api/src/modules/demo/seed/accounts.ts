import { and, eq, inArray, sql } from "drizzle-orm";
import {
  apiTokens,
  boards,
  invitations,
  memberships,
  refreshSessions,
  users,
  webhooks,
  workspaces,
} from "../../../platform/db/schema.js";
import { DEMO_EMAIL } from "../data/identity.js";
import { DEMO_TEAM, type DemoTeamMember } from "../data/team.js";
import {} from "../data/board.js";
import type { Executor } from "../../../platform/db/index.js";
import { type SeedContext } from "./context.js";

export async function upsertDemoAccount(
  tx: Executor,
  passwordHash: string,
): Promise<{ id: string }> {
  const [user] = await tx
    .insert(users)
    .values({
      email: DEMO_EMAIL,
      displayName: "Flowboard Demo",
      passwordHash,
    })
    .onConflictDoUpdate({
      target: users.email,
      set: { displayName: "Flowboard Demo", passwordHash },
    })
    .returning({ id: users.id });
  if (!user) throw new Error("Could not seed the demo account");
  return user;
}

/**
 * Ensures a showcase teammate exists. If the reserved email (or stable id)
 * is already taken by a different account, that account is left completely
 * untouched and the teammate is skipped rather than hijacked.
 */
export async function ensureTeamMember(
  tx: Executor,
  member: DemoTeamMember,
  passwordHash: string,
): Promise<string | null> {
  const [inserted] = await tx
    .insert(users)
    .values({
      id: member.id,
      email: member.email,
      displayName: member.displayName,
      passwordHash,
    })
    .onConflictDoNothing()
    .returning({ id: users.id });
  if (inserted) return inserted.id;

  const [existing] = await tx
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(eq(users.id, member.id))
    .limit(1);
  if (!existing || existing.email !== member.email) return null;
  await tx
    .update(users)
    .set({ displayName: member.displayName, passwordHash })
    .where(eq(users.id, member.id));
  return member.id;
}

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
 */

/**
 * Demo account, showcase teammates, memberships and session
 * revocation after password re-sync.
 */
export async function seedMemberships(ctx: SeedContext): Promise<void> {
  const { tx, boardId, demoUserId, teamIds } = ctx;
  // Memberships: demo owner plus the showcase team.
  await tx
    .insert(memberships)
    .values({ userId: demoUserId, boardId, role: "owner" })
    .onConflictDoUpdate({
      target: [memberships.userId, memberships.boardId],
      set: { role: "owner" },
    });
  for (const member of DEMO_TEAM) {
    const userId = teamIds.get(member.key);
    if (!userId) continue;
    await tx
      .insert(memberships)
      .values({ userId, boardId, role: member.role })
      .onConflictDoUpdate({
        target: [memberships.userId, memberships.boardId],
        set: { role: member.role },
      });
  }

  // Passwords were just re-synced above; revoke existing refresh
  // sessions so rotating DEMO_PASSWORD actually signs old sessions out.
  const seededUserIds = [demoUserId, ...teamIds.values()];
  await tx
    .update(refreshSessions)
    .set({ revokedAt: new Date() })
    .where(
      and(
        inArray(refreshSessions.userId, seededUserIds),
        sql`${refreshSessions.revokedAt} is null`,
      ),
    );

  // Persistent access created by a demo visitor must not survive a
  // restore: API tokens of the demo account, webhooks on demo boards
  // and pending invitations to demo boards are revoked/deleted.
  // Visitor content (cards, comments, memberships) is untouched.
  await tx
    .update(apiTokens)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(apiTokens.userId, demoUserId),
        sql`${apiTokens.revokedAt} is null`,
      ),
    );
  const demoBoards = await tx
    .select({ id: boards.id })
    .from(boards)
    .innerJoin(workspaces, eq(workspaces.id, boards.workspaceId))
    .where(eq(workspaces.ownerId, demoUserId));
  const demoBoardIds = demoBoards.map((board) => board.id);
  if (demoBoardIds.length) {
    await tx.delete(webhooks).where(inArray(webhooks.boardId, demoBoardIds));
    await tx
      .delete(invitations)
      .where(inArray(invitations.boardId, demoBoardIds));
  }
}
