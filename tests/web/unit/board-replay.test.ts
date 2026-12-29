import { describe, expect, it, vi } from "vitest";
import type { SequencedBoardEvent } from "@flowboard/shared";
import { runBoardReplay } from "@web/shared/lib/board-replay";
import {
  applyBoardEvent,
  decideSeq,
  type BoardEventState,
} from "@web/shared/lib/realtime-events";

const boardId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const columnId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const cardId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const userId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

/**
 * A miniature of the board-app client: snapshot state anchored at
 * seq 4, a live-event gate (decideSeq), a queue for events seen
 * during a gap/resync, and a dispatch that applies through the real
 * reducer and advances the anchor — exactly the wiring replay uses.
 */
function makeClient() {
  let state: BoardEventState = {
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
              labels: [],
              commentCount: 0,
              checklistDone: 0,
              checklistTotal: 0,
              dueDate: null,
              assigneeId: null,
            },
          ],
        },
      ],
    },
    labels: [],
    members: [],
    boards: [{ id: boardId, name: "Sprint" }],
    automations: [],
  };
  let lastSeq: { boardId: string; seq: number } | null = {
    boardId,
    seq: 4,
  };
  const queue: SequencedBoardEvent[] = [];
  const dispatch = (event: SequencedBoardEvent) => {
    state = applyBoardEvent(state, event);
    lastSeq = { boardId: event.boardId, seq: event.seq };
    return { terminal: false, rich: event.type === "rich.updated" };
  };
  return {
    queue,
    dispatch,
    get state() {
      return state;
    },
    get lastSeq() {
      return lastSeq;
    },
    /** Live socket path: apply, ignore duplicates, queue on gap. */
    onLive(event: SequencedBoardEvent) {
      const decision = decideSeq(lastSeq?.seq ?? null, event.seq);
      if (decision === "apply") dispatch(event);
      else if (decision === "gap") queue.push(event);
      return decision;
    },
    /** Queue drain after a resync, as in board-app. */
    drain() {
      for (const event of queue.splice(0).sort((a, b) => a.seq - b.seq)) {
        const decision = decideSeq(lastSeq?.seq ?? null, event.seq);
        if (decision === "apply") dispatch(event);
        else if (decision === "gap") queue.push(event);
      }
    },
    /** Snapshot resync: replaces state and re-anchors wholesale. */
    takeSnapshot(title: string, seq: number) {
      state = {
        ...state,
        board: {
          ...state.board!,
          realtimeSeq: seq,
          columns: state.board!.columns.map((column) => ({
            ...column,
            cards: column.cards.map((card) => ({ ...card, title })),
          })),
        },
      };
      lastSeq = { boardId, seq };
    },
  };
}

function cardEvent(
  seq: number,
  title: string,
  version: number,
): SequencedBoardEvent {
  return {
    v: 2,
    boardId,
    seq,
    eventId: `abababab-abab-4aba-8aba-${String(seq).padStart(12, "0")}`,
    occurredAt: "2026-12-28T00:00:00.000Z",
    actorId: userId,
    type: "card.updated",
    card: {
      id: cardId,
      columnId,
      title,
      description: null,
      order: 1024,
      version,
      assigneeId: null,
      dueDate: null,
      labels: [],
      commentCount: seq,
      checklistDone: 0,
      checklistTotal: 0,
    },
  } as SequencedBoardEvent;
}

function replayOptions(
  client: ReturnType<typeof makeClient>,
  log: SequencedBoardEvent[],
  targetSeq: number,
  pageSize = 500,
) {
  return {
    boardId,
    fromSeq: client.lastSeq!.seq,
    getTargetSeq: () => targetSeq,
    fetchPage: vi.fn(async (afterSeq: number) => {
      const rest = log.filter((event) => event.seq > afterSeq);
      return {
        events: rest.slice(0, pageSize),
        hasMore: rest.length > pageSize,
      };
    }),
    dispatch: client.dispatch,
    isCurrent: () => true,
    isDragging: () => false,
    getAnchor: () => client.lastSeq,
    isAccessLost: (error: unknown) =>
      error instanceof Error && error.message === "403",
  };
}

const title = (client: ReturnType<typeof makeClient>) =>
  client.state.board?.columns[0]?.cards[0]?.title;

describe("board replay loop", () => {
  it("gap -> replay (paged) -> applied, then the queued live event is a duplicate", async () => {
    const client = makeClient();
    const log = [
      cardEvent(5, "Five", 3),
      cardEvent(6, "Six", 4),
      cardEvent(7, "Seven", 5),
    ];
    // Live event 7 arrives first: gap against anchor 4, so it queues
    // and nothing is applied out of order.
    expect(client.onLive(log[2]!)).toBe("gap");
    expect(title(client)).toBe("Card");

    const options = replayOptions(client, log, 7, 2);
    const result = await runBoardReplay(options);

    expect(result).toEqual({ outcome: "done", richUpdated: false, cursor: 7 });
    expect(options.fetchPage.mock.calls.map(([after]) => after)).toEqual([
      4, 6,
    ]);
    expect(title(client)).toBe("Seven");
    expect(client.state.board?.columns[0]?.cards[0]?.commentCount).toBe(7);
    expect(client.lastSeq).toEqual({ boardId, seq: 7 });

    // The queued copy of seq 7 drains as a duplicate, not a re-apply.
    client.drain();
    expect(client.queue).toEqual([]);
    expect(title(client)).toBe("Seven");
    // And the next live event applies incrementally again.
    expect(client.onLive(cardEvent(8, "Eight", 6))).toBe("apply");
    expect(title(client)).toBe("Eight");
  });

  it("insufficient replay (log ends early) falls back to a snapshot", async () => {
    const client = makeClient();
    // Pruned / best-effort-missed tail: only seq 5-6 survive, the
    // hello said 7. Replay must not claim success at 6.
    const log = [cardEvent(5, "Five", 3), cardEvent(6, "Six", 4)];
    const result = await runBoardReplay(replayOptions(client, log, 7));
    expect(result.outcome).toBe("fallback");
    expect(result.cursor).toBe(6);

    // The caller answers "fallback" with a snapshot resync, which
    // re-anchors at the real seq and wins over the partial replay.
    client.takeSnapshot("From snapshot", 7);
    client.drain();
    expect(title(client)).toBe("From snapshot");
    expect(client.lastSeq).toEqual({ boardId, seq: 7 });
    expect(client.onLive(cardEvent(8, "Eight", 6))).toBe("apply");
  });

  it("a missing middle event falls back instead of applying across the gap", async () => {
    const client = makeClient();
    const log = [cardEvent(5, "Five", 3), cardEvent(7, "Seven", 5)];
    const result = await runBoardReplay(replayOptions(client, log, 7));
    expect(result.outcome).toBe("fallback");
    // Seq 7 was never applied across the hole at 6.
    expect(title(client)).toBe("Five");
    expect(client.lastSeq?.seq).toBe(5);
    client.takeSnapshot("From snapshot", 7);
    expect(title(client)).toBe("From snapshot");
  });

  it("invalid pages and foreign-board events fall back", async () => {
    const client = makeClient();
    const foreign = { ...cardEvent(5, "Foreign", 3), boardId: userId };
    const result = await runBoardReplay({
      ...replayOptions(client, [], 5),
      fetchPage: async () => ({ events: [foreign], hasMore: false }),
    });
    expect(result.outcome).toBe("fallback");
    expect(title(client)).toBe("Card");

    const malformed = await runBoardReplay({
      ...replayOptions(client, [], 5),
      fetchPage: async () => ({ events: "nope" }),
    });
    expect(malformed.outcome).toBe("fallback");
  });

  it("403 is access-lost; other fetch errors fall back to snapshot", async () => {
    const client = makeClient();
    const denied = await runBoardReplay({
      ...replayOptions(client, [], 7),
      fetchPage: async () => {
        throw new Error("403");
      },
    });
    expect(denied.outcome).toBe("access-lost");

    const broken = await runBoardReplay({
      ...replayOptions(client, [], 7),
      fetchPage: async () => {
        throw new Error("network down");
      },
    });
    expect(broken.outcome).toBe("fallback");
  });

  it("extends to a target raised mid-run by a second hello", async () => {
    const client = makeClient();
    let target = 6;
    const log = [
      cardEvent(5, "Five", 3),
      cardEvent(6, "Six", 4),
      cardEvent(7, "Seven", 5),
    ];
    const options = replayOptions(client, log, target, 2);
    const result = await runBoardReplay({
      ...options,
      getTargetSeq: () => target,
      dispatch: (event) => {
        const dispatched = client.dispatch(event);
        if (event.seq === 6) target = 7;
        return dispatched;
      },
    });
    expect(result).toEqual({ outcome: "done", richUpdated: false, cursor: 7 });
    expect(title(client)).toBe("Seven");
  });

  it("reports rich.updated so the caller reloads once at the end", async () => {
    const client = makeClient();
    const rich = {
      v: 2,
      boardId,
      seq: 5,
      eventId: "abababab-abab-4aba-8aba-000000000005",
      occurredAt: "2026-12-28T00:00:00.000Z",
      actorId: userId,
      type: "rich.updated",
      cardId,
      kind: "attachment",
    } as SequencedBoardEvent;
    const result = await runBoardReplay(replayOptions(client, [rich], 5));
    expect(result).toEqual({ outcome: "done", richUpdated: true, cursor: 5 });
  });

  it("a superseded replay applies nothing; a covering snapshot anchor is done", async () => {
    const client = makeClient();
    const log = [cardEvent(5, "Five", 3)];
    let current = true;
    const superseded = await runBoardReplay({
      ...replayOptions(client, log, 5),
      fetchPage: async () => {
        current = false;
        return { events: log, hasMore: false };
      },
      isCurrent: () => current,
    });
    expect(superseded.outcome).toBe("superseded");
    expect(title(client)).toBe("Card");

    // Snapshot landed while the page was in flight and already
    // covers the target: done, without re-applying the page.
    const covered = await runBoardReplay({
      ...replayOptions(client, log, 5),
      getAnchor: () => ({ boardId, seq: 9 }),
    });
    expect(covered.outcome).toBe("done");
    expect(title(client)).toBe("Card");

    // Re-anchored to another board: the new owner drives resync.
    const switched = await runBoardReplay({
      ...replayOptions(client, log, 5),
      getAnchor: () => ({ boardId: userId, seq: 9 }),
    });
    expect(switched.outcome).toBe("superseded");
  });

  it("dragging mid-replay and terminal events stop the loop safely", async () => {
    const client = makeClient();
    const log = [cardEvent(5, "Five", 3)];
    const dragged = await runBoardReplay({
      ...replayOptions(client, log, 5),
      isDragging: () => true,
    });
    expect(dragged.outcome).toBe("fallback");
    expect(title(client)).toBe("Card");

    const terminal = await runBoardReplay({
      ...replayOptions(client, log, 5),
      dispatch: () => ({ terminal: true, rich: false }),
    });
    expect(terminal.outcome).toBe("superseded");
  });
});
