export type BoardRole = "owner" | "editor" | "viewer";
export type BoardAction =
  | "read"
  // Commenting is deliberately separate from "create"/"update":
  // viewers may join the conversation without gaining card edits.
  | "comment"
  | "create"
  | "update"
  | "delete"
  | "invite"
  | "manage-members"
  | "delete-board";

const permissions: Record<BoardRole, readonly BoardAction[]> = {
  owner: [
    "read",
    "comment",
    "create",
    "update",
    "delete",
    "invite",
    "manage-members",
    "delete-board",
  ],
  editor: ["read", "comment", "create", "update", "delete"],
  viewer: ["read", "comment"],
};

export function can(
  role: BoardRole | null | undefined,
  action: BoardAction,
): boolean {
  return role ? permissions[role].includes(action) : false;
}

export function assertCan(
  role: BoardRole | null | undefined,
  action: BoardAction,
): void {
  if (!can(role, action)) throw new Error("Forbidden");
}
