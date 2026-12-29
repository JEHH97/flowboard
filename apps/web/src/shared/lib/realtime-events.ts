import type { AutomationRecord, SequencedBoardEvent } from "@flowboard/shared";
import type {
  Board,
  BoardLabel,
  BoardMember,
  BoardSummary,
  Card,
  Column,
} from "./board-types";

export interface BoardEventState {
  board: Board | null;
  labels: BoardLabel[];
  members: BoardMember[];
  boards: BoardSummary[];
  automations: AutomationRecord[];
  /** So member.updated can flip the viewer's own role live. */
  currentUserId?: string | null;
}

export type SeqDecision = "apply" | "duplicate" | "gap";

/**
 * Sequence gate for incremental events. `lastSeq` is the snapshot seq
 * (then the last applied event seq). Anything at or below it is a
 * duplicate (own optimistic echo, Redis redelivery); exactly next
 * applies; anything further means events were missed and the caller
 * must resync from a snapshot rather than guess.
 */
export function decideSeq(
  lastSeq: number | null,
  eventSeq: number,
): SeqDecision {
  if (lastSeq === null) return "gap";
  if (eventSeq <= lastSeq) return "duplicate";
  if (eventSeq === lastSeq + 1) return "apply";
  return "gap";
}

function sortCards(cards: Card[]): Card[] {
  return [...cards].sort(
    (a, b) => a.order - b.order || a.id.localeCompare(b.id),
  );
}

function sortColumns(columns: Column[]): Column[] {
  return [...columns]
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
    .map((column) => ({ ...column, cards: sortCards(column.cards) }));
}

type EventCard = Extract<SequencedBoardEvent, { type: "card.created" }>["card"];

function toCard(card: EventCard): Card {
  return {
    id: card.id,
    columnId: card.columnId,
    title: card.title,
    description: card.description,
    order: card.order,
    version: card.version,
    labels: [...card.labels],
    dueDate:
      card.dueDate instanceof Date ? card.dueDate.toISOString() : card.dueDate,
    assigneeId: card.assigneeId,
    commentCount: card.commentCount,
    checklistDone: card.checklistDone,
    checklistTotal: card.checklistTotal,
  };
}

function upsertCard(board: Board, incoming: Card): Board {
  const existing = board.columns
    .flatMap((column) => column.cards)
    .find((card) => card.id === incoming.id);
  // Stale echo (e.g. queued during a drag that already moved the card
  // further): never roll a card back to an older version.
  if (existing && incoming.version < existing.version) return board;
  const columns = board.columns.map((column) => ({
    ...column,
    cards: column.cards.filter((card) => card.id !== incoming.id),
  }));
  return {
    ...board,
    columns: sortColumns(
      columns.map((column) =>
        column.id === incoming.columnId
          ? { ...column, cards: [...column.cards, incoming] }
          : column,
      ),
    ),
  };
}

/**
 * Applies one sequenced event incrementally. Pure and total: unknown
 * ids are no-ops and stale versions never roll state back. Phase 3d
 * archiving is a real server state (no deferred-delete window), so
 * archived/restored apply exactly like every other mutation.
 */
export function applyBoardEvent(
  state: BoardEventState,
  event: SequencedBoardEvent,
): BoardEventState {
  const { board } = state;
  if (!board || board.id !== event.boardId) return state;

  switch (event.type) {
    case "card.created":
    case "card.updated":
    case "card.moved": {
      let next = upsertCard(board, toCard(event.card));
      if (event.type === "card.moved") {
        const ordering = new Map(
          event.ordering.map((entry) => [entry.cardId, entry]),
        );
        next = {
          ...next,
          columns: sortColumns(
            next.columns.map((column) => ({
              ...column,
              cards: column.cards.map((card) => {
                const entry = ordering.get(card.id);
                return entry && entry.version >= card.version
                  ? {
                      ...card,
                      columnId: entry.columnId,
                      order: entry.order,
                      version: entry.version,
                    }
                  : card;
              }),
            })),
          ),
        };
        // Ordering may have moved a card across columns in a rebalance
        // view; rebuild placement from columnId to stay exact.
        const allCards = next.columns.flatMap((column) => column.cards);
        next = {
          ...next,
          columns: sortColumns(
            next.columns.map((column) => ({
              ...column,
              cards: allCards.filter(
                (card) => (card.columnId ?? column.id) === column.id,
              ),
            })),
          ),
        };
      }
      return { ...state, board: next };
    }
    case "card.archived":
    case "card.deleted": {
      return {
        ...state,
        board: {
          ...board,
          columns: board.columns.map((column) => ({
            ...column,
            cards: column.cards.filter((card) => card.id !== event.cardId),
          })),
        },
      };
    }
    case "column.created":
    case "column.updated":
    case "column.moved": {
      const existing = board.columns.find(
        (column) => column.id === event.column.id,
      );
      if (existing && event.column.version < existing.version) return state;
      let columns = existing
        ? board.columns.map((column) =>
            column.id === event.column.id
              ? {
                  ...column,
                  name: event.column.name,
                  order: event.column.order,
                  version: event.column.version,
                }
              : column,
          )
        : [
            ...board.columns,
            {
              id: event.column.id,
              name: event.column.name,
              order: event.column.order,
              version: event.column.version,
              cards: [],
            },
          ];
      if (event.type === "column.moved") {
        const ordering = new Map(
          event.ordering.map((entry) => [entry.columnId, entry]),
        );
        columns = columns.map((column) => {
          const entry = ordering.get(column.id);
          return entry && entry.version >= column.version
            ? { ...column, order: entry.order, version: entry.version }
            : column;
        });
      }
      return { ...state, board: { ...board, columns: sortColumns(columns) } };
    }
    case "column.archived":
    case "column.deleted": {
      return {
        ...state,
        board: {
          ...board,
          columns: board.columns.filter(
            (column) => column.id !== event.columnId,
          ),
        },
      };
    }
    case "card.restored": {
      let next = upsertCard(board, toCard(event.card));
      const ordering = new Map(
        event.ordering.map((entry) => [entry.cardId, entry]),
      );
      next = {
        ...next,
        columns: sortColumns(
          next.columns.map((column) => ({
            ...column,
            cards: column.cards.map((card) => {
              const entry = ordering.get(card.id);
              return entry && entry.version >= card.version
                ? { ...card, order: entry.order, version: entry.version }
                : card;
            }),
          })),
        ),
      };
      return { ...state, board: next };
    }
    case "column.restored": {
      const existing = board.columns.find(
        (column) => column.id === event.column.id,
      );
      if (existing && event.column.version < existing.version) return state;
      const restored: Column = {
        id: event.column.id,
        name: event.column.name,
        order: event.column.order,
        version: event.column.version,
        cards: event.cards.map(toCard),
      };
      let columns = existing
        ? board.columns.map((column) =>
            column.id === restored.id ? restored : column,
          )
        : [...board.columns, restored];
      const ordering = new Map(
        event.ordering.map((entry) => [entry.columnId, entry]),
      );
      columns = columns.map((column) => {
        const entry = ordering.get(column.id);
        return entry && entry.version >= column.version
          ? { ...column, order: entry.order, version: entry.version }
          : column;
      });
      return { ...state, board: { ...board, columns: sortColumns(columns) } };
    }
    case "board.updated": {
      return {
        ...state,
        board: { ...board, name: event.board.name },
        boards: state.boards.map((summary) =>
          summary.id === event.board.id
            ? { ...summary, name: event.board.name }
            : summary,
        ),
      };
    }
    case "board.deleted":
      return state;
    case "label.created": {
      const labels = [
        ...state.labels.filter((label) => label.id !== event.label.id),
        {
          id: event.label.id,
          name: event.label.name,
          color: event.label.color,
        },
      ].sort((a, b) => a.name.localeCompare(b.name));
      return { ...state, labels };
    }
    case "label.deleted": {
      return {
        ...state,
        labels: state.labels.filter((label) => label.id !== event.labelId),
        board: {
          ...board,
          columns: board.columns.map((column) => ({
            ...column,
            cards: column.cards.map((card) => ({
              ...card,
              labels: card.labels.filter((name) => name !== event.name),
            })),
          })),
        },
      };
    }
    case "comment.created":
    case "comment.updated":
    case "comment.deleted": {
      // The conversation itself lives in the dialog; board state only
      // tracks the card-face total the event carries.
      const cardId =
        event.type === "comment.deleted" ? event.cardId : event.comment.cardId;
      return {
        ...state,
        board: {
          ...board,
          columns: board.columns.map((column) => ({
            ...column,
            cards: column.cards.map((card) =>
              card.id === cardId
                ? { ...card, commentCount: event.commentCount }
                : card,
            ),
          })),
        },
      };
    }
    case "checklist.updated": {
      // The item list itself lives in the dialog; board state only
      // tracks the card-face progress the event carries.
      return {
        ...state,
        board: {
          ...board,
          columns: board.columns.map((column) => ({
            ...column,
            cards: column.cards.map((card) =>
              card.id === event.cardId
                ? {
                    ...card,
                    checklistDone: event.checklistDone,
                    checklistTotal: event.checklistTotal,
                  }
                : card,
            ),
          })),
        },
      };
    }
    case "automation.created":
    case "automation.updated": {
      const automations = [
        ...state.automations.filter((rule) => rule.id !== event.automation.id),
        event.automation,
      ].sort(
        (a, b) =>
          a.position - b.position ||
          a.createdAt.localeCompare(b.createdAt) ||
          a.id.localeCompare(b.id),
      );
      return { ...state, automations };
    }
    case "automation.deleted":
      return {
        ...state,
        automations: state.automations.filter(
          (rule) => rule.id !== event.automationId,
        ),
      };
    case "activity.created":
      // Board state is untouched; the activity panel merges the entry
      // from the same sequenced stream (see board-app).
      return state;
    case "member.joined": {
      const members = [
        ...state.members.filter((member) => member.id !== event.member.id),
        { ...event.member },
      ];
      return { ...state, members };
    }
    case "member.updated": {
      const members = state.members.map((member) =>
        member.id === event.member.id ? { ...member, ...event.member } : member,
      );
      // Downgraded/upgraded live: my own chrome (read-only board,
      // Share controls) follows the new role without a reload. The
      // API already enforces it on the next request either way.
      const nextBoard =
        state.currentUserId === event.member.id
          ? { ...board, role: event.member.role }
          : board;
      return { ...state, board: nextBoard, members };
    }
    case "member.removed":
    case "member.left": {
      const unassigned = new Map(
        event.unassignedCards.map((entry) => [entry.cardId, entry.version]),
      );
      return {
        ...state,
        members: state.members.filter((member) => member.id !== event.userId),
        board: {
          ...board,
          columns: board.columns.map((column) => ({
            ...column,
            cards: column.cards.map((card) =>
              unassigned.has(card.id)
                ? {
                    ...card,
                    assigneeId: null,
                    version: Math.max(
                      card.version,
                      unassigned.get(card.id) ?? card.version,
                    ),
                  }
                : card,
            ),
          })),
        },
      };
    }
    case "invitation.revoked":
      // The pending list lives in the Share dialog, which refetches
      // on this event (see board-app); board state is untouched.
      return state;
  }
  return state;
}
