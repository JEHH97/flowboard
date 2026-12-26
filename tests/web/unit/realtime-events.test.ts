import { describe, expect, it } from "vitest";
import type { SequencedBoardEvent } from "@flowboard/shared";
import {
  applyBoardEvent,
  decideSeq,
  type BoardEventState,
} from "@web/components/board/realtime-events";

const boardId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const columnId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const otherColumnId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const cardId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const userId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

function baseState(): BoardEventState {
  return {
    board: {
      id: boardId,
      name: "Sprint",
      role: "owner",
      realtimeSeq: 4,
      columns: [
        {
          id: columnId,
          name: "Backlog",
          order: 1024,
          version: 1,
          cards: [
            {
              id: cardId,
              columnId,
              title: "Card",
              description: null,
              order: 1024,
              version: 2,
              labels: ["Bug"],
              commentCount: 2,
              checklistDone: 1,
              checklistTotal: 3,
              dueDate: null,
              assigneeId: null,
            },
          ],
        },
        {
          id: otherColumnId,
          name: "Done",
          order: 2048,
          version: 1,
          cards: [],
        },
      ],
    },
    labels: [
      {
        id: "ffffffff-ffff-4fff-8fff-ffffffffffff",
        name: "Bug",
        color: "#ff0000",
      },
    ],
    members: [],
    boards: [{ id: boardId, name: "Sprint" }],
    automations: [],
  };
}

function event(
  partial: Partial<SequencedBoardEvent> & { type: SequencedBoardEvent["type"] },
): SequencedBoardEvent {
  return {
    v: 2,
    boardId,
    seq: 5,
    eventId: "abababab-abab-4aba-8aba-abababababab",
    occurredAt: "2026-12-25T00:00:00.000Z",
    actorId: userId,
    ...partial,
  } as SequencedBoardEvent;
}

describe("decideSeq", () => {
  it("applies exactly the next sequence", () => {
    expect(decideSeq(4, 5)).toBe("apply");
  });
  it("ignores duplicates and stale echoes", () => {
    expect(decideSeq(4, 4)).toBe("duplicate");
    expect(decideSeq(4, 2)).toBe("duplicate");
  });
  it("resyncs on gaps and without a snapshot anchor", () => {
    expect(decideSeq(4, 7)).toBe("gap");
    expect(decideSeq(null, 1)).toBe("gap");
  });
});

describe("applyBoardEvent", () => {
  it("moves a card incrementally with the full ordering", () => {
    const next = applyBoardEvent(
      baseState(),
      event({
        type: "card.moved",
        card: {
          id: cardId,
          columnId: otherColumnId,
          title: "Card",
          description: null,
          order: 1024,
          version: 3,
          assigneeId: null,
          dueDate: null,
          labels: ["Bug"],
          commentCount: 2,
          checklistDone: 1,
          checklistTotal: 3,
        },
        ordering: [
          {
            cardId,
            columnId: otherColumnId,
            order: 1024,
            version: 3,
          },
        ],
      }),
    );
    expect(next.board?.columns[0]?.cards).toHaveLength(0);
    expect(next.board?.columns[1]?.cards[0]?.version).toBe(3);
  });

  it("never rolls a card back to a stale version", () => {
    const next = applyBoardEvent(
      baseState(),
      event({
        type: "card.updated",
        card: {
          id: cardId,
          columnId,
          title: "Stale title",
          description: null,
          order: 1024,
          version: 1,
          assigneeId: null,
          dueDate: null,
          labels: [],
          commentCount: 0,
          checklistDone: 1,
          checklistTotal: 3,
        },
      }),
    );
    expect(next.board?.columns[0]?.cards[0]?.title).toBe("Card");
  });

  it("strips a deleted label from cards and the label list", () => {
    const next = applyBoardEvent(
      baseState(),
      event({
        type: "label.deleted",
        labelId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
        name: "Bug",
      }),
    );
    expect(next.labels).toHaveLength(0);
    expect(next.board?.columns[0]?.cards[0]?.labels).toEqual([]);
  });

  it("renames the board in place and in the board list", () => {
    const next = applyBoardEvent(
      baseState(),
      event({
        type: "board.updated",
        board: { id: boardId, name: "Sprint 25" },
      }),
    );
    expect(next.board?.name).toBe("Sprint 25");
    expect(next.boards[0]?.name).toBe("Sprint 25");
  });

  it("applies comment events to the card-face count only", () => {
    const comment = {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab",
      cardId,
      boardId,
      authorId: userId,
      authorName: "Maya Chen",
      body: "Looks good",
      mentions: [],
      createdAt: "2026-12-25T00:00:00.000Z",
      updatedAt: "2026-12-25T00:00:00.000Z",
      editedAt: null,
    };
    const created = applyBoardEvent(
      baseState(),
      event({ type: "comment.created", comment, commentCount: 3 }),
    );
    expect(created.board?.columns[0]?.cards[0]?.commentCount).toBe(3);
    expect(created.board?.columns[0]?.cards[0]?.title).toBe("Card");

    const deleted = applyBoardEvent(
      created,
      event({
        type: "comment.deleted",
        commentId: comment.id,
        cardId,
        commentCount: 2,
      }),
    );
    expect(deleted.board?.columns[0]?.cards[0]?.commentCount).toBe(2);
  });

  it("never resurrects an archived card for a comment event", () => {
    const state = baseState();
    state.board!.columns[0]!.cards = [];
    const next = applyBoardEvent(
      state,
      event({
        type: "comment.deleted",
        commentId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab",
        cardId,
        commentCount: 0,
      }),
    );
    expect(next.board?.columns[0]?.cards).toHaveLength(0);
  });

  it("applies checklist events to the card-face progress only", () => {
    const next = applyBoardEvent(
      baseState(),
      event({
        type: "checklist.updated",
        cardId,
        items: [],
        checklistDone: 3,
        checklistTotal: 3,
      }),
    );
    expect(next.board?.columns[0]?.cards[0]?.checklistDone).toBe(3);
    expect(next.board?.columns[0]?.cards[0]?.checklistTotal).toBe(3);
    expect(next.board?.columns[0]?.cards[0]?.title).toBe("Card");
    expect(next.board?.columns[0]?.cards[0]?.commentCount).toBe(2);
  });

  it("never resurrects an archived card for a checklist event", () => {
    const state = baseState();
    state.board!.columns[0]!.cards = [];
    const next = applyBoardEvent(
      state,
      event({
        type: "checklist.updated",
        cardId,
        items: [],
        checklistDone: 1,
        checklistTotal: 2,
      }),
    );
    expect(next.board?.columns[0]?.cards).toHaveLength(0);
  });

  it("archives and restores a card incrementally", () => {
    const archived = applyBoardEvent(
      baseState(),
      event({ type: "card.archived", cardId, columnId }),
    );
    expect(archived.board?.columns[0]?.cards).toHaveLength(0);
    const restored = applyBoardEvent(
      archived,
      event({
        type: "card.restored",
        card: {
          id: cardId,
          columnId,
          title: "Card",
          description: null,
          order: 1024,
          version: 4,
          assigneeId: null,
          dueDate: null,
          labels: ["Bug"],
          commentCount: 2,
          checklistDone: 1,
          checklistTotal: 3,
        },
        ordering: [{ cardId, columnId, order: 1024, version: 4 }],
      }),
    );
    expect(restored.board?.columns[0]?.cards[0]?.id).toBe(cardId);
    expect(restored.board?.columns[0]?.cards[0]?.version).toBe(4);
  });

  it("archives and restores a whole column with its cards", () => {
    const archived = applyBoardEvent(
      baseState(),
      event({
        type: "column.archived",
        columnId,
        cardIds: [cardId],
      }),
    );
    expect(archived.board?.columns.map((column) => column.id)).toEqual([
      otherColumnId,
    ]);
    const restored = applyBoardEvent(
      archived,
      event({
        type: "column.restored",
        column: {
          id: columnId,
          boardId,
          name: "Backlog",
          order: 1024,
          version: 5,
        },
        cards: [
          {
            id: cardId,
            columnId,
            title: "Card",
            description: null,
            order: 1024,
            version: 2,
            assigneeId: null,
            dueDate: null,
            labels: ["Bug"],
            commentCount: 2,
            checklistDone: 1,
            checklistTotal: 3,
          },
        ],
        ordering: [
          { columnId, order: 1024, version: 5 },
          { columnId: otherColumnId, order: 2048, version: 1 },
        ],
      }),
    );
    expect(restored.board?.columns[0]?.id).toBe(columnId);
    expect(restored.board?.columns[0]?.cards[0]?.id).toBe(cardId);
  });

  it("keeps checklist progress when a card event lands", () => {
    const next = applyBoardEvent(
      baseState(),
      event({
        type: "card.updated",
        card: {
          id: cardId,
          columnId,
          title: "Renamed",
          description: null,
          order: 1024,
          version: 3,
          assigneeId: null,
          dueDate: null,
          labels: ["Bug"],
          commentCount: 2,
          checklistDone: 2,
          checklistTotal: 3,
        },
      }),
    );
    expect(next.board?.columns[0]?.cards[0]?.checklistDone).toBe(2);
    expect(next.board?.columns[0]?.cards[0]?.checklistTotal).toBe(3);
  });
});

describe("automation events (phase 3f)", () => {
  const rule = {
    id: "abcdefab-cdef-4abc-8abc-abcdefabcdef",
    boardId,
    trigger: { type: "checklist.completed" as const },
    conditions: { columnId, labelId: null },
    action: {
      type: "move" as const,
      columnId: otherColumnId,
      position: "bottom" as const,
    },
    enabled: true,
    disabledReason: null,
    position: 1024,
    createdBy: userId,
    createdAt: "2026-12-25T00:00:00.000Z",
    updatedAt: "2026-12-25T00:00:00.000Z",
  };

  it("creates, updates and deletes rules incrementally", () => {
    const created = applyBoardEvent(
      baseState(),
      event({ type: "automation.created", automation: rule }),
    );
    expect(created.automations).toEqual([rule]);
    const updated = applyBoardEvent(
      created,
      event({
        type: "automation.updated",
        automation: { ...rule, enabled: false },
      }),
    );
    expect(updated.automations[0]?.enabled).toBe(false);
    const deleted = applyBoardEvent(
      updated,
      event({ type: "automation.deleted", automationId: rule.id }),
    );
    expect(deleted.automations).toEqual([]);
  });
});

describe("member events (member management)", () => {
  const member = {
    id: userId,
    email: "ana@example.com",
    displayName: "Ana Torres",
    role: "editor" as const,
  };

  it("applies a role change and flips my own board role live", () => {
    const state = {
      ...baseState(),
      members: [{ ...member }],
      currentUserId: userId,
    };
    state.board = { ...state.board!, role: "editor" };
    const next = applyBoardEvent(
      state,
      event({
        type: "member.updated",
        member: { ...member, role: "viewer" },
        previousRole: "editor",
      }),
    );
    expect(next.members[0]?.role).toBe("viewer");
    expect(next.board?.role).toBe("viewer");
  });

  it("removes the member and unassigns their cards with new versions", () => {
    const state = baseState();
    state.members = [{ ...member }];
    state.board!.columns[0]!.cards[0]!.assigneeId = userId;
    const next = applyBoardEvent(
      state,
      event({
        type: "member.removed",
        userId,
        displayName: "Ana Torres",
        unassignedCards: [{ cardId, version: 3 }],
      }),
    );
    expect(next.members).toEqual([]);
    const card = next.board?.columns[0]?.cards[0];
    expect(card?.assigneeId).toBeNull();
    expect(card?.version).toBe(3);
  });

  it("leaving removes the member; invitation revocation is a no-op here", () => {
    const state = { ...baseState(), members: [{ ...member }] };
    const left = applyBoardEvent(
      state,
      event({
        type: "member.left",
        userId,
        displayName: "Ana Torres",
        unassignedCards: [],
      }),
    );
    expect(left.members).toEqual([]);
    const revoked = applyBoardEvent(
      state,
      event({
        type: "invitation.revoked",
        invitationId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
      }),
    );
    expect(revoked).toBe(state);
  });
});
