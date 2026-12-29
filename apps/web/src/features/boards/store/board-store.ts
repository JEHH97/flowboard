import { isOverdue } from "@flowboard/shared";
import type {
  Board,
  BoardMember,
  Column,
  Filters,
} from "../../../shared/lib/board-types";

export type BoardViewMode =
  "board" | "calendar" | "table" | "timeline" | "swimlanes";

export function filtersAreActive(filters: Filters): boolean {
  return Boolean(
    filters.query.trim() ||
    filters.label ||
    filters.assignee ||
    filters.priority ||
    filters.overdueOnly ||
    (filters.customField && filters.customValue),
  );
}

const fold = (value: string) =>
  value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

/** Single selector every board view consumes, so filters never diverge. */
export function selectVisibleColumns(
  board: Board | null,
  filters: Filters,
  members: BoardMember[],
): Column[] {
  if (!board) return [];
  if (!filtersAreActive(filters)) return board.columns;
  const tokens = fold(filters.query.trim()).split(/\s+/).filter(Boolean);
  return board.columns.map((column) => ({
    ...column,
    cards: column.cards.filter((card) => {
      if (tokens.length) {
        const assignee = members.find(
          (member) => member.id === card.assigneeId,
        );
        const haystack = fold(
          `${card.title} ${card.description ?? ""} ${card.labels.join(" ")} ${assignee?.displayName ?? ""} ${Object.values(card.customValues ?? {}).join(" ")}`,
        );
        if (!tokens.every((token) => haystack.includes(token))) return false;
      }
      if (filters.label && !card.labels.includes(filters.label)) return false;
      if (filters.assignee && card.assigneeId !== filters.assignee)
        return false;
      if (filters.priority && (card.priority ?? "none") !== filters.priority)
        return false;
      if (filters.overdueOnly && !(card.dueDate && isOverdue(card.dueDate)))
        return false;
      if (
        filters.customField &&
        filters.customValue &&
        String(card.customValues?.[filters.customField] ?? "") !==
          filters.customValue
      )
        return false;
      return true;
    }),
  }));
}

export function boardStats(
  board: Board | null,
  visibleColumns: Column[],
  todayKey: string,
) {
  const cards = board?.columns.flatMap((column) => column.cards) ?? [];
  const dayKey = (date: Date) =>
    `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  return {
    total:
      board?.columns.reduce(
        (sum, c) => sum + (c.totalCards ?? c.cards.length),
        0,
      ) ?? 0,
    overdue: cards.filter((card) => card.dueDate && isOverdue(card.dueDate))
      .length,
    dueToday: cards.filter(
      (card) => card.dueDate && dayKey(new Date(card.dueDate)) === todayKey,
    ).length,
    visible: visibleColumns.reduce(
      (sum, column) => sum + column.cards.length,
      0,
    ),
  };
}
