import { describe, expect, it } from "vitest";
import { describeActivity } from "@shared/domain/activity";
import { restorePlacement } from "@shared/domain/archive";
import { can } from "@shared/domain/authorization";
import {
  archivedBoardSchema,
  boardEventSchema,
  type ActivityEntry,
} from "@shared/contracts/board";

const entry = (overrides: Partial<ActivityEntry>): ActivityEntry => ({
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  boardId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  actorId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  actorName: "Maya Chen",
  entityType: "card",
  entityId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  action: "card.archived",
  metadata: { title: "Ship it", columnName: "Done" },
  seq: 2,
  createdAt: "2026-12-25T12:00:00.000Z",
  ...overrides,
});

describe("restorePlacement", () => {
  it("keeps the original fractional order when the slot is free", () => {
    expect(restorePlacement([1024, 3072], 2048)).toEqual({
      order: 2048,
      index: 1,
      rebalance: false,
    });
    expect(restorePlacement([], 1024)).toEqual({
      order: 1024,
      index: 0,
      rebalance: false,
    });
  });

  it("slips after a colliding sibling at the midpoint", () => {
    expect(restorePlacement([1024, 2048, 3072], 2048)).toEqual({
      order: 2560,
      index: 2,
      rebalance: false,
    });
  });

  it("appends after a colliding tail sibling", () => {
    expect(restorePlacement([1024, 2048], 2048)).toEqual({
      order: 3072,
      index: 2,
      rebalance: false,
    });
  });

  it("asks for a rebalance when the collision gap is exhausted", () => {
    const placement = restorePlacement([2048, 2048 + 1e-7], 2048);
    expect(placement.rebalance).toBe(true);
    expect(placement.index).toBe(1);
  });
});

describe("archive activity rendering", () => {
  it("renders card archive/restore with the column snapshot", () => {
    expect(describeActivity(entry({}))).toEqual({
      actor: "Maya Chen",
      lead: "archived card",
      subject: "Ship it",
      detail: "from Done",
    });
    expect(describeActivity(entry({ action: "card.restored" }))).toMatchObject({
      lead: "restored card",
      detail: "to Done",
    });
  });

  it("renders column archive/restore with the card count", () => {
    expect(
      describeActivity(
        entry({
          entityType: "column",
          action: "column.archived",
          metadata: { name: "Sprint 23", cardCount: 2 },
        }),
      ),
    ).toMatchObject({
      lead: "archived column",
      subject: "Sprint 23",
      detail: "with 2 cards",
    });
    expect(
      describeActivity(
        entry({
          entityType: "column",
          action: "column.restored",
          metadata: { name: "Sprint 23", cardCount: 1 },
        }),
      ).detail,
    ).toBe("with 1 card");
    expect(
      describeActivity(
        entry({
          entityType: "column",
          action: "column.archived",
          metadata: { name: "Empty", cardCount: 0 },
        }),
      ).detail,
    ).toBeNull();
  });

  it("calls permanent deletion by its name", () => {
    expect(describeActivity(entry({ action: "card.deleted" })).lead).toBe(
      "permanently deleted card",
    );
    expect(
      describeActivity(
        entry({
          entityType: "column",
          action: "column.deleted",
          metadata: { name: "Sprint 23" },
        }),
      ).lead,
    ).toBe("permanently deleted column");
  });
});

describe("archive permissions and payloads", () => {
  it("keeps archive/restore/delete with editors and owners", () => {
    // Archive/restore use "update", permanent deletion uses "delete",
    // listing uses "read" — viewers only get the last one.
    expect(can("viewer", "read")).toBe(true);
    expect(can("viewer", "update")).toBe(false);
    expect(can("viewer", "delete")).toBe(false);
    expect(can("editor", "update")).toBe(true);
    expect(can("editor", "delete")).toBe(true);
    expect(can("owner", "delete")).toBe(true);
  });

  it("validates the archived list and archive events", () => {
    const card = {
      id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      columnId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      title: "Ship it",
      description: null,
      order: 1024,
      version: 3,
      assigneeId: null,
      dueDate: null,
      labels: [],
      commentCount: 1,
      checklistDone: 2,
      checklistTotal: 2,
      archivedAt: "2026-12-25T12:00:00.000Z",
      archivedBy: null,
    };
    expect(
      archivedBoardSchema.safeParse({
        cards: [{ ...card, columnName: "Done", archivedByName: "Maya Chen" }],
        columns: [],
      }).success,
    ).toBe(true);
    const base = {
      v: 2,
      boardId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      seq: 5,
      eventId: "abababab-abab-4aba-8aba-abababababab",
      occurredAt: "2026-12-25T12:00:00.000Z",
      actorId: null,
    };
    expect(
      boardEventSchema.safeParse({
        ...base,
        type: "card.archived",
        cardId: card.id,
        columnId: card.columnId,
      }).success,
    ).toBe(true);
    expect(
      boardEventSchema.safeParse({
        ...base,
        type: "card.restored",
        card,
        ordering: [
          {
            cardId: card.id,
            columnId: card.columnId,
            order: 1024,
            version: 3,
          },
        ],
      }).success,
    ).toBe(true);
    expect(
      boardEventSchema.safeParse({
        ...base,
        type: "column.archived",
        columnId: card.columnId,
        cardIds: [card.id],
      }).success,
    ).toBe(true);
  });
});
