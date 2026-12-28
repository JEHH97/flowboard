"use client";

import type { ActivityEntry } from "@flowboard/shared";
import {
  ActivityFeedBody,
  useActivityFeed,
} from "../../activity/components/activity-panel";
import Select from "../../../shared/ui/select";
import Markdown from "../../../shared/ui/markdown";
import { useI18n } from "../../../shared/lib/i18n";
import type { BoardLabel, BoardMember } from "../../../shared/lib/board-types";

/**
 * The card dialog's sections, split out of the dialog shell so each
 * one owns its markup: Description (body + metadata), Comments
 * (card-comments.tsx) and Activity (the per-card history).
 */

export function CardDescriptionSection({
  description,
  assigneeId,
  selectedLabels,
  dueDate,
  startDate,
  priority,
  members,
  labels,
  readOnly,
  saving,
  newLabel,
  newColor,
  creatingLabel,
  labelError,
  onDescriptionChange,
  onAssigneeChange,
  onToggleLabel,
  onDueDateChange,
  onStartDateChange,
  onPriorityChange,
  onNewLabelChange,
  onNewColorChange,
  onCreateLabel,
}: {
  description: string;
  assigneeId: string;
  selectedLabels: string[];
  dueDate: string;
  startDate: string;
  priority: string;
  members: BoardMember[];
  labels: BoardLabel[];
  readOnly: boolean;
  saving: boolean;
  newLabel: string;
  newColor: string;
  creatingLabel: boolean;
  labelError: string;
  onDescriptionChange: (value: string) => void;
  onAssigneeChange: (value: string) => void;
  onToggleLabel: (labelName: string) => void;
  onDueDateChange: (value: string) => void;
  onStartDateChange: (value: string) => void;
  onPriorityChange: (value: string) => void;
  onNewLabelChange: (value: string) => void;
  onNewColorChange: (value: string) => void;
  onCreateLabel: () => void;
}) {
  const { t } = useI18n();
  return (
    <section aria-label={t("Description")} className="grid gap-4">
      <h3 className="eyebrow">{t("Description")}</h3>
      <label className="field-label">
        <span className="sr-only">{t("Description")}</span>
        <textarea
          className="input resize-y"
          aria-label={t("Card description")}
          placeholder={
            readOnly ? t("No description.") : t("Add a description…")
          }
          value={description}
          onChange={(event) => onDescriptionChange(event.target.value)}
          maxLength={4000}
          rows={4}
          disabled={readOnly || saving}
        />
      </label>
      {description.trim() && (
        <div
          className="rounded-xl bg-muted-surface/60 p-3"
          aria-label={t("Description preview")}
        >
          <Markdown text={description} />
        </div>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="field-label">
          {t("Assignee")}
          <Select
            wrapperClassName="w-full"
            aria-label={t("Assignee")}
            value={assigneeId}
            onChange={(event) => onAssigneeChange(event.target.value)}
            disabled={readOnly || saving}
          >
            <option value="">{t("Unassigned")}</option>
            {members.map((member) => (
              <option key={member.id} value={member.id}>
                {member.displayName} · {member.role}
              </option>
            ))}
          </Select>
        </label>
        <label className="field-label">
          {t("Priority")}
          <Select
            wrapperClassName="w-full"
            aria-label={t("Priority")}
            value={priority}
            onChange={(event) => onPriorityChange(event.target.value)}
            disabled={readOnly || saving}
          >
            <option value="none">{t("None")}</option>
            <option value="low">{t("Low")}</option>
            <option value="medium">{t("Medium")}</option>
            <option value="high">{t("High")}</option>
            <option value="urgent">{t("Urgent")}</option>
          </Select>
        </label>
        <label className="field-label">
          {t("Start date")}
          <input
            aria-label={t("Start date")}
            className="input"
            type="date"
            value={startDate}
            max={dueDate || undefined}
            onChange={(event) => onStartDateChange(event.target.value)}
            disabled={readOnly || saving}
          />
        </label>
        <label className="field-label">
          {t("Due date")}
          <input
            aria-label={t("Due date")}
            className="input"
            type="date"
            value={dueDate}
            onChange={(event) => onDueDateChange(event.target.value)}
            disabled={readOnly || saving}
          />
        </label>
      </div>
      <fieldset className="field-label" disabled={readOnly || saving}>
        <legend>{t("Labels")}</legend>
        <div className="flex flex-wrap gap-2">
          {labels.map((label) => (
            <label
              className="flex cursor-pointer items-center gap-1.5"
              key={label.id}
            >
              <input
                type="checkbox"
                checked={selectedLabels.includes(label.name)}
                onChange={() => onToggleLabel(label.name)}
              />
              <span
                className="label-chip"
                style={{ "--label-color": label.color } as React.CSSProperties}
              >
                {label.name}
              </span>
            </label>
          ))}
          {labels.length === 0 && (
            <span className="text-sm text-muted">{t("No labels yet")}</span>
          )}
        </div>
        {!readOnly && (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <label className="sr-only" htmlFor="new-label-name">
              {t("New label name")}{" "}
            </label>
            <input
              id="new-label-name"
              className="input !w-auto min-w-40 flex-1"
              value={newLabel}
              onChange={(event) => onNewLabelChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  onCreateLabel();
                }
              }}
              placeholder={t("Create a label")}
              maxLength={32}
            />
            <label className="sr-only" htmlFor="new-label-color">
              {t("New label color")}{" "}
            </label>
            <input
              id="new-label-color"
              className="color-input"
              type="color"
              aria-label={t("New label color")}
              value={newColor}
              onChange={(event) => onNewColorChange(event.target.value)}
            />
            <button
              className="btn btn-soft"
              type="button"
              disabled={!newLabel.trim() || creatingLabel}
              onClick={onCreateLabel}
            >
              {creatingLabel ? t("Adding…") : t("Create label")}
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
    </section>
  );
}

export function CardActivitySection({
  boardId,
  cardId,
  liveActivity,
  open,
}: {
  boardId: string | null;
  cardId: string | undefined;
  liveActivity: ActivityEntry[];
  open: boolean;
}) {
  const { t } = useI18n();
  const feed = useActivityFeed(boardId, cardId, liveActivity, open);
  return (
    <section
      aria-label={t("Card activity")}
      className="border-t border-line pt-5"
    >
      <h3 className="eyebrow mb-3">{t("Activity")}</h3>
      <div className="scrollbar-thin max-h-48 overflow-y-auto pr-1">
        <ActivityFeedBody feed={feed} filtered compact />
      </div>
    </section>
  );
}
