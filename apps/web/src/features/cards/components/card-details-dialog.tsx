"use client";

import { useEffect, useRef, useState } from "react";
import { Archive, LayoutTemplate, X } from "lucide-react";
import {
  toDateInputValue,
  type ActivityEntry,
  type AutomationEffect,
  type ChecklistState,
} from "@flowboard/shared";
import { request } from "../../../shared/lib/board-api";
import { useI18n } from "../../../shared/lib/i18n";
import {
  CardChecklistSection,
  type LiveChecklistEvent,
} from "../../checklists";
import { CardCommentsSection, type LiveCommentEvent } from "../../comments";
import {
  CardActivitySection,
  CardDescriptionSection,
} from "./card-dialog-sections";
import CardLinks from "./card-links";
import CardButtons from "./card-buttons";
import { CardRichSections } from "../../rich-cards";
import type {
  BoardLabel,
  BoardMember,
  Card,
  Column,
  CustomField,
} from "../../../shared/lib/board-types";

export type { BoardLabel, BoardMember };

export type EditableCard = {
  id: string;
  version?: number;
  title: string;
  description?: string | null;
  assigneeId?: string | null;
  labels: string[];
  dueDate?: string | null;
  startDate?: string | null;
  priority?: "none" | "low" | "medium" | "high" | "urgent";
  commentCount?: number;
  checklistDone?: number;
  checklistTotal?: number;
};

type CardChanges = {
  title: string;
  description: string;
  assigneeId: string | null;
  labels: string[];
  dueDate: string | null;
  startDate: string | null;
  priority: "none" | "low" | "medium" | "high" | "urgent";
};

/**
 * Card dialog shell: title + save footer around four sections —
 * Description, Checklist, Comments and Activity. Card fields and the
 * checklist are read-only for viewers, but the comment composer
 * stays open to every member.
 */
export default function CardDetailsDialog({
  card,
  boardId,
  boardRole,
  currentUser,
  liveActivity,
  liveComments,
  liveChecklists,
  members,
  labels,
  open,
  readOnly,
  saving,
  error,
  onClose,
  onSave,
  onCreateLabel,
  onArchive,
  onCommentCount,
  onChecklistProgress,
  onAutomations,
  columns = [],
  customFields = [],
  onRichChanged,
}: {
  card: EditableCard | null;
  boardId: string | null;
  boardRole: string;
  currentUser: { id: string; displayName: string } | null;
  liveActivity: ActivityEntry[];
  liveComments: LiveCommentEvent[];
  liveChecklists: LiveChecklistEvent[];
  members: BoardMember[];
  labels: BoardLabel[];
  open: boolean;
  readOnly: boolean;
  saving: boolean;
  error: string;
  onClose: () => void;
  onSave: (changes: CardChanges) => Promise<void>;
  onCreateLabel: (name: string, color: string) => Promise<void>;
  onArchive?: () => void;
  onCommentCount: (cardId: string, count: number) => void;
  onChecklistProgress: (cardId: string, done: number, total: number) => void;
  onAutomations?: (effects: AutomationEffect[]) => void;
  columns?: Column[];
  customFields?: CustomField[];
  onRichChanged?: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [assigneeId, setAssigneeId] = useState("");
  const [selectedLabels, setSelectedLabels] = useState<string[]>([]);
  const [dueDate, setDueDate] = useState("");
  const [startDate, setStartDate] = useState("");
  const [priority, setPriority] = useState("none");
  const [newLabel, setNewLabel] = useState("");
  const [newColor, setNewColor] = useState("#7aa58a");
  const [creatingLabel, setCreatingLabel] = useState(false);
  const [labelError, setLabelError] = useState("");
  const [dirty, setDirty] = useState(false);
  const [templateStatus, setTemplateStatus] = useState<
    "idle" | "saving" | "saved" | "error"
  >("idle");
  const { t } = useI18n();

  const scrollBeforeOpen = useRef(0);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      // Opening the detail must never move the board: remember the
      // page scroll, focus without scrolling, and restore if the
      // browser still jumps (native dialog focus behaviour).
      scrollBeforeOpen.current = window.scrollY;
      dialog.showModal();
      titleRef.current?.focus({ preventScroll: true });
      if (window.scrollY !== scrollBeforeOpen.current)
        window.scrollTo({ top: scrollBeforeOpen.current, behavior: "instant" });
    }
    if (!open && dialog.open) {
      dialog.close();
      if (window.scrollY !== scrollBeforeOpen.current)
        window.scrollTo({ top: scrollBeforeOpen.current, behavior: "instant" });
    }
  }, [open]);

  const cardId = card?.id;
  useEffect(() => {
    setDirty(false);
    setTemplateStatus("idle");
  }, [cardId]);
  useEffect(() => {
    if (!card || dirty) return;
    // Follow realtime updates while the form is pristine; once the user
    // edits, their draft wins locally and the version check on save
    // protects against overwriting someone else's change.
    setTitle(card.title);
    setDescription(card.description ?? "");
    setAssigneeId(card.assigneeId ?? "");
    setSelectedLabels(card.labels);
    setDueDate(toDateInputValue(card.dueDate));
    setStartDate(toDateInputValue(card.startDate));
    setPriority(card.priority ?? "none");
    setLabelError("");
  }, [card, dirty]);

  if (!card) return null;

  function toggleLabel(labelName: string) {
    setDirty(true);
    setSelectedLabels((current) =>
      current.includes(labelName)
        ? current.filter((value) => value !== labelName)
        : [...current, labelName],
    );
  }

  async function createLabel() {
    if (!newLabel.trim()) return;
    setCreatingLabel(true);
    try {
      await onCreateLabel(newLabel.trim(), newColor);
      setSelectedLabels((current) =>
        current.includes(newLabel.trim())
          ? current
          : [...current, newLabel.trim()],
      );
      setNewLabel("");
      setLabelError("");
    } catch (error) {
      setLabelError(
        error instanceof Error ? error.message : t("Could not create label"),
      );
    } finally {
      setCreatingLabel(false);
    }
  }

  async function saveAsTemplate() {
    if (!boardId || !card || readOnly || templateStatus === "saving") return;
    const cardTitle = title.trim().slice(0, 180);
    if (!cardTitle) return;
    setTemplateStatus("saving");
    try {
      const checklist = await request<ChecklistState>(
        `/boards/${boardId}/cards/${card.id}/checklist`,
      );
      await request("/templates", {
        method: "POST",
        body: JSON.stringify({
          scope: "private",
          payload: {
            format: "flowboard-template/v1",
            kind: "card",
            name: cardTitle.slice(0, 100),
            description: "",
            card: {
              title: cardTitle,
              description: description.trim().slice(0, 4000),
              labels: selectedLabels
                .map((label) => label.trim().slice(0, 32))
                .filter(Boolean)
                .slice(0, 12),
              priority,
              checklist: checklist.items
                .map((item) => item.title.trim().slice(0, 200))
                .filter(Boolean)
                .slice(0, 100),
            },
          },
        }),
      });
      setTemplateStatus("saved");
    } catch {
      setTemplateStatus("error");
    }
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await onSave({
      title: title.trim(),
      description: description.trim(),
      assigneeId: assigneeId || null,
      labels: selectedLabels,
      // End of the chosen day in the viewer's timezone, so "due today"
      // does not flip to overdue in the local evening.
      dueDate: dueDate
        ? new Date(`${dueDate}T23:59:59.999`).toISOString()
        : null,
      startDate: startDate
        ? new Date(`${startDate}T00:00:00.000`).toISOString()
        : null,
      priority: priority as CardChanges["priority"],
    });
  }

  function trapTabKey(event: React.KeyboardEvent<HTMLDialogElement>) {
    if (event.key !== "Tab") return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const focusable = Array.from(
      dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((element) => element.offsetParent !== null);
    const first = focusable[0];
    const last = focusable.at(-1);
    if (!first || !last) return;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus({ preventScroll: true });
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus({ preventScroll: true });
    }
  }

  return (
    <dialog
      className="dialog-shell card-dialog-shell m-auto flex max-h-[calc(100dvh-1rem)] flex-col"
      ref={dialogRef}
      aria-labelledby="card-details-title"
      aria-describedby="card-details-description"
      onKeyDown={trapTabKey}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <header className="flex shrink-0 items-start justify-between gap-4 px-5 pt-6 pb-4 sm:px-6">
        <div>
          <p className="eyebrow">{t("CARD DETAILS")}</p>
          <h2
            id="card-details-title"
            className="font-display text-[1.25rem] leading-tight font-bold tracking-[-0.025em] text-ink"
          >
            {readOnly ? t("View card") : t("Edit card")}
          </h2>
        </div>
        <button
          className="icon-btn"
          type="button"
          aria-label={t("Close card details")}
          onClick={onClose}
        >
          <X size={18} aria-hidden="true" />
        </button>
      </header>
      <p className="sr-only" id="card-details-description">
        {t("Card description, checklist, comments and activity.")}{" "}
        {readOnly
          ? t(
              "Card fields and the checklist are read-only for viewers, but you can comment.",
            )
          : t(
              "Edit the card title, description, checklist, assignee, labels, and due date, or join the comments.",
            )}
      </p>
      <form
        className="flex min-h-0 flex-1 flex-col"
        onSubmit={(event) => void submit(event)}
      >
        <div className="scrollbar-thin grid min-h-0 flex-1 gap-5 overflow-y-auto px-5 pt-1 pb-6 sm:px-6">
          <label className="field-label">
            {t("Title")}{" "}
            <input
              className="input"
              ref={titleRef}
              aria-label={t("Card title")}
              value={title}
              onChange={(event) => {
                setDirty(true);
                setTitle(event.target.value);
              }}
              maxLength={180}
              required
              disabled={readOnly || saving}
            />
          </label>
          <CardDescriptionSection
            description={description}
            assigneeId={assigneeId}
            selectedLabels={selectedLabels}
            dueDate={dueDate}
            startDate={startDate}
            priority={priority}
            members={members}
            labels={labels}
            readOnly={readOnly}
            saving={saving}
            newLabel={newLabel}
            newColor={newColor}
            creatingLabel={creatingLabel}
            labelError={labelError}
            onDescriptionChange={(value) => {
              setDirty(true);
              setDescription(value);
            }}
            onAssigneeChange={(value) => {
              setDirty(true);
              setAssigneeId(value);
            }}
            onToggleLabel={toggleLabel}
            onDueDateChange={(value) => {
              setDirty(true);
              setDueDate(value);
            }}
            onStartDateChange={(value) => {
              setDirty(true);
              setStartDate(value);
            }}
            onPriorityChange={(value) => {
              setDirty(true);
              setPriority(value);
            }}
            onNewLabelChange={setNewLabel}
            onNewColorChange={setNewColor}
            onCreateLabel={() => void createLabel()}
          />
          {error && (
            <p
              className="rounded-xl bg-danger-soft px-3.5 py-2.5 text-sm font-medium text-danger"
              role="alert"
            >
              {error}
            </p>
          )}
          <CardChecklistSection
            key={card.id}
            boardId={boardId}
            cardId={card.id}
            readOnly={readOnly}
            liveEvents={liveChecklists}
            enabled={open}
            onProgress={onChecklistProgress}
            onAutomations={onAutomations}
          />
          {boardId && card && (
            <CardButtons
              boardId={boardId}
              cardId={card.id}
              readOnly={readOnly}
            />
          )}
          {boardId && card && (
            <CardLinks boardId={boardId} cardId={card.id} readOnly={readOnly} />
          )}
          {boardId && card && (
            <CardRichSections
              boardId={boardId}
              card={card as Card}
              columns={columns}
              customFields={customFields}
              readOnly={readOnly}
              onChanged={onRichChanged}
            />
          )}
          <CardCommentsSection
            boardId={boardId}
            cardId={card.id}
            members={members}
            currentUser={currentUser}
            boardRole={boardRole}
            liveEvents={liveComments}
            enabled={open}
            onCommentCount={onCommentCount}
          />
          <CardActivitySection
            boardId={boardId}
            cardId={cardId}
            liveActivity={liveActivity}
            open={open}
          />
          {(templateStatus === "saved" || templateStatus === "error") && (
            <p
              className={
                templateStatus === "saved"
                  ? "text-sm font-medium text-accent-strong"
                  : "text-sm font-medium text-danger"
              }
              role={templateStatus === "saved" ? "status" : "alert"}
            >
              {templateStatus === "saved"
                ? t("Template saved")
                : t("Could not save template")}
            </p>
          )}
        </div>
        <footer className="flex shrink-0 items-center gap-1.5 border-t border-line bg-raised px-5 py-3 sm:gap-2 sm:px-6">
          {!readOnly && onArchive && (
            <button
              className="btn btn-soft mr-auto shrink-0 px-2.5 sm:px-4"
              type="button"
              aria-label={t("Archive card")}
              onClick={onArchive}
            >
              <Archive size={14} aria-hidden="true" />
              <span className="hidden sm:inline">{t("Archive card")}</span>
            </button>
          )}
          {!readOnly && boardId && (
            <button
              className="btn btn-soft shrink-0 px-2.5 sm:px-4"
              type="button"
              aria-label={t("Save as template")}
              disabled={templateStatus === "saving" || !title.trim()}
              onClick={() => void saveAsTemplate()}
            >
              <LayoutTemplate size={14} aria-hidden="true" />
              <span className="hidden sm:inline">
                {templateStatus === "saving"
                  ? t("Saving…")
                  : templateStatus === "saved"
                    ? t("Template saved")
                    : t("Save as template")}
              </span>
            </button>
          )}
          <button
            className="btn btn-soft ml-auto shrink-0 px-3 sm:px-4"
            type="button"
            onClick={onClose}
          >
            {t("Close")}{" "}
          </button>
          {!readOnly && (
            <button
              className="btn btn-primary shrink-0 px-3 sm:px-4"
              type="submit"
              disabled={saving || !title.trim()}
            >
              {saving ? (
                t("Saving…")
              ) : (
                <>
                  <span className="sm:hidden">{t("Save")}</span>
                  <span className="hidden sm:inline">{t("Save changes")}</span>
                </>
              )}
            </button>
          )}
        </footer>
      </form>
    </dialog>
  );
}
