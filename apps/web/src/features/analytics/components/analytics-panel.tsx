"use client";
import { useEffect, useMemo, useState } from "react";
import { X } from "lucide-react";
import { request } from "../../../shared/lib/board-api";
import type { Board, BoardMember } from "../../../shared/lib/board-types";
import { useI18n } from "../../../shared/lib/i18n";

type Activity = { action: string; createdAt: string };

function Bars({
  title,
  rows,
}: {
  title: string;
  rows: Array<[string, number]>;
}) {
  const max = Math.max(1, ...rows.map(([, n]) => n));
  return (
    <section>
      <h3 className="mb-2 text-sm font-bold">{title}</h3>
      <div className="grid gap-1.5">
        {rows.length === 0 ? (
          <p className="text-sm text-muted">—</p>
        ) : (
          rows.map(([name, count]) => (
            <div
              key={name}
              className="grid grid-cols-[minmax(90px,160px)_1fr_2rem] items-center gap-2 text-sm"
            >
              <span className="truncate">{name}</span>
              <span className="h-2.5 overflow-hidden rounded-full bg-muted-surface">
                <span
                  className="block h-full rounded-full bg-accent"
                  style={{ width: `${(count / max) * 100}%` }}
                />
              </span>
              <span className="text-right font-semibold">{count}</span>
            </div>
          ))
        )}
      </div>
    </section>
  );
}

export default function AnalyticsPanel({
  board,
  members,
  open,
  onClose,
}: {
  board: Board | null;
  members: BoardMember[];
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [activity, setActivity] = useState<Activity[]>([]);
  useEffect(() => {
    if (!open || !board) return;
    void request<{ items: Activity[] }>(
      `/boards/${board.id}/activity?limit=100`,
    )
      .then((r) => setActivity(r.items))
      .catch(() => setActivity([]));
  }, [open, board]);
  const data = useMemo(() => {
    const cards = board?.columns.flatMap((c) => c.cards) ?? [];
    const countBy = (keys: string[]) => {
      const map = new Map<string, number>();
      for (const k of keys) map.set(k, (map.get(k) ?? 0) + 1);
      return [...map.entries()].sort((a, b) => b[1] - a[1]);
    };
    const weekAgo = Date.now() - 7 * 86400000;
    return {
      total:
        board?.columns.reduce(
          (s, c) => s + (c.totalCards ?? c.cards.length),
          0,
        ) ?? 0,
      overdue: cards.filter(
        (c) => c.dueDate && new Date(c.dueDate) < new Date(),
      ).length,
      blocked: cards.filter((c) => (c.openBlockerCount ?? 0) > 0).length,
      weekly: activity.filter(
        (a) =>
          new Date(a.createdAt).getTime() >= weekAgo &&
          ["card.created", "card.moved", "checklist.completed"].includes(
            a.action,
          ),
      ).length,
      byColumn: (board?.columns ?? []).map(
        (c) => [c.name, c.totalCards ?? c.cards.length] as [string, number],
      ),
      byAssignee: countBy(
        cards.map(
          (c) =>
            members.find((m) => m.id === c.assigneeId)?.displayName ??
            t("Unassigned"),
        ),
      ),
      byLabel: countBy(cards.flatMap((c) => c.labels)),
      byPriority: countBy(cards.map((c) => t(c.priority ?? "none"))),
    };
  }, [board, members, activity, t]);
  if (!open || !board) return null;
  return (
    <div
      className="fixed inset-0 z-[var(--z-modal)] grid place-items-center bg-black/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={t("Analytics")}
    >
      <div className="scrollbar-thin max-h-[90dvh] w-full max-w-3xl overflow-auto rounded-3xl bg-raised p-6 shadow-pop">
        <header className="mb-5 flex items-start justify-between gap-4">
          <div>
            <p className="eyebrow">{board.name}</p>
            <h2 className="font-display text-xl font-bold">{t("Analytics")}</h2>
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label={t("Close")}
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </header>
        <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            [t("Cards"), data.total],
            [t("Overdue"), data.overdue],
            [t("Blocked"), data.blocked],
            [t("Activity this week"), data.weekly],
          ].map(([label, value]) => (
            <div
              key={String(label)}
              className="rounded-2xl bg-muted-surface p-4"
            >
              <div className="text-2xl font-bold">{value}</div>
              <div className="text-xs text-muted">{label}</div>
            </div>
          ))}
        </div>
        <div className="grid gap-6 sm:grid-cols-2">
          <Bars title={t("By column")} rows={data.byColumn} />
          <Bars title={t("By assignee")} rows={data.byAssignee} />
          <Bars title={t("By label")} rows={data.byLabel} />
          <Bars title={t("Priority")} rows={data.byPriority} />
        </div>
      </div>
    </div>
  );
}
