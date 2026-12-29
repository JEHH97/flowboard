"use client";

import { useI18n } from "../../../shared/lib/i18n";
import { useEffect, useRef, useState } from "react";
import { Plus, X } from "lucide-react";

/**
 * The framed "ghost column" at the end of the board. It keeps the exact
 * width of a real column, so adding one feels like the board grows a new
 * frame instead of a form appearing from nowhere.
 */
export default function GhostColumn({
  onCreate,
}: {
  onCreate: (name: string) => Promise<void>;
}) {
  const { t } = useI18n();
  const [composing, setComposing] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (composing) inputRef.current?.focus();
  }, [composing]);

  async function submit(keepOpen: boolean) {
    const trimmed = name.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      await onCreate(trimmed);
      setName("");
      if (!keepOpen) setComposing(false);
      else inputRef.current?.focus();
    } catch {
      // The parent already toasted the error; keep the draft for retry.
    } finally {
      setBusy(false);
    }
  }

  if (!composing)
    return (
      <button
        type="button"
        onClick={() => setComposing(true)}
        aria-label={t("Add a new column")}
        className="group grid h-28 w-[19rem] shrink-0 place-items-center rounded-2xl border-2 border-dashed border-line-strong bg-surface/40 text-sm font-semibold text-muted transition duration-300 hover:-translate-y-0.5 hover:border-accent hover:bg-accent-soft/50 hover:text-accent-strong"
      >
        <span className="flex items-center gap-2">
          <span className="grid h-7 w-7 place-items-center rounded-full bg-surface ring-1 ring-line transition group-hover:scale-110 group-hover:ring-accent">
            <Plus size={15} aria-hidden="true" />
          </span>
          {t("Add column")}{" "}
        </span>
      </button>
    );

  return (
    <form
      className="animate-column-in w-[19rem] shrink-0 rounded-2xl border border-accent/50 bg-muted-surface/80 p-3 shadow-card"
      onSubmit={(event) => {
        event.preventDefault();
        void submit(false);
      }}
    >
      <label className="field-label">
        {t("Column name")}{" "}
        <input
          ref={inputRef}
          className="input"
          value={name}
          maxLength={80}
          placeholder="e.g. In review"
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              setComposing(false);
              setName("");
            }
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              void submit(true);
            }
          }}
        />
      </label>
      <div className="mt-3 flex items-center gap-2">
        <button
          type="submit"
          className="btn btn-primary !px-3.5 !py-2"
          disabled={busy || !name.trim()}
        >
          {busy ? t("Adding…") : t("Add column")}
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label={t("Cancel new column")}
          onClick={() => {
            setComposing(false);
            setName("");
          }}
        >
          <X size={16} aria-hidden="true" />
        </button>
        <span className="ml-auto text-[11px] text-muted">Enter ↵ · Esc</span>
      </div>
    </form>
  );
}
