"use client";

import { useI18n } from "../../../shared/lib/i18n";
import { useEffect, useRef, useState } from "react";
import {
  BOARD_TEMPLATES,
  type BoardTemplate,
  type BoardTemplateId,
} from "@flowboard/shared";
import {
  Bug,
  Check,
  Columns3,
  Plus,
  Rocket,
  Sparkles,
  SquareDashed,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { Dialog } from "../../../shared/ui/dialogs";

export interface NewBoardInput {
  name: string;
  templateId?: BoardTemplateId;
  includeSampleCards?: boolean;
}

type Selection = BoardTemplateId | "blank";

const TEMPLATE_ICONS: Record<BoardTemplateId, LucideIcon> = {
  "software-sprint": Zap,
  "simple-kanban": Columns3,
  "bug-triage": Bug,
  "product-launch": Rocket,
  personal: Sparkles,
  "content-calendar": Sparkles,
  "hiring-pipeline": Columns3,
  "employee-onboarding": Check,
  "support-tickets": Bug,
  "sales-pipeline": Rocket,
  "event-planning": Sparkles,
  retrospective: Check,
  "roadmap-now-next-later": Columns3,
};

/**
 * Miniature of the board a template will seed: one lane per column with
 * a bar per sample card (hidden when samples are toggled off, so the
 * preview always shows exactly what will be created). Decorative — the
 * card's text carries the same information for assistive technology.
 */
function TemplatePreview({
  template,
  includeSampleCards,
}: {
  template: BoardTemplate;
  includeSampleCards: boolean;
}) {
  return (
    <span aria-hidden="true" className="template-preview">
      {template.columns.map((entry) => {
        const column = typeof entry === "string" ? entry : entry.name;
        const samples = includeSampleCards
          ? template.sampleCards.filter((card) => card.column === column)
          : [];
        return (
          <span key={column} className="template-lane">
            <span className="template-lane-name">{column}</span>
            {samples.map((card) => (
              <span key={card.title} className="template-sample" />
            ))}
          </span>
        );
      })}
    </span>
  );
}

function BlankPreview() {
  return (
    <span aria-hidden="true" className="template-preview">
      <span className="template-lane template-lane-blank">
        <Plus size={14} />
      </span>
    </span>
  );
}

/**
 * Phase 3e New board gallery. Blank is the first, default choice and
 * behaves exactly like board creation always did; each template card
 * previews its columns, labels and sample cards before anything is
 * created. The suggested name is prefilled but never overwrites a name
 * the person typed themselves.
 */
export default function NewBoardDialog({
  open,
  onCancel,
  onSubmit,
}: {
  open: boolean;
  onCancel: () => void;
  onSubmit: (input: NewBoardInput) => Promise<void>;
}) {
  const { t } = useI18n();
  const [selection, setSelection] = useState<Selection>("blank");
  const [name, setName] = useState("");
  const [includeSampleCards, setIncludeSampleCards] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // The last suggestion we prefilled, so switching templates updates an
  // untouched suggestion but never a hand-typed name.
  const suggestionRef = useRef("");
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    if (!open) return;
    setSelection("blank");
    setName("");
    setIncludeSampleCards(true);
    setBusy(false);
    setError("");
    suggestionRef.current = "";
  }, [open]);

  const options: Selection[] = [
    "blank",
    ...BOARD_TEMPLATES.map((template) => template.id),
  ];
  const selectedTemplate =
    selection === "blank"
      ? null
      : (BOARD_TEMPLATES.find((template) => template.id === selection) ?? null);

  const choose = (next: Selection, focus = false) => {
    setSelection(next);
    setError("");
    const template =
      next === "blank"
        ? null
        : BOARD_TEMPLATES.find((entry) => entry.id === next);
    if (name === "" || name === suggestionRef.current) {
      const suggested = template ? t(template.suggestedBoardName) : "";
      setName(suggested);
      suggestionRef.current = suggested;
    }
    if (focus)
      optionRefs.current[options.indexOf(next)]?.focus({ preventScroll: true });
  };

  const onGalleryKeyDown = (event: React.KeyboardEvent) => {
    const current = options.indexOf(selection);
    const columns =
      window.innerWidth >= 1024 ? 3 : window.innerWidth >= 480 ? 2 : 1;
    let next: number | null = null;
    if (event.key === "ArrowRight") next = current + 1;
    else if (event.key === "ArrowLeft") next = current - 1;
    else if (event.key === "ArrowDown") next = current + columns;
    else if (event.key === "ArrowUp") next = current - columns;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = options.length - 1;
    if (next === null) return;
    event.preventDefault();
    const bounded = Math.max(0, Math.min(options.length - 1, next));
    const target = options[bounded];
    if (target) choose(target, true);
  };

  const summary = selectedTemplate
    ? `${selectedTemplate.columns.length} columns · ${selectedTemplate.labels.length} labels${
        includeSampleCards
          ? ` · ${selectedTemplate.sampleCards.length} sample cards`
          : " · no sample cards"
      }`
    : t("An empty board — add your own columns");

  return (
    <Dialog
      open={open}
      title={t("Create a board")}
      eyebrow={t("New board")}
      wide
      onClose={onCancel}
    >
      <form
        className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5"
        onSubmit={async (event) => {
          event.preventDefault();
          if (!name.trim() || busy) return;
          setBusy(true);
          setError("");
          try {
            await onSubmit({
              name: name.trim(),
              ...(selectedTemplate
                ? {
                    templateId: selectedTemplate.id,
                    includeSampleCards,
                  }
                : {}),
            });
          } catch (err) {
            setError(
              err instanceof Error ? err.message : t("Could not create board"),
            );
            setBusy(false);
          }
        }}
      >
        <div
          role="radiogroup"
          aria-label={t("Board template")}
          className="order-2 grid min-w-0 grid-cols-1 gap-3 min-[480px]:grid-cols-2 sm:order-none lg:grid-cols-3"
          onKeyDown={onGalleryKeyDown}
        >
          <button
            ref={(node) => {
              optionRefs.current[0] = node;
            }}
            type="button"
            role="radio"
            aria-checked={selection === "blank"}
            tabIndex={selection === "blank" ? 0 : -1}
            className="template-card"
            data-selected={selection === "blank"}
            onClick={() => choose("blank")}
          >
            <span className="template-card-head">
              <span className="template-icon">
                <SquareDashed size={16} aria-hidden="true" />
              </span>
              <span className="template-card-name">{t("Blank board")}</span>
              {selection === "blank" && (
                <Check
                  size={15}
                  className="template-check"
                  aria-hidden="true"
                />
              )}
            </span>
            <span className="template-card-desc">
              {t("Start from nothing and shape the columns yourself.")}{" "}
            </span>
            <BlankPreview />
            <span className="template-card-meta">{t("No columns yet")}</span>
          </button>
          {BOARD_TEMPLATES.map((template, index) => {
            const Icon = TEMPLATE_ICONS[template.id];
            const selected = selection === template.id;
            return (
              <button
                key={template.id}
                ref={(node) => {
                  optionRefs.current[index + 1] = node;
                }}
                type="button"
                role="radio"
                aria-checked={selected}
                tabIndex={selected ? 0 : -1}
                className="template-card"
                data-selected={selected}
                onClick={() => choose(template.id)}
              >
                <span className="template-card-head">
                  <span
                    className="template-icon"
                    style={
                      {
                        "--template-accent": template.accent,
                      } as React.CSSProperties
                    }
                  >
                    <Icon size={16} aria-hidden="true" />
                  </span>
                  <span className="template-card-name">{t(template.name)}</span>
                  {selected && (
                    <Check
                      size={15}
                      className="template-check"
                      aria-hidden="true"
                    />
                  )}
                </span>
                <span className="template-card-desc">
                  {t(template.description)}
                </span>
                <TemplatePreview
                  template={template}
                  includeSampleCards={includeSampleCards}
                />
                <span className="template-labels" aria-hidden="true">
                  {template.labels.map((label) => (
                    <span key={label.name} className="template-label">
                      <span
                        className="template-label-dot"
                        style={{ background: label.color }}
                      />
                      {label.name}
                    </span>
                  ))}
                </span>
                <span className="template-card-meta tnum">
                  {template.columns.length} {t("columns ·")}{" "}
                  {template.labels.length} {t("labels")}{" "}
                  {includeSampleCards
                    ? ` · ${template.sampleCards.length} sample cards`
                    : ""}
                </span>
              </button>
            );
          })}
        </div>

        <div className="order-1 grid gap-4 sm:order-none sm:grid-cols-[1fr_auto] sm:items-end">
          <label className="field-label">
            {t("Board name")}{" "}
            <input
              className="input"
              value={name}
              autoFocus
              maxLength={100}
              placeholder="e.g. Website relaunch"
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <div className="flex items-center gap-3 pb-1">
            <button
              type="button"
              role="switch"
              aria-checked={includeSampleCards}
              aria-label={t("Include sample cards")}
              className="switch"
              data-on={includeSampleCards}
              disabled={!selectedTemplate}
              onClick={() => setIncludeSampleCards((value) => !value)}
            >
              <span className="switch-knob" aria-hidden="true" />
            </button>
            <span className="text-sm font-medium text-ink-soft">
              {t("Sample cards")}{" "}
              <span className="block text-xs font-normal text-muted">
                {selectedTemplate
                  ? t("Example work you can edit or archive")
                  : t("Templates include examples")}
              </span>
            </span>
          </div>
        </div>

        {error && (
          <p role="alert" className="text-sm font-medium text-danger">
            {error}
          </p>
        )}
        <div className="order-3 sticky bottom-0 z-10 -mx-1 flex sm:order-none flex-wrap items-center justify-between gap-3 bg-surface/95 px-1 py-3 backdrop-blur">
          <p className="tnum text-xs text-muted" aria-live="polite">
            {summary}
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              className="btn btn-soft"
              disabled={busy}
              onClick={onCancel}
            >
              {t("Cancel")}{" "}
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={busy || !name.trim()}
            >
              {busy ? t("Creating…") : t("Create board")}
            </button>
          </div>
        </div>
      </form>
    </Dialog>
  );
}
