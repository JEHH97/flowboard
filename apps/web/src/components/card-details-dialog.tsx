"use client";

import { useEffect, useRef, useState } from "react";
import { Trash2, X } from "lucide-react";
import { toDateInputValue, type ActivityEntry } from "@flowboard/shared";
import { ActivityFeedBody, useActivityFeed } from "./board/activity-panel";
import Select from "./board/select";

export type BoardMember = {
  id: string;
  email: string;
  displayName: string;
  role: string;
};

export type BoardLabel = {
  id: string;
  name: string;
  color: string;
};

export type EditableCard = {
  id: string;
  version?: number;
  title: string;
  description?: string | null;
  assigneeId?: string | null;
  labels: string[];
  dueDate?: string | null;
};

type CardChanges = {
  title: string;
  description: string;
  assigneeId: string | null;
  labels: string[];
  dueDate: string | null;
};

export default function CardDetailsDialog({
  card,
  boardId,
  liveActivity,
  members,
  labels,
  open,
  readOnly,
  saving,
  error,
  onClose,
  onSave,
  onCreateLabel,
  onDelete,
}: {
  card: EditableCard | null;
  boardId: string | null;
  liveActivity: ActivityEntry[];
  members: BoardMember[];
  labels: BoardLabel[];
  open: boolean;
  readOnly: boolean;
  saving: boolean;
  error: string;
  onClose: () => void;
  onSave: (changes: CardChanges) => Promise<void>;
  onCreateLabel: (name: string, color: string) => Promise<void>;
  onDelete?: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [assigneeId, setAssigneeId] = useState("");
  const [selectedLabels, setSelectedLabels] = useState<string[]>([]);
  const [dueDate, setDueDate] = useState("");
  const [newLabel, setNewLabel] = useState("");
  const [newColor, setNewColor] = useState("#7aa58a");
  const [creatingLabel, setCreatingLabel] = useState(false);
  const [labelError, setLabelError] = useState("");
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      titleRef.current?.focus();
    }
    if (!open && dialog.open) dialog.close();
  }, [open]);

  const cardId = card?.id;
  const activityFeed = useActivityFeed(boardId, cardId, liveActivity, open);
  useEffect(() => {
    setDirty(false);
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
        error instanceof Error ? error.message : "Could not create label",
      );
    } finally {
      setCreatingLabel(false);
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
    });
  }

  function trapTabKey(event: React.KeyboardEvent<HTMLDialogElement>) {
    if (event.key !== "Tab") return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const focusable = Array.from(
      dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((element) => element.offsetParent !== null);
    const first = focusable[0];
    const last = focusable.at(-1);
    if (!first || !last) return;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  return (
    <dialog
      className="dialog-shell m-auto"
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
      <header className="flex items-start justify-between gap-4 px-6 pt-6">
        <div>
          <p className="eyebrow">CARD DETAILS</p>
          <h2
            id="card-details-title"
            className="font-display text-[1.25rem] leading-tight font-bold tracking-[-0.025em] text-ink"
          >
            {readOnly ? "View card" : "Edit card"}
          </h2>
        </div>
        <button
          className="icon-btn"
          type="button"
          aria-label="Close card details"
          onClick={onClose}
        >
          <X size={18} aria-hidden="true" />
        </button>
      </header>
      <p className="sr-only" id="card-details-description">
        Edit the card title, description, assignee, labels, and due date.
      </p>
      <form
        className="grid gap-4 px-6 pb-6"
        onSubmit={(event) => void submit(event)}
      >
        <label className="field-label">
          Title
          <input
            className="input"
            ref={titleRef}
            autoFocus
            aria-label="Card title"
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
        <label className="field-label">
          Description
          <textarea
            className="input resize-y"
            aria-label="Card description"
            value={description}
            onChange={(event) => {
              setDirty(true);
              setDescription(event.target.value);
            }}
            maxLength={4000}
            rows={3}
            disabled={readOnly || saving}
          />
        </label>
        <label className="field-label">
          Assignee
          <Select
            wrapperClassName="w-full"
            aria-label="Assignee"
            value={assigneeId}
            onChange={(event) => {
              setDirty(true);
              setAssigneeId(event.target.value);
            }}
            disabled={readOnly || saving}
          >
            <option value="">Unassigned</option>
            {members.map((member) => (
              <option key={member.id} value={member.id}>
                {member.displayName} · {member.role}
              </option>
            ))}
          </Select>
        </label>
        <fieldset className="field-label" disabled={readOnly || saving}>
          <legend>Labels</legend>
          <div className="flex flex-wrap gap-2">
            {labels.map((label) => (
              <label
                className="flex cursor-pointer items-center gap-1.5"
                key={label.id}
              >
                <input
                  type="checkbox"
                  checked={selectedLabels.includes(label.name)}
                  onChange={() => toggleLabel(label.name)}
                />
                <span
                  className="label-chip"
                  style={
                    { "--label-color": label.color } as React.CSSProperties
                  }
                >
                  {label.name}
                </span>
              </label>
            ))}
            {labels.length === 0 && (
              <span className="text-sm text-muted">No labels yet</span>
            )}
          </div>
          {!readOnly && (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <label className="sr-only" htmlFor="new-label-name">
                New label name
              </label>
              <input
                id="new-label-name"
                className="input !w-auto flex-1"
                value={newLabel}
                onChange={(event) => setNewLabel(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void createLabel();
                  }
                }}
                placeholder="Create a label"
                maxLength={32}
              />
              <label className="sr-only" htmlFor="new-label-color">
                New label color
              </label>
              <input
                id="new-label-color"
                type="color"
                aria-label="New label color"
                value={newColor}
                onChange={(event) => setNewColor(event.target.value)}
              />
              <button
                className="btn btn-soft"
                type="button"
                disabled={!newLabel.trim() || creatingLabel}
                onClick={() => void createLabel()}
              >
                {creatingLabel ? "Adding…" : "Create label"}
              </button>
            </div>
          )}
        </fieldset>
        {labelError && (
          <p
            className="rounded-xl bg-danger-soft px-3.5 py-2.5 text-sm font-medium text-danger"
            role="alert"
          >
            {labelError}
          </p>
        )}
        <label className="field-label">
          Due date
          <input
            aria-label="Due date"
            className="input"
            type="date"
            value={dueDate}
            onChange={(event) => {
              setDirty(true);
              setDueDate(event.target.value);
            }}
            disabled={readOnly || saving}
          />
        </label>
        {error && (
          <p
            className="rounded-xl bg-danger-soft px-3.5 py-2.5 text-sm font-medium text-danger"
            role="alert"
          >
            {error}
          </p>
        )}
        <section
          aria-label="Card activity"
          className="border-t border-line pt-4"
        >
          <h3 className="eyebrow mb-3">Activity</h3>
          <div className="scrollbar-thin max-h-40 overflow-y-auto pr-1">
            <ActivityFeedBody feed={activityFeed} filtered compact />
          </div>
        </section>
        <footer className="sticky bottom-0 -mx-6 flex items-center gap-2 border-t border-line bg-raised px-6 py-3">
          {!readOnly && onDelete && (
            <button
              className="btn mr-auto text-danger hover:bg-danger-soft"
              type="button"
              onClick={onDelete}
            >
              <Trash2 size={14} aria-hidden="true" /> Delete card
            </button>
          )}
          <button className="btn btn-soft" type="button" onClick={onClose}>
            Close
          </button>
          {!readOnly && (
            <button
              className="btn btn-primary"
              type="submit"
              disabled={saving || !title.trim()}
            >
              {saving ? "Saving…" : "Save changes"}
            </button>
          )}
        </footer>
      </form>
    </dialog>
  );
}
