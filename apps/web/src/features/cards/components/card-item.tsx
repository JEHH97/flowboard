"use client";

import { useI18n } from "../../../shared/lib/i18n";
import { useEffect, useRef, useState } from "react";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  AlignLeft,
  Archive,
  CalendarDays,
  CheckCircle2,
  ListChecks,
  MessageSquare,
  MoreHorizontal,
  Pencil,
} from "lucide-react";
import Avatar from "../../../shared/ui/avatar";
import { Portal, useAnchoredMenu } from "../../../shared/ui/overlay";
import type {
  BoardLabel,
  BoardMember,
  Card,
} from "../../../shared/lib/board-types";

export function dueState(
  dueDate: string,
  locale: "en" | "es" = "en",
): {
  label: string;
  tone: "overdue" | "today" | "soon" | "later";
} {
  const due = new Date(dueDate);
  const startOfDay = (date: Date) =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round(
    (startOfDay(due) - startOfDay(new Date())) / 86400000,
  );
  const es = locale === "es";
  const formatted = due.toLocaleDateString(es ? "es-MX" : "en-US", {
    month: "short",
    day: "numeric",
  });
  if (days < 0)
    return {
      label: `${es ? "Vencida" : "Overdue"} · ${formatted}`,
      tone: "overdue",
    };
  if (days === 0)
    return { label: es ? "Vence hoy" : "Due today", tone: "today" };
  if (days === 1)
    return { label: es ? "Vence mañana" : "Due tomorrow", tone: "soon" };
  return { label: `${es ? "Vence" : "Due"} ${formatted}`, tone: "later" };
}

const DUE_TONES = {
  overdue: "bg-danger-soft text-danger",
  today: "bg-warning-soft text-warning",
  soon: "bg-accent-soft text-accent-strong",
  later: "bg-muted-surface text-muted",
} as const;

export function CardFace({
  card,
  labels,
  members,
  overlay = false,
}: {
  card: Card;
  labels: BoardLabel[];
  members: BoardMember[];
  overlay?: boolean;
}) {
  const { t, locale } = useI18n();
  const assignee = members.find((member) => member.id === card.assigneeId);
  const due = card.dueDate ? dueState(card.dueDate, locale) : null;
  const commentCount = card.commentCount ?? 0;
  const checklistDone = card.checklistDone ?? 0;
  const checklistTotal = card.checklistTotal ?? 0;
  const checklistComplete =
    checklistTotal > 0 && checklistDone === checklistTotal;
  return (
    <div
      className={`group/card relative rounded-xl border border-line bg-raised p-3.5 shadow-card transition duration-200 hover:-translate-y-px hover:border-line-strong hover:shadow-pop ${
        overlay ? "rotate-2 scale-[1.02] shadow-pop" : ""
      }`}
    >
      {card.labels.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-1.5">
          {card.labels.map((label) => (
            <span
              key={label}
              className="label-chip"
              style={
                {
                  "--label-color":
                    labels.find((item) => item.name === label)?.color ??
                    "#7aa58a",
                } as React.CSSProperties
              }
            >
              {label}
            </span>
          ))}
        </div>
      )}
      <p className="text-[0.9375rem] leading-[1.4] font-[550] tracking-[-0.01em] break-words text-ink">
        {card.title}
      </p>
      {(card.description ||
        (card.priority && card.priority !== "none") ||
        card.startDate ||
        due ||
        assignee ||
        commentCount > 0 ||
        checklistTotal > 0 ||
        (card.attachmentCount ?? 0) > 0 ||
        (card.openBlockerCount ?? 0) > 0) && (
        <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1.5">
          {card.description && (
            <span
              className="inline-flex items-center gap-1 text-xs text-muted"
              title={t("Has a description")}
            >
              <AlignLeft size={13} aria-hidden="true" />
              <span className="sr-only">{t("Has a description")}</span>
            </span>
          )}
          {checklistTotal > 0 && (
            <span
              className={`tnum inline-flex items-center gap-1 text-xs font-medium ${
                checklistComplete ? "text-accent-strong" : "text-muted"
              }`}
              title={`${t("Checklist:")} ${checklistDone} of ${checklistTotal} done`}
            >
              {checklistComplete ? (
                <CheckCircle2 size={13} aria-hidden="true" />
              ) : (
                <ListChecks size={13} aria-hidden="true" />
              )}
              {checklistDone}/{checklistTotal}
              <span className="sr-only">{t("checklist items done")}</span>
            </span>
          )}
          {commentCount > 0 && (
            <span
              className="tnum inline-flex items-center gap-1 text-xs font-medium text-muted"
              title={`${commentCount} ${t("comments")}`}
            >
              <MessageSquare size={13} aria-hidden="true" />
              {commentCount}
              <span className="sr-only">
                {t("comment")}
                {commentCount === 1 ? "" : "s"}
              </span>
            </span>
          )}
          {(card.openBlockerCount ?? 0) > 0 && (
            <span className="rounded-full bg-danger-soft px-2 py-0.5 text-[11px] font-bold text-danger">
              {t("Blocked")} {card.openBlockerCount}
            </span>
          )}
          {(card.attachmentCount ?? 0) > 0 && (
            <span
              className="text-xs text-muted"
              title={`${card.attachmentCount} ${t("attachments")}`}
            >
              📎 {card.attachmentCount}
            </span>
          )}
          {card.priority && card.priority !== "none" && (
            <span
              className={`rounded-full px-2 py-0.5 text-[11px] font-bold capitalize ${card.priority === "urgent" ? "bg-danger-soft text-danger" : card.priority === "high" ? "bg-warning-soft text-warning" : "bg-muted-surface text-muted"}`}
            >
              {t(card.priority)}
            </span>
          )}
          {card.startDate && (
            <span
              className="inline-flex items-center gap-1 text-xs text-muted"
              title={`${t("Starts")} ${new Date(card.startDate).toLocaleDateString()}`}
            >
              <CalendarDays size={12} aria-hidden="true" />
              {new Date(card.startDate).toLocaleDateString(
                locale === "es" ? "es-MX" : "en-US",
                {
                  month: "short",
                  day: "numeric",
                },
              )}
            </span>
          )}
          {due && (
            <span
              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap ${DUE_TONES[due.tone]}`}
            >
              <CalendarDays size={12} aria-hidden="true" />
              {due.label}
            </span>
          )}
          {assignee && (
            <span className="ml-auto shrink-0">
              <Avatar
                name={assignee.displayName}
                seed={assignee.id}
                size="sm"
                title={`${t("Assigned to")} ${assignee.displayName}`}
              />
            </span>
          )}
        </div>
      )}
      {checklistTotal > 0 && (
        <div
          className="mt-2.5 h-[3px] overflow-hidden rounded-full bg-muted-surface"
          role="progressbar"
          aria-label={`${t("Checklist progress:")} ${checklistDone} ${t("of")} ${checklistTotal} ${t("done")}`}
          aria-valuemin={0}
          aria-valuemax={checklistTotal}
          aria-valuenow={checklistDone}
        >
          <div
            className="h-full rounded-full bg-accent transition-[width] duration-500 ease-out"
            style={{
              width: `${Math.round((checklistDone / checklistTotal) * 100)}%`,
            }}
          />
        </div>
      )}
    </div>
  );
}

export default function CardItem({
  card,
  columnId,
  labels,
  members,
  readOnly,
  dragDisabled,
  isNew,
  isLeaving,
  onOpen,
  onArchive,
}: {
  card: Card;
  columnId: string;
  labels: BoardLabel[];
  members: BoardMember[];
  readOnly: boolean;
  dragDisabled?: boolean;
  isNew?: boolean;
  isLeaving?: boolean;
  onOpen: (card: Card) => void;
  onArchive: (card: Card) => void;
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
    id: card.id,
    data: { type: "card", card, columnId },
    disabled: readOnly || dragDisabled,
  });
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const articleRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!isNew) return;
    articleRef.current?.scrollIntoView({
      block: "nearest",
      inline: "nearest",
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "auto"
        : "smooth",
    });
  }, [isNew]);
  // Portal + fixed positioning: the column body scrolls and clips,
  // and the card's transform would trap an in-place menu's z-index
  // under neighbouring cards.
  const menuStyle = useAnchoredMenu(menuOpen, menuButtonRef, {
    width: 176,
    align: "right",
    placement: "below",
    estimatedHeight: 120,
    onEscape: () => setMenuOpen(false),
  });

  return (
    <article
      ref={(node) => {
        articleRef.current = node;
        setNodeRef(node);
      }}
      data-new-card={isNew || undefined}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
      }}
      className={`group relative touch-manipulation ${isDragging ? "opacity-35" : ""} ${
        isNew ? "animate-card-in rounded-2xl ring-2 ring-accent/60" : ""
      } ${isLeaving ? "pointer-events-none opacity-0 transition-opacity duration-200" : ""}`}
      aria-label={`${t("Open card:")} ${card.title}`}
      {...attributes}
      {...listeners}
      onClick={() => onOpen(card)}
      onKeyDown={(event) => {
        // Delegate to dnd-kit's keyboard activator (Space) first; Enter
        // opens the card. Spreading listeners and then overriding
        // onKeyDown used to kill keyboard dragging entirely.
        listeners?.onKeyDown?.(event);
        if (
          event.key === "Enter" &&
          event.currentTarget === event.target &&
          !event.defaultPrevented
        )
          onOpen(card);
      }}
    >
      <CardFace card={card} labels={labels} members={members} />
      {!readOnly && (
        <button
          type="button"
          ref={menuButtonRef}
          aria-label={`${t("Card options for")} ${card.title}`}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          className="icon-btn absolute top-2 right-2 h-7 w-7 bg-raised opacity-0 shadow-card transition group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-70"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            setMenuOpen((value) => !value);
          }}
        >
          <MoreHorizontal size={14} aria-hidden="true" />
        </button>
      )}
      {menuOpen && (
        <Portal>
          <button
            type="button"
            aria-hidden="true"
            tabIndex={-1}
            className="fixed inset-0 z-[var(--z-menu-backdrop)] cursor-default"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              setMenuOpen(false);
            }}
          />
          <div
            role="menu"
            aria-label={`${t("Actions for")} ${card.title}`}
            className="animate-pop-in scrollbar-thin fixed z-[var(--z-menu)] overflow-y-auto rounded-xl border border-line bg-raised p-1.5 shadow-pop"
            style={menuStyle}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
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
                onOpen(card);
              }}
            >
              <Pencil size={14} aria-hidden="true" /> {t("Open card")}{" "}
            </button>
            <button
              type="button"
              role="menuitem"
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm text-ink-soft transition hover:bg-hover"
              onClick={() => {
                setMenuOpen(false);
                onArchive(card);
              }}
            >
              <Archive size={14} aria-hidden="true" /> {t("Archive card")}{" "}
            </button>
          </div>
        </Portal>
      )}
    </article>
  );
}
