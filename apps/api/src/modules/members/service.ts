import { and, asc, eq, gt, sql } from "drizzle-orm";
import {
  can,
  isProtectedMember,
  type BoardMemberRecord,
  type BoardRole,
  type MembersPanel,
} from "@flowboard/shared";
import { db, type Executor } from "../../platform/db/index.js";
import {
  boards,
  cards,
  columns,
  invitations,
  memberships,
  ownershipTransfers,
  users,
} from "../../platform/db/schema.js";
import { conflict, forbidden, notFound } from "../../platform/errors.js";
import { getRole } from "../../platform/http/helpers.js";
import {
  finalizePendingMutations,
  type FinalizedMutation,
  type PendingMutation,
} from "../activity/service.js";
import {
  disableAssignRulesForMember,
  disableDepartedCreatorArtifacts,
} from "../automations/service.js";

/**
 * Member management (post-v2.0.0): list, role change, removal,
 * leaving and invitation revocation.
 *
 * Invariants enforced here, inside the mutation transaction (the
 * route's earlier permission check is only the fast path):
 * - Only the owner manages members ("manage-members"); every role
 *   may read the member list, outsiders get nothing.
 * - The owner can never be removed, demoted or leave, so a board is
 *   never left ownerless. Ownership transfer is out of scope in v1
 *   (docs/member-management.md).
 * - Removal/leave unassigns the person's cards (active and archived)
 *   and switches off automations that assign to them, in the same
 *   transaction; comments, mentions and activity history survive.
 * - Revoking an invitation deletes its row: the token hash is gone,
 *   so the link dies immediately and no credential material is kept
 *   for audit — the activity entry is the audit trail (migration
 *   0010 only widens the activity check constraints).
 */

export interface MemberMutationResult {
  events: FinalizedMutation[];
  /** User whose live sockets must be evicted after the first event. */
  evictUserId: string | null;
}

const roleRank = sql`case ${memberships.role} when 'owner' then 0 when 'editor' then 1 else 2 end`;

export async function listMembersPanel(
  boardId: string,
  actorId: string,
  onlineUserIds: ReadonlySet<string>,
): Promise<MembersPanel> {
  const actorRole = await getRole(db, actorId, boardId);
  if (!can(actorRole, "read")) throw forbidden("Board access denied");
  const rows = await db
    .select({
      id: users.id,
      email: users.email,
      displayName: users.displayName,
      role: memberships.role,
    })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(eq(memberships.boardId, boardId))
    .orderBy(roleRank, asc(users.displayName), asc(users.id));
  const members: BoardMemberRecord[] = rows.map((row) => ({
    id: row.id,
    email: row.email,
    displayName: row.displayName.slice(0, 100),
    role: row.role as BoardRole,
    online: onlineUserIds.has(row.id),
  }));
  // Pending invitations are owner-only: an invitee who has not joined
  // has not agreed to be listed to the whole board.
  const pending = can(actorRole, "manage-members")
    ? await db
        .select({
          id: invitations.id,
          email: invitations.email,
          role: invitations.role,
          expiresAt: invitations.expiresAt,
        })
        .from(invitations)
        .where(
          and(
            eq(invitations.boardId, boardId),
            gt(invitations.expiresAt, new Date()),
          ),
        )
        .orderBy(asc(invitations.expiresAt), asc(invitations.id))
    : [];
  return {
    members,
    invitations: pending.map((row) => ({
      id: row.id,
      email: row.email,
      role: row.role as "editor" | "viewer",
      expiresAt: row.expiresAt.toISOString(),
    })),
  };
}

/**
 * Locks the board row: the same serialisation point sequence
 * allocation uses, so concurrent member mutations (and their
 * permission re-checks) cannot interleave.
 */
async function lockBoard(executor: Executor, boardId: string): Promise<void> {
  const [board] = await executor
    .select({ id: boards.id })
    .from(boards)
    .where(eq(boards.id, boardId))
    .limit(1)
    .for("update");
  if (!board) throw notFound("Board not found");
}

async function requireManager(
  executor: Executor,
  boardId: string,
  actorId: string,
): Promise<void> {
  const role = await getRole(executor, actorId, boardId);
  if (!can(role, "manage-members"))
    throw forbidden("Only board owners can manage members");
}

interface MemberRow {
  userId: string;
  email: string;
  displayName: string;
  role: BoardRole;
}

async function loadMember(
  executor: Executor,
  boardId: string,
  userId: string,
): Promise<MemberRow | null> {
  const [row] = await executor
    .select({
      userId: users.id,
      email: users.email,
      displayName: users.displayName,
      role: memberships.role,
    })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(
      and(eq(memberships.boardId, boardId), eq(memberships.userId, userId)),
    )
    .limit(1);
  return row ? { ...row, role: row.role as BoardRole } : null;
}

/**
 * Unassigns every card on the board (archived included — a restored
 * card must not resurrect a ghost assignee) and returns the new
 * versions so clients apply the change exactly.
 */
async function unassignCards(
  executor: Executor,
  boardId: string,
  userId: string,
): Promise<Array<{ cardId: string; version: number }>> {
  const updated = await executor
    .update(cards)
    .set({
      assigneeId: null,
      version: sql`${cards.version} + 1`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(cards.assigneeId, userId),
        sql`${cards.columnId} in (select ${columns.id} from ${columns} where ${columns.boardId} = ${boardId})`,
      ),
    )
    .returning({ cardId: cards.id, version: cards.version });
  return updated;
}

export async function changeMemberRole(input: {
  boardId: string;
  actorId: string;
  userId: string;
  role: "editor" | "viewer";
}): Promise<MemberMutationResult & { member: BoardMemberRecord }> {
  return db.transaction(async (tx) => {
    await lockBoard(tx, input.boardId);
    await requireManager(tx, input.boardId, input.actorId);
    const target = await loadMember(tx, input.boardId, input.userId);
    if (!target) throw notFound("Member not found");
    if (isProtectedMember(target.role))
      throw conflict("The board owner's role cannot be changed");
    const member: BoardMemberRecord = {
      id: target.userId,
      email: target.email,
      displayName: target.displayName.slice(0, 100),
      role: input.role,
      online: false,
    };
    // Idempotent no-op: no event, no activity, no sequence spent.
    if (target.role === input.role)
      return { events: [], evictUserId: null, member };
    await tx
      .update(memberships)
      .set({ role: input.role })
      .where(
        and(
          eq(memberships.boardId, input.boardId),
          eq(memberships.userId, input.userId),
        ),
      );
    // Demotion to viewer ends the right to run board machinery:
    // their automations/webhooks switch off and card buttons go.
    const cleanupPending =
      input.role === "viewer"
        ? await disableDepartedCreatorArtifacts(tx, {
            boardId: input.boardId,
            actorId: input.actorId,
            userId: input.userId,
            displayName: target.displayName.slice(0, 100),
            webhooks: true,
            automations: true,
            cardButtons: true,
          })
        : [];
    const events = await finalizePendingMutations(tx, input.boardId, [
      {
        event: {
          type: "member.updated",
          member: {
            id: member.id,
            email: member.email,
            displayName: member.displayName,
            role: member.role,
          },
          previousRole: target.role,
        },
        activity: {
          boardId: input.boardId,
          actorId: input.actorId,
          entityType: "member",
          entityId: input.userId,
          action: "member.role_changed",
          metadata: {
            memberName: target.displayName.slice(0, 100),
            previousRole: target.role,
            role: input.role,
          },
        },
      },
      ...cleanupPending,
    ]);
    return { events, evictUserId: null, member };
  });
}

/**
 * Shared removal path for owner-removes-member and member-leaves:
 * membership row, card assignments and assign-automations all go in
 * one transaction; history (comments/mentions/activity) stays.
 */
async function removeMembership(input: {
  boardId: string;
  actorId: string;
  target: MemberRow;
  kind: "removed" | "left";
}): Promise<MemberMutationResult> {
  return db.transaction(async (tx) => {
    await lockBoard(tx, input.boardId);
    // Re-verify inside the lock: the actor may have lost the right
    // (or the target may have already gone) since the route check.
    if (input.kind === "removed")
      await requireManager(tx, input.boardId, input.actorId);
    const target = await loadMember(tx, input.boardId, input.target.userId);
    if (!target) throw notFound("Member not found");
    if (isProtectedMember(target.role))
      throw conflict(
        input.kind === "left"
          ? "The board owner cannot leave the board"
          : "The board owner cannot be removed",
      );
    await tx
      .delete(memberships)
      .where(
        and(
          eq(memberships.boardId, input.boardId),
          eq(memberships.userId, target.userId),
        ),
      );
    // A pending ownership offer to someone who just left/was removed
    // must die with the membership: accepting it later would
    // otherwise demote the owner and crown a non-member.
    await tx
      .update(ownershipTransfers)
      .set({ status: "cancelled", resolvedAt: new Date() })
      .where(
        and(
          eq(ownershipTransfers.boardId, input.boardId),
          eq(ownershipTransfers.toUserId, target.userId),
          eq(ownershipTransfers.status, "pending"),
        ),
      );
    const unassignedCards = await unassignCards(
      tx,
      input.boardId,
      target.userId,
    );
    const automationPending = await disableAssignRulesForMember(
      tx,
      input.boardId,
      input.actorId,
      target.userId,
      target.displayName.slice(0, 100),
    );
    // Nothing they created keeps acting after they leave: webhooks
    // off, their automations off, their card buttons removed.
    const creatorPending = await disableDepartedCreatorArtifacts(tx, {
      boardId: input.boardId,
      actorId: input.actorId,
      userId: target.userId,
      displayName: target.displayName.slice(0, 100),
      webhooks: true,
      automations: true,
      cardButtons: true,
    });
    const pending: PendingMutation[] = [
      {
        event:
          input.kind === "removed"
            ? {
                type: "member.removed",
                userId: target.userId,
                displayName: target.displayName.slice(0, 100),
                unassignedCards,
              }
            : {
                type: "member.left",
                userId: target.userId,
                displayName: target.displayName.slice(0, 100),
                unassignedCards,
              },
        activity: {
          boardId: input.boardId,
          actorId: input.actorId,
          entityType: "member",
          entityId: target.userId,
          action: input.kind === "removed" ? "member.removed" : "member.left",
          metadata: {
            memberName: target.displayName.slice(0, 100),
            role: target.role,
            unassignedCards: unassignedCards.length,
          },
        },
      },
      ...automationPending,
      ...creatorPending,
    ];
    const events = await finalizePendingMutations(tx, input.boardId, pending);
    return { events, evictUserId: target.userId };
  });
}

export async function removeMember(input: {
  boardId: string;
  actorId: string;
  userId: string;
}): Promise<MemberMutationResult> {
  if (input.actorId === input.userId)
    throw conflict("You cannot remove yourself; leave the board instead");
  const target = await loadMember(db, input.boardId, input.userId);
  if (!target) {
    // Still enforce the permission first so non-owners cannot probe
    // membership by distinguishing 403 from 404.
    await requireManager(db, input.boardId, input.actorId);
    throw notFound("Member not found");
  }
  return removeMembership({ ...input, target, kind: "removed" });
}

export async function leaveBoard(input: {
  boardId: string;
  actorId: string;
}): Promise<MemberMutationResult> {
  const target = await loadMember(db, input.boardId, input.actorId);
  if (!target) throw forbidden("Board access denied");
  if (isProtectedMember(target.role))
    throw conflict("The board owner cannot leave the board");
  return removeMembership({
    boardId: input.boardId,
    actorId: input.actorId,
    target,
    kind: "left",
  });
}

export async function revokeInvitation(input: {
  boardId: string;
  actorId: string;
  invitationId: string;
}): Promise<MemberMutationResult> {
  return db.transaction(async (tx) => {
    await lockBoard(tx, input.boardId);
    await requireManager(tx, input.boardId, input.actorId);
    const [deleted] = await tx
      .delete(invitations)
      .where(
        and(
          eq(invitations.id, input.invitationId),
          eq(invitations.boardId, input.boardId),
        ),
      )
      .returning({ id: invitations.id, role: invitations.role });
    if (!deleted) throw notFound("Invitation not found");
    const events = await finalizePendingMutations(tx, input.boardId, [
      {
        event: { type: "invitation.revoked", invitationId: deleted.id },
        activity: {
          boardId: input.boardId,
          actorId: input.actorId,
          entityType: "invitation",
          entityId: deleted.id,
          action: "invitation.revoked",
          // Role only, never the invitee email (activity is readable
          // by every member; invitations are owner-only).
          metadata: { role: deleted.role },
        },
      },
    ]);
    return { events, evictUserId: null };
  });
}
