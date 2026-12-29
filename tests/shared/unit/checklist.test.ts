import { describe, expect, it } from "vitest";
import { describeActivity } from "@shared/domain/activity";
import { can } from "@shared/domain/authorization";
import {
  checklistProgress,
  progressFromCounts,
} from "@shared/domain/checklist";
import {
  CHECKLIST_MAX_ITEMS,
  CHECKLIST_TITLE_MAX_LENGTH,
  createChecklistItemSchema,
  moveChecklistItemSchema,
  updateChecklistItemSchema,
  type ActivityEntry,
} from "@shared/contracts/board";

describe("checklist progress", () => {
  it("counts done/total and rounds the percent", () => {
    expect(
      checklistProgress([{ done: true }, { done: true }, { done: false }]),
    ).toEqual({ done: 2, total: 3, percent: 67, complete: false });
    expect(checklistProgress([])).toEqual({
      done: 0,
      total: 0,
      percent: 0,
      complete: false,
    });
    expect(checklistProgress([{ done: true }]).complete).toBe(true);
  });

  it("clamps impossible counts from a stale snapshot", () => {
    expect(progressFromCounts(5, 3)).toEqual({
      done: 3,
      total: 3,
      percent: 100,
      complete: true,
    });
    expect(progressFromCounts(-1, 0).percent).toBe(0);
  });
});

describe("checklist schemas", () => {
  it("trims titles and enforces the shared length cap", () => {
    expect(createChecklistItemSchema.parse({ title: "  Ship it  " })).toEqual({
      title: "Ship it",
    });
    expect(createChecklistItemSchema.safeParse({ title: "   " }).success).toBe(
      false,
    );
    expect(
      createChecklistItemSchema.safeParse({
        title: "x".repeat(CHECKLIST_TITLE_MAX_LENGTH + 1),
      }).success,
    ).toBe(false);
    expect(CHECKLIST_MAX_ITEMS).toBe(50);
  });

  it("requires a version and at least one change on update", () => {
    expect(
      updateChecklistItemSchema.safeParse({ done: true, version: 2 }).success,
    ).toBe(true);
    expect(updateChecklistItemSchema.safeParse({ done: true }).success).toBe(
      false,
    );
    expect(updateChecklistItemSchema.safeParse({ version: 2 }).success).toBe(
      false,
    );
    expect(
      updateChecklistItemSchema.safeParse({ title: "New", version: 0 }).success,
    ).toBe(false);
  });

  it("rejects identical move neighbours", () => {
    const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    expect(
      moveChecklistItemSchema.safeParse({
        version: 1,
        beforeItemId: id,
        afterItemId: id,
      }).success,
    ).toBe(false);
    expect(
      moveChecklistItemSchema.safeParse({ version: 1, afterItemId: id })
        .success,
    ).toBe(true);
  });
});

describe("checklist authorization", () => {
  it("viewers read and comment but never update checklist items", () => {
    expect(can("viewer", "read")).toBe(true);
    expect(can("viewer", "comment")).toBe(true);
    expect(can("viewer", "update")).toBe(false);
    expect(can("editor", "update")).toBe(true);
    expect(can("owner", "update")).toBe(true);
  });
});

const entry = (overrides: Partial<ActivityEntry>): ActivityEntry => ({
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  boardId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  actorId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  actorName: "Sofia Patel",
  entityType: "checklist",
  entityId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  action: "checklist.completed",
  metadata: {
    title: "Build realtime presence avatars with heartbeat",
    itemTitle: "Closing the tab removes the avatar",
    checklistDone: 2,
    checklistTotal: 3,
  },
  seq: 9,
  createdAt: "2026-12-25T12:00:00.000Z",
  ...overrides,
});

describe("checklist activity descriptions", () => {
  it("renders completion with card and progress", () => {
    expect(describeActivity(entry({}))).toEqual({
      actor: "Sofia Patel",
      lead: "completed checklist item",
      subject: "Closing the tab removes the avatar",
      detail: "on Build realtime presence avatars with heartbeat · 2/3",
    });
  });

  it("renders add, reopen, rename and remove naturally", () => {
    expect(describeActivity(entry({ action: "checklist.created" })).lead).toBe(
      "added checklist item",
    );
    expect(describeActivity(entry({ action: "checklist.reopened" })).lead).toBe(
      "reopened checklist item",
    );
    const renamed = describeActivity(
      entry({
        action: "checklist.updated",
        metadata: {
          title: "Card",
          itemTitle: "New step",
          previousItemTitle: "Old step",
        },
      }),
    );
    expect(renamed).toMatchObject({
      lead: "renamed checklist item",
      subject: "Old step",
      detail: "to New step",
    });
    expect(
      describeActivity(entry({ action: "checklist.deleted" })),
    ).toMatchObject({ lead: "removed checklist item" });
  });
});
