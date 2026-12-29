"use client";

import { useI18n } from "../lib/i18n";
import { CheckCircle2, X } from "lucide-react";
import type { Toast } from "../lib/board-types";

export default function Toasts({
  toasts,
  onDismiss,
}: {
  toasts: Toast[];
  onDismiss: (id: number) => void;
}) {
  const { t } = useI18n();
  return (
    <div
      className="pointer-events-none fixed right-4 bottom-[calc(1rem+env(safe-area-inset-bottom))] z-[var(--z-toast)] flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2"
      aria-live="polite"
    >
      {toasts.map((toast) => (
        <div
          key={toast.id}
          role="status"
          className="animate-toast-in pointer-events-auto flex items-center gap-3 rounded-2xl border border-line bg-raised px-4 py-3 shadow-pop"
        >
          <CheckCircle2
            size={18}
            className="shrink-0 text-accent"
            aria-hidden="true"
          />
          <p className="min-w-0 flex-1 text-sm font-medium break-words text-ink">
            {toast.message}
          </p>
          {toast.actionLabel && toast.onAction && (
            <button
              type="button"
              className="min-h-10 shrink-0 rounded-lg px-3 py-1 text-sm font-bold text-accent transition hover:bg-accent-soft"
              onClick={() => {
                toast.onAction?.();
                onDismiss(toast.id);
              }}
            >
              {toast.actionLabel}
            </button>
          )}
          <button
            type="button"
            className="icon-btn h-7 w-7 shrink-0"
            aria-label={t("Dismiss notification")}
            onClick={() => onDismiss(toast.id)}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      ))}
    </div>
  );
}

export function BoardSkeleton() {
  const { t } = useI18n();
  return (
    <div className="flex min-h-dvh bg-bg" aria-label={t("Loading your board")}>
      <div className="hidden w-64 shrink-0 border-r border-line bg-surface p-5 md:block">
        <div className="skeleton h-9 w-36" />
        <div className="skeleton mt-10 h-4 w-24" />
        <div className="skeleton mt-4 h-10 w-full" />
        <div className="skeleton mt-2 h-10 w-full" />
      </div>
      <div className="min-w-0 flex-1 p-5 sm:p-8">
        <div className="skeleton h-4 w-40" />
        <div className="skeleton mt-3 h-10 w-72 max-w-full" />
        <div className="mt-8 flex gap-4 overflow-hidden">
          {[0, 1, 2].map((column) => (
            <div key={column} className="w-[19rem] shrink-0">
              <div className="skeleton h-6 w-32" />
              <div className="skeleton mt-4 h-28 w-full" />
              <div className="skeleton mt-3 h-24 w-full" />
              <div className="skeleton mt-3 h-28 w-full" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
