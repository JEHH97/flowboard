import { describe, expect, it } from "vitest";
import { describeActivity, formatRelativeTime } from "@shared/domain/activity";
import {
  activityQuerySchema,
  type ActivityEntry,
} from "@shared/contracts/board";

const entry = (overrides: Partial<ActivityEntry>): ActivityEntry => ({
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  boardId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  actorId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  actorName: "Maya Chen",
  entityType: "card",
  entityId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  action: "card.created",
  metadata: { title: "Ship it", columnName: "Ready" },
  seq: 2,
  createdAt: "2026-12-25T12:00:00.000Z",
  ...overrides,
});

describe("describeActivity", () => {
  it("renders card creation with its column snapshot", () => {
    expect(describeActivity(entry({}))).toEqual({
      actor: "Maya Chen",
      lead: "created card",
      subject: "Ship it",
      detail: "in Ready",
    });
  });

  it("renders moves between columns and within a column", () => {
    expect(
      describeActivity(
        entry({
          action: "card.moved",
          metadata: {
            title: "Ship it",
            fromColumnName: "Ready",
            toColumnName: "QA",
          },
        }),
      ).detail,
    ).toBe("from Ready to QA");
    expect(
      describeActivity(
        entry({
          action: "card.moved",
          metadata: {
            title: "Ship it",
            fromColumnName: "QA",
            toColumnName: "QA",
          },
        }),
      ).detail,
    ).toBe("within QA");
  });

  it("renders edits with changed fields and assignment", () => {
    expect(
      describeActivity(
        entry({
          action: "card.updated",
          metadata: {
            title: "Ship it",
            changedFields: ["dueDate", "assignee"],
            assigneeName: "Ana Torres",
          },
        }),
      ).detail,
    ).toBe("due date, assignee · assigned to Ana Torres");
  });

  it("renders renames, deletions and joins from snapshots", () => {
    expect(
      describeActivity(
        entry({
          entityType: "column",
          action: "column.updated",
          metadata: { name: "Doing", previousName: "In progress" },
        }),
      ),
    ).toMatchObject({
      lead: "renamed column",
      subject: "In progress",
      detail: "to Doing",
    });
    expect(
      describeActivity(
        entry({
          action: "card.deleted",
          metadata: { title: "Gone", columnName: "Done" },
        }),
      ),
    ).toMatchObject({
      lead: "permanently deleted card",
      subject: "Gone",
      detail: "from Done",
    });
    expect(
      describeActivity(
        entry({
          entityType: "member",
          action: "member.joined",
          actorName: "Noah Kim",
          metadata: { memberName: "Noah Kim", role: "viewer" },
        }),
      ),
    ).toMatchObject({
      actor: "Noah Kim",
      lead: "joined the board",
      detail: "as viewer",
    });
  });

  it("falls back gracefully without an actor name", () => {
    expect(describeActivity(entry({ actorName: null })).actor).toBe("Someone");
  });
  it("renders comment actions against the card snapshot", () => {
    for (const [action, lead] of [
      ["comment.created", "commented on card"],
      ["comment.updated", "edited a comment on card"],
      ["comment.deleted", "deleted a comment on card"],
    ] as const) {
      expect(
        describeActivity(
          entry({
            action,
            entityType: "comment",
            metadata: { title: "Ship it", cardId: "x", commentId: "y" },
          }),
        ),
      ).toEqual({ actor: "Maya Chen", lead, subject: "Ship it", detail: null });
    }
  });
});

describe("formatRelativeTime", () => {
  const now = new Date("2026-12-25T12:00:00.000Z");
  it("formats minutes, hours and days", () => {
    expect(formatRelativeTime("2026-12-25T11:59:40.000Z", now)).toBe(
      "just now",
    );
    expect(formatRelativeTime("2026-12-25T11:42:00.000Z", now)).toBe("18m ago");
    expect(formatRelativeTime("2026-12-25T07:00:00.000Z", now)).toBe("5h ago");
    expect(formatRelativeTime("2026-12-22T12:00:00.000Z", now)).toBe("3d ago");
  });
  it("falls back to a date after a week and handles garbage", () => {
    expect(formatRelativeTime("2026-12-01T12:00:00.000Z", now)).toMatch(/Dec/);
    expect(formatRelativeTime("not-a-date", now)).toBe("");
  });
});

describe("activityQuerySchema", () => {
  it("defaults and bounds the limit", () => {
    expect(activityQuerySchema.parse({}).limit).toBe(30);
    expect(activityQuerySchema.parse({ limit: "100" }).limit).toBe(100);
    expect(activityQuerySchema.safeParse({ limit: "101" }).success).toBe(false);
    expect(activityQuerySchema.safeParse({ limit: "0" }).success).toBe(false);
    expect(activityQuerySchema.safeParse({ cardId: "nope" }).success).toBe(
      false,
    );
  });
});

describe("member management activity", () => {
  it("renders role changes, removals, leaving and revocations", () => {
    expect(
      describeActivity(
        entry({
          entityType: "member",
          action: "member.role_changed",
          metadata: {
            memberName: "Ana Torres",
            previousRole: "editor",
            role: "viewer",
          },
        }),
      ),
    ).toEqual({
      actor: "Maya Chen",
      lead: "changed the role of",
      subject: "Ana Torres",
      detail: "from editor to viewer",
    });
    expect(
      describeActivity(
        entry({
          entityType: "member",
          action: "member.removed",
          metadata: { memberName: "Ana Torres", role: "editor" },
        }),
      ).lead,
    ).toBe("removed");
    const left = describeActivity(
      entry({
        entityType: "member",
        action: "member.left",
        metadata: { memberName: "Ana Torres", role: "viewer" },
      }),
    );
    expect(left.actor).toBe("Ana Torres");
    expect(left.lead).toBe("left the board");
    const revoked = describeActivity(
      entry({
        entityType: "invitation",
        action: "invitation.revoked",
        metadata: { role: "editor" },
      }),
    );
    expect(revoked.lead).toBe("revoked an invitation");
    expect(revoked.detail).toBe("for an editor invitation");
  });
});

describe("describeActivity in Spanish", () => {
  it("renders leads, details and relative time in Spanish", () => {
    expect(describeActivity(entry({}), "es")).toEqual({
      actor: "Maya Chen",
      lead: "creó la tarjeta",
      subject: "Ship it",
      detail: "en Ready",
    });
    expect(
      describeActivity(
        entry({
          action: "card.moved",
          metadata: {
            title: "Ship it",
            fromColumnName: "Ready",
            toColumnName: "QA",
          },
        }),
        "es",
      ).detail,
    ).toBe("de Ready a QA");
    expect(describeActivity(entry({ actorName: null }), "es").actor).toBe(
      "Alguien",
    );
    expect(
      formatRelativeTime(
        "2026-12-25T11:00:00.000Z",
        new Date("2026-12-25T12:00:00.000Z"),
        "es",
      ),
    ).toBe("hace 1 h");
  });
});
