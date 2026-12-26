import type { BoardRole } from "./authorization.js";

/**
 * Member management (post-v2.0.0): who is on a board, in which role,
 * and which invitations are still outstanding.
 *
 * The owner is singular by construction in v1: ownership transfer is
 * deliberately out of scope (see docs/member-management.md), so the
 * owner can neither be removed, demoted, nor leave. That invariant is
 * what lets every other rule stay simple — a board always has exactly
 * the owner who created it (or the seeded demo account) in charge.
 */

/** Anti-abuse ceiling: live (unexpired) invitations per board. */
export const MEMBER_MAX_PENDING_INVITATIONS = 50;

/** Roles an owner may assign to someone else; never "owner" in v1. */
export type AssignableRole = Exclude<BoardRole, "owner">;

export const ROLE_LABELS: Record<BoardRole, string> = {
  owner: "Owner",
  editor: "Editor",
  viewer: "Viewer",
};

/**
 * One-line, honest role descriptions for the Share dialog. Viewer
 * copy must mention commenting: viewers have been able to comment
 * (with mentions) since Phase 3b, so "can only look" undersells and
 * misleads.
 */
export const ROLE_DESCRIPTIONS: Record<BoardRole, string> = {
  owner: "Full control, including members and deleting the board",
  editor: "Can create, edit and move cards",
  viewer: "Can view and comment",
};

export function roleOptionLabel(role: BoardRole): string {
  return `${ROLE_LABELS[role]} — ${ROLE_DESCRIPTIONS[role].charAt(0).toLowerCase()}${ROLE_DESCRIPTIONS[role].slice(1)}`;
}

/**
 * Whether a membership is protected from removal/demotion/leave.
 * Only the owner is: everyone else can be removed by the owner or
 * leave on their own.
 */
export function isProtectedMember(role: BoardRole): boolean {
  return role === "owner";
}

/** Human expiry for a pending invitation ("expires in 6 days"). */
export function invitationExpiryLabel(
  expiresAt: string,
  now: Date = new Date(),
): string {
  const ms = new Date(expiresAt).getTime() - now.getTime();
  if (Number.isNaN(ms)) return "";
  if (ms <= 0) return "Expired";
  const hours = Math.floor(ms / 3_600_000);
  if (hours < 1) return "Expires in under an hour";
  if (hours < 24) return `Expires in ${hours} hour${hours === 1 ? "" : "s"}`;
  const days = Math.round(hours / 24);
  return `Expires in ${days} day${days === 1 ? "" : "s"}`;
}
