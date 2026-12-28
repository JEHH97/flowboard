import { describe, expect, it } from "vitest";
import { can } from "@shared/domain/authorization";
import {
  invitationExpiryLabel,
  isProtectedMember,
  MEMBER_MAX_PENDING_INVITATIONS,
  roleOptionLabel,
  ROLE_DESCRIPTIONS,
} from "@shared/domain/members";
import {
  boardEventSchema,
  membersPanelSchema,
  updateMemberRoleSchema,
} from "@shared/contracts/board";

describe("member management domain", () => {
  it("only the owner manages members", () => {
    expect(can("owner", "manage-members")).toBe(true);
    expect(can("editor", "manage-members")).toBe(false);
    expect(can("viewer", "manage-members")).toBe(false);
    expect(can(null, "manage-members")).toBe(false);
  });

  it("protects only the owner from removal, demotion and leaving", () => {
    expect(isProtectedMember("owner")).toBe(true);
    expect(isProtectedMember("editor")).toBe(false);
    expect(isProtectedMember("viewer")).toBe(false);
  });

  it("describes the viewer role honestly: view and comment", () => {
    expect(ROLE_DESCRIPTIONS.viewer).toBe("Can view and comment");
    expect(roleOptionLabel("viewer")).toBe("Viewer — can view and comment");
    expect(roleOptionLabel("editor")).toContain("Editor — can create");
  });

  it("labels invitation expiry in human terms", () => {
    const now = new Date("2026-12-25T12:00:00.000Z");
    expect(invitationExpiryLabel("2026-12-25T12:30:00.000Z", now)).toBe(
      "Expires in under an hour",
    );
    expect(invitationExpiryLabel("2026-12-25T18:00:00.000Z", now)).toBe(
      "Expires in 6 hours",
    );
    expect(invitationExpiryLabel("2027-01-01T12:00:00.000Z", now)).toBe(
      "Expires in 7 days",
    );
    expect(invitationExpiryLabel("2026-12-24T12:00:00.000Z", now)).toBe(
      "Expired",
    );
    expect(invitationExpiryLabel("garbage", now)).toBe("");
  });

  it("caps pending invitations and validates role updates", () => {
    expect(MEMBER_MAX_PENDING_INVITATIONS).toBeGreaterThan(0);
    expect(updateMemberRoleSchema.parse({ role: "viewer" })).toEqual({
      role: "viewer",
    });
    // Ownership transfer is out of scope: "owner" is not assignable.
    expect(updateMemberRoleSchema.safeParse({ role: "owner" }).success).toBe(
      false,
    );
    expect(updateMemberRoleSchema.safeParse({}).success).toBe(false);
  });

  it("validates the panel payload and member realtime events", () => {
    const member = {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      email: "ana@example.com",
      displayName: "Ana Torres",
      role: "editor" as const,
      online: true,
    };
    expect(
      membersPanelSchema.parse({ members: [member], invitations: [] })
        .members[0]?.online,
    ).toBe(true);
    const base = {
      v: 2 as const,
      boardId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      seq: 9,
      eventId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      occurredAt: "2026-12-25T12:00:00.000Z",
      actorId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    };
    expect(
      boardEventSchema.safeParse({
        ...base,
        type: "member.updated",
        member: { ...member, role: "viewer" },
        previousRole: "editor",
      }).success,
    ).toBe(true);
    expect(
      boardEventSchema.safeParse({
        ...base,
        type: "member.removed",
        userId: member.id,
        displayName: "Ana Torres",
        unassignedCards: [
          { cardId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", version: 3 },
        ],
      }).success,
    ).toBe(true);
    expect(
      boardEventSchema.safeParse({
        ...base,
        type: "invitation.revoked",
        invitationId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
      }).success,
    ).toBe(true);
  });
});
