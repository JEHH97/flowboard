"use client";

import { useI18n } from "../../../shared/lib/i18n";
import { useEffect, useRef, useState } from "react";
import { useDroppable } from "@dnd-kit/core";
import {
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  Archive,
  GripVertical,
  MoreHorizontal,
  Pencil,
  Plus,
  X,
  Zap,
} from "lucide-react";
import { CardItem } from "../../cards";
import { Portal, useAnchoredMenu } from "../../../shared/ui/overlay";
import type {
  BoardLabel,
  BoardMember,
  Card,
  Column,
} from "../../../shared/lib/board-types";

const ACCENTS = [
  "#176c52",
  "#2f6f8f",
  "#b0653a",
  "#7a5c9e",
  "#4d7c0f",
  "#9d4e6e",
];

export default function BoardColumn({
  column,
  index,
  labels,
  members,
  readOnly,
  dragDisabled,
  filtersActive,
  movingIds,
  isNew,
  isLeaving,
  newCardId,
  leavingCardIds,
  onOpenCard,
  onArchiveCard,
  onCreateCard,
  onRename,
  onWipLimit,
  onLoadMoreCards,
  onArchiveRequest,
  automationCount = 0,
}: {
  column: Column;
  index: number;
  labels: BoardLabel[];
  members: BoardMember[];
  readOnly: boolean;
  dragDisabled?: boolean;
  filtersActive?: boolean;
  movingIds?: Set<string>;
  isNew?: boolean;
  isLeaving?: boolean;
  newCardId?: string | null;
  leavingCardIds?: Set<string>;
  onOpenCard: (card: Card) => void;
  onArchiveCard: (card: Card) => void;
  onCreateCard: (column: Column, title: string) => Promise<void>;
  onRename: (column: Column, name: string) => Promise<void>;
  onWipLimit?: (column: Column, wipLimit: number | null) => Promise<void>;
  onLoadMoreCards?: (column: Column) => Promise<void>;
  onArchiveRequest: (column: Column) => void;
  /** Enabled automation rules referencing this column (Phase 3f). */
  automationCount?: number;
}) {
  const { t } = useI18n();
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: `column:${column.id}`,
    data: { type: "column", column },
    disabled: readOnly || dragDisabled,
  });
  const { setNodeRef: setBodyRef, isOver } = useDroppable({
    id: `column-body:${column.id}`,
    data: { type: "column-body", columnId: column.id },
  });
  const [menuOpen, setMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(column.name);
  const [composing, setComposing] = useState(false);
  const [cardTitle, setCardTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [visibleCount, setVisibleCount] = useState(100);
  const nameRef = useRef<HTMLInputElement>(null);
  const renameSubmitted = useRef(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const menuStyle = useAnchoredMenu(menuOpen, menuButtonRef, {
    width: 176,
    align: "right",
    placement: "below",
    estimatedHeight: 260,
    onEscape: () => setMenuOpen(false),
  });
  const cardRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (renaming) nameRef.current?.select();
  }, [renaming]);
  useEffect(() => {
    if (!composing) return;
    cardRef.current?.focus({ preventScroll: true });
    cardRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [composing]);

  async function submitRename() {
    if (renameSubmitted.current) return;
    renameSubmitted.current = true;
    const trimmed = name.trim();
    setRenaming(false);
    if (!trimmed || trimmed === column.name) {
      setName(column.name);
      return;
    }
    await onRename(column, trimmed);
  }

  function startRename() {
    // Always edit the current name, never a stale copy from mount time.
    setName(column.name);
    renameSubmitted.current = false;
    setRenaming(true);
  }

  async function submitCard(keepOpen: boolean) {
    const trimmed = cardTitle.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      await onCreateCard(column, trimmed);
      setCardTitle("");
      if (!keepOpen) setComposing(false);
      else {
        cardRef.current?.focus({ preventScroll: true });
        cardRef.current?.scrollIntoView({
          block: "nearest",
          behavior: "smooth",
        });
      }
    } catch {
      // The parent already toasted the error; keep the draft for retry.
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      data-column
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition:
          transition ??
          "width 0.32s cubic-bezier(0.22,1,0.36,1), opacity 0.28s ease, margin 0.32s ease",
      }}
      aria-label={column.name}
      className={`flex max-h-full w-[19rem] shrink-0 flex-col overflow-hidden rounded-2xl border border-line bg-muted-surface/70 ${
        isDragging ? "opacity-40" : ""
      } ${isNew ? "animate-column-in" : ""} ${
        isLeaving ? "pointer-events-none !w-0 opacity-0" : ""
      }`}
    >
      <header className="flex items-center gap-1.5 px-3 pt-3 pb-2">
        {!readOnly && (
          <button
            type="button"
            className="icon-btn h-7 w-5 cursor-grab touch-none active:cursor-grabbing"
            aria-label={`${t("Drag column")} ${column.name} ${t("to reorder")}`}
            {...attributes}
            {...listeners}
          >
            <GripVertical size={15} aria-hidden="true" />
          </button>
        )}
        <span
          className="h-2.5 w-2.5 shrink-0 rounded-full"
          style={{ backgroundColor: ACCENTS[index % ACCENTS.length] }}
          aria-hidden="true"
        />
        {renaming ? (
          <input
            ref={nameRef}
            className="input min-w-0 flex-1 !px-2 !py-1 text-sm font-bold"
            value={name}
            maxLength={80}
            aria-label={`${t("Rename column")} ${column.name}`}
            onChange={(event) => setName(event.target.value)}
            onBlur={() => void submitRename()}
            onKeyDown={(event) => {
              if (event.key === "Enter") void submitRename();
              if (event.key === "Escape") {
                renameSubmitted.current = true;
                setName(column.name);
                setRenaming(false);
              }
            }}
          />
        ) : (
          <h2
            className="font-display min-w-0 flex-1 truncate text-[0.9375rem] font-semibold tracking-[-0.018em] text-ink"
            title={readOnly ? column.name : t("Double-click to rename")}
            onDoubleClick={() => !readOnly && startRename()}
          >
            {column.name}
          </h2>
        )}
        {automationCount > 0 && (
          <span
            className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-accent-soft px-1.5 py-0.5 text-[11px] font-bold text-accent-strong"
            title={`${automationCount} ${t("automation rules reference this column")}`}
            aria-label={`${automationCount} ${t("automation rules reference this column")}`}
          >
            <Zap size={11} aria-hidden="true" />
            <span className="tnum">{automationCount}</span>
          </span>
        )}
        <span
          className={`tnum rounded-full px-2 py-0.5 text-[11px] font-bold ring-1 ${column.wipLimit && (column.totalCards ?? column.cards.length) > column.wipLimit ? "bg-danger-soft text-danger ring-danger/30" : "bg-surface text-muted ring-line"}`}
          aria-label={`${column.totalCards ?? column.cards.length} ${t("cards")}${column.wipLimit ? `, ${t("WIP limit")} ${column.wipLimit}` : ""}`}
          title={column.wipLimit ? `WIP limit ${column.wipLimit}` : undefined}
        >
          {column.totalCards ?? column.cards.length}
          {column.wipLimit ? `/${column.wipLimit}` : ""}
        </span>
        {!readOnly && (
          <div className="relative">
            <button
              type="button"
              ref={menuButtonRef}
              className="icon-btn h-7 w-7"
              aria-label={`${t("Column options for")} ${column.name}`}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((value) => !value)}
            >
              <MoreHorizontal size={16} aria-hidden="true" />
            </button>
            {menuOpen && (
              <Portal>
                <button
                  type="button"
                  aria-hidden="true"
                  tabIndex={-1}
                  className="fixed inset-0 z-[var(--z-menu-backdrop)] cursor-default"
                  onClick={() => setMenuOpen(false)}
                />
                <div
                  role="menu"
                  style={menuStyle}
                  className="animate-pop-in scrollbar-thin fixed z-[var(--z-menu)] overflow-y-auto rounded-xl border border-line bg-raised p-1.5 shadow-pop"
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      setMenuOpen(false);
                      menuButtonRef.current?.focus({ preventScroll: true });
                    }
                  }}
                >
                  <button
                    type="button"
                    role="menuitem"
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm text-ink-soft transition hover:bg-hover"
                    onClick={() => {
                      setMenuOpen(false);
                      startRename();
                    }}
                  >
                    <Pencil size={14} aria-hidden="true" />{" "}
                    {t("Rename column")}{" "}
                  </button>
                  {onWipLimit && (
                    <form
                      className="px-2.5 py-2"
                      onSubmit={(event) => {
                        event.preventDefault();
                        const data = new FormData(event.currentTarget);
                        const raw = String(data.get("wip") ?? "").trim();
                        setMenuOpen(false);
                        void onWipLimit(column, raw ? Number(raw) : null);
                      }}
                    >
                      <label className="text-xs font-semibold text-muted">
                        {t("WIP limit")}{" "}
                        <input
                          name="wip"
                          type="number"
                          min="1"
                          max="10000"
                          defaultValue={column.wipLimit ?? ""}
                          placeholder={t("No limit")}
                          className="input mt-1 !py-1.5"
                          aria-label={`${t("WIP limit for")} ${column.name}`}
                        />
                      </label>
                      <button
                        type="submit"
                        className="btn btn-soft mt-2 w-full !py-1.5"
                      >
                        {t("Save WIP")}{" "}
                      </button>
                    </form>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm text-ink-soft transition hover:bg-hover"
                    onClick={() => {
                      setMenuOpen(false);
                      onArchiveRequest(column);
                    }}
                  >
                    <Archive size={14} aria-hidden="true" />{" "}
                    {t("Archive column")}{" "}
                  </button>
                </div>
              </Portal>
            )}
          </div>
        )}
      </header>

      <SortableContext
        items={column.cards.map((card) => card.id)}
        strategy={verticalListSortingStrategy}
      >
        <div
          data-column-body
          ref={setBodyRef}
          className={`scrollbar-thin flex min-h-16 flex-1 flex-col gap-2.5 overflow-y-auto px-3 pt-1 pb-2 transition-colors duration-200 ${
            isOver ? "rounded-b-2xl bg-accent-soft/60" : ""
          }`}
        >
          {column.cards.slice(0, visibleCount).map((card) => (
            <CardItem
              key={card.id}
              card={card}
              columnId={column.id}
              labels={labels}
              members={members}
              readOnly={readOnly}
              dragDisabled={dragDisabled || movingIds?.has(card.id)}
              isNew={card.id === newCardId}
              isLeaving={leavingCardIds?.has(card.id)}
              onOpen={onOpenCard}
              onArchive={onArchiveCard}
            />
          ))}
          {(column.cards.length > visibleCount || column.hasMoreCards) && (
            <button
              type="button"
              className="btn btn-soft shrink-0"
              onClick={() => {
                if (column.cards.length > visibleCount)
                  setVisibleCount((count) => count + 100);
                else if (onLoadMoreCards)
                  void onLoadMoreCards(column).then(() =>
                    setVisibleCount((count) => count + 200),
                  );
              }}
            >
              {t("Load more (")}{" "}
              {Math.max(
                0,
                (column.totalCards ?? column.cards.length) - visibleCount,
              )}
              )
            </button>
          )}
          {column.cards.length === 0 && (
            <div
              className={`grid flex-1 place-items-center rounded-xl border border-dashed px-4 py-6 text-center text-xs leading-relaxed whitespace-pre-line transition ${
                isOver
                  ? "border-accent bg-accent-soft text-accent-strong"
                  : "border-line-strong text-muted"
              }`}
            >
              {isOver
                ? t("Drop it here")
                : filtersActive
                  ? t("No cards match the filters.")
                  : t("No cards yet.\nDrop one here or add below.")}
            </div>
          )}
        </div>
      </SortableContext>

      {!readOnly &&
        (composing ? (
          <form
            className="animate-pop-in px-3 pb-3"
            onSubmit={(event) => {
              event.preventDefault();
              void submitCard(false);
            }}
          >
            <textarea
              ref={cardRef}
              className="input resize-none shadow-card"
              rows={2}
              value={cardTitle}
              maxLength={180}
              placeholder={t("What needs to get done?")}
              aria-label={`${t("New card title in")} ${column.name}`}
              onChange={(event) => setCardTitle(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  void submitCard(event.metaKey || event.ctrlKey);
                }
                if (event.key === "Escape") {
                  setComposing(false);
                  setCardTitle("");
                }
              }}
            />
            <div className="mt-2 flex items-center gap-2">
              <button
                type="submit"
                className="btn btn-primary !px-3.5 !py-2"
                disabled={busy || !cardTitle.trim()}
              >
                {busy ? t("Adding…") : t("Add card")}
              </button>
              <button
                type="button"
                className="icon-btn"
                aria-label={t("Cancel new card")}
                onClick={() => {
                  setComposing(false);
                  setCardTitle("");
                }}
              >
                <X size={16} aria-hidden="true" />
              </button>
              <span className="ml-auto hidden text-[11px] text-muted xl:block">
                Enter ↵ · Esc
              </span>
            </div>
          </form>
        ) : (
          <button
            type="button"
            className="mx-3 mb-3 flex min-h-11 items-center gap-1.5 rounded-xl px-2.5 py-2 text-left text-sm font-semibold text-muted transition hover:bg-hover hover:text-ink"
            aria-label={`${t("Add card to")} ${column.name}`}
            onClick={() => setComposing(true)}
          >
            <Plus size={15} aria-hidden="true" /> {t("Add a card")}{" "}
          </button>
        ))}
    </section>
  );
}
