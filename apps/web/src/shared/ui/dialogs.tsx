"use client";

import { useI18n } from "../lib/i18n";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";

export function Dialog({
  open,
  title,
  eyebrow,
  wide = false,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  eyebrow?: string;
  /** Gallery-sized dialog (New board templates); same shell, more room. */
  wide?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  if (!open) return null;
  return (
    <dialog
      ref={ref}
      className={`dialog-shell m-auto${wide ? " dialog-shell-wide" : ""}`}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[calc(100dvh-2rem)] flex-col">
        <header className="flex shrink-0 items-start justify-between gap-4 px-6 pt-6 pb-4">
          <div>
            {eyebrow && <p className="eyebrow mb-1">{eyebrow}</p>}
            <h2 className="font-display text-[1.25rem] leading-tight font-bold tracking-[-0.025em] text-ink">
              {title}
            </h2>
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label={`${t("Close")} ${title}`}
            onClick={onClose}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </header>
        <div className="scrollbar-thin min-h-0 overflow-y-auto px-6 pb-6">
          {children}
        </div>
      </div>
    </dialog>
  );
}

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel,
  tone = "danger",
  onCancel,
  onConfirm,
}: {
  open: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  /** Archiving is reversible, so its confirmation is not danger-red. */
  tone?: "danger" | "primary";
  onCancel: () => void;
  onConfirm: () => void | Promise<void>;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (open) {
      setBusy(false);
      setError("");
    }
  }, [open]);
  return (
    <Dialog
      open={open}
      title={title}
      eyebrow={t("Are you sure?")}
      onClose={onCancel}
    >
      <p className="text-sm leading-relaxed text-muted">{message}</p>
      {error && (
        <p role="alert" className="mt-4 text-sm font-medium text-danger">
          {error}
        </p>
      )}
      <div className="mt-6 flex justify-end gap-2">
        <button
          type="button"
          className="btn btn-soft"
          autoFocus
          disabled={busy}
          onClick={onCancel}
        >
          {t("Cancel")}{" "}
        </button>
        <button
          type="button"
          className={tone === "primary" ? "btn btn-primary" : "btn btn-danger"}
          disabled={busy}
          onClick={async () => {
            if (busy) return;
            setBusy(true);
            setError("");
            try {
              await onConfirm();
            } catch (err) {
              setError(
                err instanceof Error ? err.message : t("Something went wrong"),
              );
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? t("Working…") : confirmLabel}
        </button>
      </div>
    </Dialog>
  );
}

export function TextDialog({
  open,
  title,
  label,
  initialValue = "",
  submitLabel,
  placeholder,
  onCancel,
  onSubmit,
}: {
  open: boolean;
  title: string;
  label: string;
  initialValue?: string;
  submitLabel: string;
  placeholder?: string;
  onCancel: () => void;
  onSubmit: (value: string) => Promise<void> | void;
}) {
  const { t } = useI18n();
  const [value, setValue] = useState(initialValue);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (open) {
      setValue(initialValue);
      setError("");
    }
  }, [open, initialValue]);
  return (
    <Dialog open={open} title={title} onClose={onCancel}>
      <form
        className="grid gap-4"
        onSubmit={async (event) => {
          event.preventDefault();
          if (!value.trim() || busy) return;
          setBusy(true);
          setError("");
          try {
            await onSubmit(value.trim());
          } catch (err) {
            setError(
              err instanceof Error ? err.message : t("Something went wrong"),
            );
          } finally {
            setBusy(false);
          }
        }}
      >
        <label className="field-label">
          {label}
          <input
            className="input"
            value={value}
            autoFocus
            maxLength={100}
            placeholder={placeholder}
            onChange={(event) => setValue(event.target.value)}
          />
        </label>
        {error && (
          <p role="alert" className="text-sm font-medium text-danger">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn btn-soft" onClick={onCancel}>
            {t("Cancel")}{" "}
          </button>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={busy || !value.trim()}
          >
            {busy ? t("Saving…") : submitLabel}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
