"use client";

import { useI18n } from "../../../shared/lib/i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  AUTOMATION_MAX_PER_BOARD,
  describeAutomation,
  type AutomationAction,
  type AutomationConditions,
  type AutomationInput,
  type AutomationRecord,
  type AutomationTrigger,
} from "@flowboard/shared";
import {
  AlertTriangle,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import { request } from "../../../shared/lib/board-api";
import Select from "../../../shared/ui/select";
import { useFocusTrap } from "../../../shared/lib/focus-trap";
import type { BoardLabel, BoardMember } from "../../../shared/lib/board-types";

interface ColumnOption {
  id: string;
  name: string;
}

type TriggerType = AutomationTrigger["type"];
type ActionType = AutomationAction["type"];

interface Draft {
  triggerType: TriggerType;
  triggerColumnId: string;
  conditionColumnId: string;
  conditionLabelId: string;
  actionType: ActionType;
  actionColumnId: string;
  actionPosition: "top" | "bottom";
  actionUserId: string;
  actionLabelId: string;
}

function draftFromRule(rule: AutomationRecord): Draft {
  return {
    triggerType: rule.trigger.type,
    triggerColumnId:
      rule.trigger.type === "card.entered_column" ? rule.trigger.columnId : "",
    conditionColumnId: rule.conditions.columnId ?? "",
    conditionLabelId: rule.conditions.labelId ?? "",
    actionType: rule.action.type,
    actionColumnId: rule.action.type === "move" ? rule.action.columnId : "",
    actionPosition:
      rule.action.type === "move" ? rule.action.position : "bottom",
    actionUserId: rule.action.type === "assign" ? rule.action.userId : "",
    actionLabelId: rule.action.type === "add_label" ? rule.action.labelId : "",
  };
}

function draftToInput(draft: Draft): AutomationInput | null {
  const trigger: AutomationTrigger | null =
    draft.triggerType === "card.entered_column"
      ? draft.triggerColumnId
        ? { type: "card.entered_column", columnId: draft.triggerColumnId }
        : null
      : { type: draft.triggerType };
  if (!trigger) return null;
  const conditions: AutomationConditions = {
    columnId: draft.conditionColumnId || null,
    labelId: draft.conditionLabelId || null,
  };
  let action: AutomationAction | null = null;
  if (draft.actionType === "move" && draft.actionColumnId)
    action = {
      type: "move",
      columnId: draft.actionColumnId,
      position: draft.actionPosition,
    };
  else if (draft.actionType === "assign" && draft.actionUserId)
    action = { type: "assign", userId: draft.actionUserId };
  else if (draft.actionType === "add_label" && draft.actionLabelId)
    action = { type: "add_label", labelId: draft.actionLabelId };
  else if (draft.actionType === "archive") action = { type: "archive" };
  if (!action) return null;
  return { trigger, conditions, action, enabled: true };
}

/** A move rule that can never change anything is a setup mistake. */
function draftWarning(
  draft: Draft,
  t: (text: string) => string,
): string | null {
  if (draft.actionType !== "move" || !draft.actionColumnId) return null;
  if (
    draft.triggerType === "card.entered_column" &&
    draft.triggerColumnId === draft.actionColumnId
  )
    return t(
      "The card is already in that column when this fires, so nothing would move.",
    );
  if (
    draft.triggerType !== "card.entered_column" &&
    draft.conditionColumnId &&
    draft.conditionColumnId === draft.actionColumnId
  )
    return t(
      "The condition already requires the card to be in the destination column, so nothing would move.",
    );
  return null;
}

function StepHeading({
  step,
  title,
  hint,
}: {
  step: number;
  title: string;
  hint?: string;
}) {
  return (
    <div className="flex items-baseline gap-2">
      <span
        aria-hidden="true"
        className="tnum grid h-5 w-5 shrink-0 translate-y-0.5 place-items-center rounded-full bg-accent-soft text-[11px] font-bold text-accent-strong"
      >
        {step}
      </span>
      <h3 className="text-sm font-bold text-ink">{title}</h3>
      {hint && <span className="text-xs text-muted">{hint}</span>}
    </div>
  );
}

/**
 * Automations panel (Phase 3f): rules as natural-language sentences,
 * a guided When / If / Then builder with the app's one Select, and
 * one-click examples when the board has no rules yet. Viewers read
 * the rules; only owner/editor controls render for them.
 */
export default function AutomationsPanel({
  boardId,
  boardName,
  open,
  readOnly,
  columns,
  labels,
  members,
  automations,
  onClose,
  onAutomationsChange,
  onToast,
}: {
  boardId: string | null;
  boardName: string;
  open: boolean;
  readOnly: boolean;
  columns: ColumnOption[];
  labels: BoardLabel[];
  members: BoardMember[];
  automations: AutomationRecord[];
  onClose: () => void;
  onAutomationsChange: (rules: AutomationRecord[]) => void;
  onToast: (message: string) => void;
}) {
  const { t, locale } = useI18n();
  const closeRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  useFocusTrap(panelRef, open);
  const [building, setBuilding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const names = useMemo(
    () => ({
      columns: new Map(columns.map((column) => [column.id, column.name])),
      labels: new Map(labels.map((label) => [label.id, label.name])),
      members: new Map(
        members.map((member) => [member.id, member.displayName]),
      ),
    }),
    [columns, labels, members],
  );

  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) {
      setBuilding(false);
      setEditingId(null);
      setDraft(null);
      setConfirmDeleteId(null);
      setError("");
    }
  }, [open]);

  if (!open || !boardId) return null;

  const emptyDraft = (): Draft => ({
    triggerType: "checklist.completed",
    triggerColumnId: columns[0]?.id ?? "",
    conditionColumnId: "",
    conditionLabelId: "",
    actionType: "move",
    actionColumnId: columns[1]?.id ?? columns[0]?.id ?? "",
    actionPosition: "bottom",
    actionUserId: members[0]?.id ?? "",
    actionLabelId: labels[0]?.id ?? "",
  });

  // One-click examples come as a round-trip pair where the flow is a
  // gate: completing moves forward, reopening moves back. Each
  // direction is its own ordinary rule, editable afterwards.
  const examples: Array<{ label: string; inputs: AutomationInput[] }> = [];
  if (columns.length >= 2) {
    const pair = (from: ColumnOption, to: ColumnOption) => ({
      label: `Checklist done in ${from.name} \u2192 ${to.name}, reopened \u2192 back`,
      inputs: [
        {
          trigger: { type: "checklist.completed" as const },
          conditions: { columnId: from.id, labelId: null },
          action: {
            type: "move" as const,
            columnId: to.id,
            position: "bottom" as const,
          },
          enabled: true,
        },
        {
          trigger: { type: "checklist.reopened" as const },
          conditions: { columnId: to.id, labelId: null },
          action: {
            type: "move" as const,
            columnId: from.id,
            position: "bottom" as const,
          },
          enabled: true,
        },
      ],
    });
    const from = columns[columns.length - 2] as ColumnOption;
    const to = columns[columns.length - 1] as ColumnOption;
    examples.push(pair(from, to));
    const first = columns[0] as ColumnOption;
    const second = columns[1] as ColumnOption;
    if (first.id !== from.id) examples.push(pair(first, second));
    if (labels[0])
      examples.push({
        label: `Card enters ${second.name} \u2192 add the ${labels[0].name} label`,
        inputs: [
          {
            trigger: {
              type: "card.entered_column" as const,
              columnId: second.id,
            },
            conditions: { columnId: null, labelId: null },
            action: { type: "add_label" as const, labelId: labels[0].id },
            enabled: true,
          },
        ],
      });
  }

  async function createRule(inputs: AutomationInput | AutomationInput[]) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const list = Array.isArray(inputs) ? inputs : [inputs];
      const created: AutomationRecord[] = [];
      for (const input of list)
        created.push(
          await request<AutomationRecord>(`/boards/${boardId}/automations`, {
            method: "POST",
            body: JSON.stringify(input),
          }),
        );
      onAutomationsChange([
        ...automations.filter(
          (rule) => !created.some((entry) => entry.id === rule.id),
        ),
        ...created,
      ]);
      setBuilding(false);
      setDraft(null);
      onToast(
        created.length > 1
          ? t("Automation rules created.")
          : t("Automation rule created."),
      );
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : t("Could not create the rule"),
      );
    } finally {
      setBusy(false);
    }
  }

  async function saveDraft() {
    if (!draft || busy) return;
    const input = draftToInput(draft);
    if (!input) return;
    if (!editingId) {
      await createRule(input);
      return;
    }
    setBusy(true);
    setError("");
    try {
      const updated = await request<AutomationRecord>(
        `/boards/${boardId}/automations/${editingId}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            trigger: input.trigger,
            conditions: input.conditions,
            action: input.action,
            enabled: true,
          }),
        },
      );
      onAutomationsChange(
        automations.map((rule) => (rule.id === updated.id ? updated : rule)),
      );
      setEditingId(null);
      setDraft(null);
      onToast(t("Automation rule updated."));
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : t("Could not save the rule"),
      );
    } finally {
      setBusy(false);
    }
  }

  async function toggleRule(rule: AutomationRecord) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const updated = await request<AutomationRecord>(
        `/boards/${boardId}/automations/${rule.id}`,
        {
          method: "PATCH",
          body: JSON.stringify({ enabled: !rule.enabled }),
        },
      );
      onAutomationsChange(
        automations.map((entry) => (entry.id === updated.id ? updated : entry)),
      );
      onToast(
        updated.enabled
          ? t("Automation rule switched on.")
          : t("Automation rule switched off."),
      );
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : t(
              "Could not switch the rule. Its column, label or person may be gone.",
            ),
      );
    } finally {
      setBusy(false);
    }
  }

  async function deleteRule(rule: AutomationRecord) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await request(`/boards/${boardId}/automations/${rule.id}`, {
        method: "DELETE",
      });
      onAutomationsChange(automations.filter((entry) => entry.id !== rule.id));
      setConfirmDeleteId(null);
      if (editingId === rule.id) {
        setEditingId(null);
        setDraft(null);
      }
      onToast(t("Automation rule deleted."));
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : t("Could not delete the rule"),
      );
    } finally {
      setBusy(false);
    }
  }

  const draftInput = draft ? draftToInput(draft) : null;
  const warning = draft ? draftWarning(draft, t) : null;
  const atCap = automations.length >= AUTOMATION_MAX_PER_BOARD;

  const builder = draft && (
    <form
      className="animate-pop-in grid gap-4 rounded-2xl border border-line bg-surface p-4"
      aria-label={
        editingId ? t("Edit automation rule") : t("New automation rule")
      }
      onSubmit={(event) => {
        event.preventDefault();
        void saveDraft();
      }}
    >
      <div className="grid gap-2">
        <StepHeading step={1} title={t("When…")} />
        <label className="field-label">
          {t("Trigger")}{" "}
          <Select
            wrapperClassName="w-full"
            value={draft.triggerType}
            onChange={(event) =>
              setDraft({
                ...draft,
                triggerType: event.target.value as TriggerType,
              })
            }
          >
            <option value="checklist.completed">
              {t("A checklist is completed")}{" "}
            </option>
            <option value="checklist.reopened">
              {t("A checklist is reopened")}
            </option>
            <option value="card.entered_column">
              {t("A card enters a column")}
            </option>
            <option value="card.due_soon">
              {t("A card is due within 24 hours")}
            </option>
            <option value="card.due_overdue">
              {t("A card becomes overdue")}
            </option>
          </Select>
        </label>
        {draft.triggerType === "card.entered_column" && (
          <label className="field-label">
            {t("Column it enters")}{" "}
            <Select
              wrapperClassName="w-full"
              value={draft.triggerColumnId}
              onChange={(event) =>
                setDraft({ ...draft, triggerColumnId: event.target.value })
              }
            >
              <option value="">{t("Choose a column…")}</option>
              {columns.map((column) => (
                <option key={column.id} value={column.id}>
                  {column.name}
                </option>
              ))}
            </Select>
          </label>
        )}
      </div>

      <div className="grid gap-2">
        <StepHeading step={2} title={t("If…")} hint="optional conditions" />
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="field-label">
            {t("It is in column")}{" "}
            <Select
              wrapperClassName="w-full"
              value={draft.conditionColumnId}
              onChange={(event) =>
                setDraft({ ...draft, conditionColumnId: event.target.value })
              }
            >
              <option value="">{t("Any column")}</option>
              {columns.map((column) => (
                <option key={column.id} value={column.id}>
                  {column.name}
                </option>
              ))}
            </Select>
          </label>
          <label className="field-label">
            {t("It has label")}{" "}
            <Select
              wrapperClassName="w-full"
              value={draft.conditionLabelId}
              onChange={(event) =>
                setDraft({ ...draft, conditionLabelId: event.target.value })
              }
            >
              <option value="">{t("Any label")}</option>
              {labels.map((label) => (
                <option key={label.id} value={label.id}>
                  {label.name}
                </option>
              ))}
            </Select>
          </label>
        </div>
      </div>

      <div className="grid gap-2">
        <StepHeading step={3} title={t("Then…")} />
        <label className="field-label">
          {t("Action")}{" "}
          <Select
            wrapperClassName="w-full"
            value={draft.actionType}
            onChange={(event) =>
              setDraft({
                ...draft,
                actionType: event.target.value as ActionType,
              })
            }
          >
            <option value="move">{t("Move the card")}</option>
            <option value="assign">{t("Assign a person")}</option>
            <option value="add_label">{t("Add a label")}</option>
            <option value="archive">{t("Archive the card")}</option>
          </Select>
        </label>
        {draft.actionType === "move" && (
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="field-label">
              {t("To column")}{" "}
              <Select
                wrapperClassName="w-full"
                value={draft.actionColumnId}
                onChange={(event) =>
                  setDraft({ ...draft, actionColumnId: event.target.value })
                }
              >
                <option value="">{t("Choose a column…")}</option>
                {columns.map((column) => (
                  <option key={column.id} value={column.id}>
                    {column.name}
                  </option>
                ))}
              </Select>
            </label>
            <label className="field-label">
              {t("Position")}{" "}
              <Select
                wrapperClassName="w-full"
                value={draft.actionPosition}
                onChange={(event) =>
                  setDraft({
                    ...draft,
                    actionPosition: event.target.value as "top" | "bottom",
                  })
                }
              >
                <option value="bottom">{t("Bottom of the column")}</option>
                <option value="top">{t("Top of the column")}</option>
              </Select>
            </label>
          </div>
        )}
        {draft.actionType === "assign" && (
          <label className="field-label">
            {t("Assign to")}{" "}
            <Select
              wrapperClassName="w-full"
              value={draft.actionUserId}
              onChange={(event) =>
                setDraft({ ...draft, actionUserId: event.target.value })
              }
            >
              <option value="">{t("Choose a person…")}</option>
              {members.map((member) => (
                <option key={member.id} value={member.id}>
                  {member.displayName}
                </option>
              ))}
            </Select>
          </label>
        )}
        {draft.actionType === "add_label" && (
          <label className="field-label">
            {t("Label to add")}{" "}
            <Select
              wrapperClassName="w-full"
              value={draft.actionLabelId}
              onChange={(event) =>
                setDraft({ ...draft, actionLabelId: event.target.value })
              }
            >
              <option value="">{t("Choose a label…")}</option>
              {labels.map((label) => (
                <option key={label.id} value={label.id}>
                  {label.name}
                </option>
              ))}
            </Select>
          </label>
        )}
      </div>

      {draftInput && (
        <p className="flex items-start gap-2 rounded-xl bg-accent-soft px-3 py-2.5 text-sm leading-relaxed font-medium text-accent-strong">
          <Zap size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
          <span>{describeAutomation(draftInput, names, locale)}</span>
        </p>
      )}
      {warning && (
        <p
          className="flex items-start gap-2 text-sm leading-relaxed text-danger"
          role="alert"
        >
          <AlertTriangle
            size={15}
            className="mt-0.5 shrink-0"
            aria-hidden="true"
          />
          <span>{warning}</span>
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          type="submit"
          className="btn btn-primary flex-1"
          disabled={busy || !draftInput || Boolean(warning)}
        >
          {editingId ? t("Save rule") : t("Create rule")}
        </button>
        <button
          type="button"
          className="btn btn-soft"
          disabled={busy}
          onClick={() => {
            setBuilding(false);
            setEditingId(null);
            setDraft(null);
            setError("");
          }}
        >
          {t("Cancel")}{" "}
        </button>
      </div>
    </form>
  );

  return (
    <div className="fixed inset-0 z-[var(--z-drawer)]" role="presentation">
      <button
        type="button"
        aria-label={t("Close automations panel")}
        className="animate-fade-in absolute inset-0 cursor-default bg-[rgb(10_18_14/0.45)] backdrop-blur-[2px]"
        onClick={onClose}
      />
      <aside
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={`${t("Automations on")} ${boardName}`}
        className="animate-drawer-in absolute inset-y-0 right-0 flex w-full flex-col border-l border-line bg-raised shadow-pop sm:w-[28rem]"
      >
        <header className="flex items-start justify-between gap-4 border-b border-line px-5 py-4">
          <div className="min-w-0">
            <p className="eyebrow">{t("AUTOMATIONS")}</p>
            <h2 className="font-display mt-0.5 truncate text-lg leading-tight font-bold tracking-[-0.02em] text-ink">
              {boardName}
            </h2>
            <p className="mt-0.5 text-xs leading-relaxed text-muted">
              {t(
                "When this happens, do that — rules run on the server and every effect is explained, never silent.",
              )}{" "}
            </p>
          </div>
          <button
            ref={closeRef}
            type="button"
            className="icon-btn shrink-0"
            aria-label={t("Close automations")}
            onClick={onClose}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </header>

        <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-5 py-5">
          {error && (
            <p className="mb-4 text-sm font-medium text-danger" role="alert">
              {error}
            </p>
          )}
          {readOnly && (
            <p className="mb-4 rounded-xl bg-muted-surface px-3 py-2.5 text-sm leading-relaxed text-muted ring-1 ring-line">
              {t(
                "You can see this board&rsquo;s rules. Owners and editors can create or change them.",
              )}{" "}
            </p>
          )}

          {automations.length === 0 && !building && (
            <div className="animate-pop-in grid place-items-center px-2 py-8 text-center">
              <span className="mb-4 grid h-12 w-12 place-items-center rounded-2xl bg-accent-soft text-accent">
                <Sparkles size={22} aria-hidden="true" />
              </span>
              <p className="font-display text-base font-bold text-ink">
                {t("No automation rules yet")}{" "}
              </p>
              <p className="mt-1 max-w-72 text-sm leading-relaxed text-muted">
                {t(
                  "Let the board do the repetitive moves. Start from an example, or build your own rule step by step.",
                )}{" "}
              </p>
              {!readOnly && examples.length > 0 && (
                <div className="mt-5 grid w-full gap-2 text-left">
                  {examples.map((example) => (
                    <button
                      key={example.label}
                      type="button"
                      className="btn btn-soft w-full justify-start !px-3.5 text-left"
                      disabled={busy}
                      onClick={() => void createRule(example.inputs)}
                    >
                      <Zap
                        size={14}
                        className="shrink-0 text-accent"
                        aria-hidden="true"
                      />
                      <span className="min-w-0">{example.label}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {automations.length > 0 && (
            <ul className="grid gap-2.5" aria-label={t("Automation rules")}>
              {automations.map((rule) => (
                <li
                  key={rule.id}
                  className={`rounded-2xl border p-3.5 transition ${
                    rule.enabled
                      ? "border-line bg-surface"
                      : "border-line bg-muted-surface/60"
                  }`}
                >
                  <div className="flex items-start gap-2.5">
                    <span
                      className={`mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-lg ${
                        rule.enabled
                          ? "bg-accent-soft text-accent-strong"
                          : "bg-muted-surface text-muted ring-1 ring-line"
                      }`}
                    >
                      <Zap size={14} aria-hidden="true" />
                    </span>
                    <p
                      className={`min-w-0 flex-1 text-sm leading-relaxed font-medium ${
                        rule.enabled ? "text-ink" : "text-muted"
                      }`}
                    >
                      {describeAutomation(rule, names, locale)}
                    </p>
                    {!readOnly && (
                      <button
                        type="button"
                        role="switch"
                        aria-checked={rule.enabled}
                        aria-label={`${rule.enabled ? t("Switch off") : t("Switch on")} ${t("rule")}: ${describeAutomation(rule, names, locale)}`}
                        disabled={busy}
                        onClick={() => void toggleRule(rule)}
                        className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${
                          rule.enabled ? "bg-accent" : "bg-line-strong"
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${
                            rule.enabled ? "left-[1.375rem]" : "left-0.5"
                          }`}
                        />
                      </button>
                    )}
                  </div>
                  {rule.disabledReason && (
                    <p className="mt-2.5 flex items-start gap-2 rounded-xl bg-danger-soft px-3 py-2 text-[13px] leading-relaxed font-medium text-danger">
                      <AlertTriangle
                        size={14}
                        className="mt-0.5 shrink-0"
                        aria-hidden="true"
                      />
                      <span>
                        {t("Switched off automatically.")} {rule.disabledReason}
                      </span>
                    </p>
                  )}
                  {!readOnly &&
                    (confirmDeleteId === rule.id ? (
                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-ink">
                          {t("Delete this rule?")}{" "}
                        </span>
                        <button
                          type="button"
                          className="btn btn-danger !min-h-9 !px-3 text-sm"
                          disabled={busy}
                          onClick={() => void deleteRule(rule)}
                        >
                          {t("Delete")}{" "}
                        </button>
                        <button
                          type="button"
                          className="btn btn-soft !min-h-9 !px-3 text-sm"
                          disabled={busy}
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          {t("Keep it")}{" "}
                        </button>
                      </div>
                    ) : (
                      <div className="mt-2.5 flex gap-1.5 pl-9">
                        <button
                          type="button"
                          className="btn btn-soft !min-h-8 !px-2.5 text-[13px]"
                          disabled={busy}
                          onClick={() => {
                            setEditingId(rule.id);
                            setBuilding(false);
                            setDraft(draftFromRule(rule));
                            setError("");
                          }}
                        >
                          <Pencil size={13} aria-hidden="true" />{" "}
                          {t("Edit")}{" "}
                        </button>
                        <button
                          type="button"
                          className="btn btn-soft !min-h-8 !px-2.5 text-[13px] hover:!bg-danger-soft hover:!text-danger"
                          disabled={busy}
                          onClick={() => setConfirmDeleteId(rule.id)}
                        >
                          <Trash2 size={13} aria-hidden="true" />{" "}
                          {t("Delete")}{" "}
                        </button>
                        <span className="ml-auto self-center text-xs font-semibold text-muted">
                          {rule.enabled ? t("On") : t("Off")}
                        </span>
                      </div>
                    ))}
                  {editingId === rule.id && (
                    <div className="mt-3">{builder}</div>
                  )}
                </li>
              ))}
            </ul>
          )}

          {!readOnly && !draft && (
            <div className="mt-4">
              <button
                type="button"
                className="btn btn-primary w-full"
                disabled={busy || atCap}
                onClick={() => {
                  setBuilding(true);
                  setEditingId(null);
                  setDraft(emptyDraft());
                  setError("");
                }}
              >
                <Plus size={15} aria-hidden="true" /> {t("New rule")}{" "}
              </button>
              {atCap && (
                <p className="mt-2 text-center text-xs text-muted">
                  {t("This board has the maximum of")}{" "}
                  {AUTOMATION_MAX_PER_BOARD}{" "}
                  {t("rules. Delete one to add another.")}{" "}
                </p>
              )}
            </div>
          )}
          {!readOnly && building && draft && (
            <div className="mt-4">{builder}</div>
          )}
        </div>
      </aside>
    </div>
  );
}
