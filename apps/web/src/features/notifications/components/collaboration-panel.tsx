"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MyTask, NotificationRecord } from "@flowboard/shared";
import { Bell, CheckCheck, ListTodo, Search, X } from "lucide-react";
import { request } from "../../../shared/lib/board-api";
import { useI18n } from "../../../shared/lib/i18n";

export type CollaborationTab = "notifications" | "my-tasks";

export default function CollaborationPanel({
  open,
  tab,
  onTabChange,
  onClose,
  onOpenTask,
  liveNotification,
}: {
  open: boolean;
  tab: CollaborationTab;
  onTabChange: (tab: CollaborationTab) => void;
  onClose: () => void;
  onOpenTask: (task: MyTask) => void;
  liveNotification: NotificationRecord | null;
}) {
  const { t, formatDate } = useI18n();
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [unread, setUnread] = useState(0);
  const [tasks, setTasks] = useState<MyTask[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [notificationPage, taskPage] = await Promise.all([
        request<{ items: NotificationRecord[]; unread: number }>(
          "/notifications?limit=50",
        ),
        request<{ items: MyTask[] }>("/my-tasks"),
      ]);
      setNotifications(notificationPage.items);
      setUnread(notificationPage.unread);
      setTasks(taskPage.items);
    } catch (loadError) {
      setError(
        loadError instanceof Error ? loadError.message : t("Could not load"),
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);
  useEffect(() => {
    if (!liveNotification) return;
    setNotifications((current) => [
      liveNotification,
      ...current.filter((item) => item.id !== liveNotification.id),
    ]);
    if (!liveNotification.readAt) setUnread((count) => count + 1);
  }, [liveNotification]);

  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-[var(--z-drawer)] flex justify-end bg-black/35"
      role="presentation"
      onClick={onClose}
    >
      <aside
        className="drawer-panel animate-pop-in flex h-full w-full max-w-md flex-col bg-raised shadow-pop"
        role="dialog"
        aria-modal="true"
        aria-label={t(tab === "notifications" ? "Notifications" : "My tasks")}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="flex items-center gap-2 border-b border-line px-5 py-4">
          <button
            type="button"
            className={`btn ${tab === "notifications" ? "btn-primary" : "btn-soft"}`}
            onClick={() => onTabChange("notifications")}
          >
            <Bell size={15} /> {t("Notifications")}{" "}
            {unread > 0 && <span className="tnum">({unread})</span>}
          </button>
          <button
            type="button"
            className={`btn ${tab === "my-tasks" ? "btn-primary" : "btn-soft"}`}
            onClick={() => onTabChange("my-tasks")}
          >
            <ListTodo size={15} /> {t("My tasks")}
          </button>
          <button
            type="button"
            className="icon-btn ml-auto"
            aria-label={t("Close")}
            onClick={onClose}
          >
            <X size={17} />
          </button>
        </header>
        {tab === "notifications" && unread > 0 && (
          <div className="border-b border-line px-5 py-2 text-right">
            <button
              type="button"
              className="btn btn-soft !py-1.5"
              onClick={async () => {
                await request("/notifications/read-all", {
                  method: "POST",
                  body: "{}",
                });
                setUnread(0);
                setNotifications((items) =>
                  items.map((item) => ({
                    ...item,
                    readAt: new Date().toISOString(),
                  })),
                );
              }}
            >
              <CheckCheck size={14} /> {t("Mark all read")}
            </button>
          </div>
        )}
        <div className="scrollbar-thin flex-1 overflow-y-auto p-4">
          {loading && <p className="p-4 text-sm text-muted">{t("Loading…")}</p>}
          {error && (
            <p
              className="rounded-xl bg-danger-soft p-3 text-sm text-danger"
              role="alert"
            >
              {error}
            </p>
          )}
          {!loading &&
            tab === "notifications" &&
            notifications.length === 0 && (
              <p className="p-6 text-center text-sm text-muted">
                {t("No notifications")}
              </p>
            )}
          {!loading && tab === "my-tasks" && tasks.length === 0 && (
            <p className="p-6 text-center text-sm text-muted">
              {t("Nothing assigned or mentioned yet")}
            </p>
          )}
          {tab === "notifications" &&
            notifications.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`mb-2 w-full rounded-2xl border p-3.5 text-left transition hover:bg-hover ${item.readAt ? "border-line bg-surface" : "border-accent/40 bg-accent-soft/60"}`}
                onClick={async () => {
                  if (!item.readAt) {
                    await request(`/notifications/${item.id}/read`, {
                      method: "POST",
                      body: "{}",
                    }).catch(() => undefined);
                    setUnread((count) => Math.max(0, count - 1));
                    setNotifications((items) =>
                      items.map((row) =>
                        row.id === item.id
                          ? { ...row, readAt: new Date().toISOString() }
                          : row,
                      ),
                    );
                  }
                  const task = tasks.find((row) => row.id === item.cardId);
                  if (task) onOpenTask(task);
                }}
              >
                <span className="flex items-start gap-2">
                  <strong className="flex-1 text-sm text-ink">
                    {item.title}
                    {item.count > 1 ? ` ×${item.count}` : ""}
                  </strong>
                  {!item.readAt && (
                    <span
                      className="mt-1 h-2 w-2 rounded-full bg-accent"
                      aria-label={t("Unread")}
                    />
                  )}
                </span>
                <span className="mt-1 block text-sm text-muted">
                  {item.body}
                </span>
                <span className="mt-2 block text-xs text-muted">
                  {item.actorName ? `${item.actorName} · ` : ""}
                  {formatDate(new Date(item.updatedAt), {
                    month: "short",
                    day: "numeric",
                    hour: "numeric",
                    minute: "2-digit",
                  })}
                </span>
              </button>
            ))}
          {tab === "my-tasks" &&
            tasks.map((task) => (
              <button
                key={task.id}
                type="button"
                className="mb-2 w-full rounded-2xl border border-line bg-surface p-3.5 text-left transition hover:bg-hover"
                onClick={() => onOpenTask(task)}
              >
                <strong className="block text-sm text-ink">{task.title}</strong>
                <span className="mt-1 block text-xs text-muted">
                  {task.boardName} · {task.columnName} · {task.reason}
                  {task.priority !== "none" ? ` · ${task.priority}` : ""}
                </span>
                {task.dueDate && (
                  <span className="mt-2 inline-block rounded-full bg-muted-surface px-2 py-0.5 text-[11px] font-semibold text-muted">
                    {formatDate(new Date(task.dueDate), {
                      month: "short",
                      day: "numeric",
                    })}
                  </span>
                )}
              </button>
            ))}
        </div>
      </aside>
    </div>
  );
}

export function OnboardingCard({
  steps,
  dismissed,
  onStep,
  onDismiss,
}: {
  steps: Record<string, boolean>;
  dismissed: boolean;
  onStep: (step: string, done: boolean) => void;
  onDismiss: () => void;
}) {
  const { t } = useI18n();
  if (dismissed) return null;
  const items = [
    ["card", "Create a card"],
    ["invite", "Invite a teammate"],
    ["template", "Try a template"],
    ["due", "Set a due date"],
  ] as const;
  const done = items.filter(([key]) => steps[key]).length;
  if (done === items.length) return null;
  return (
    <section
      className="onboarding-card mx-4 mt-3 shrink-0 rounded-2xl border border-accent/30 bg-accent-soft/50 p-3 sm:mx-6 sm:mt-4 sm:p-4"
      aria-label={t("Getting started")}
    >
      <div className="flex items-center gap-3">
        <h2 className="font-display flex-1 font-bold text-ink">
          {t("Getting started")}
        </h2>
        <span className="tnum text-xs font-bold text-muted">
          {done}/{items.length}
        </span>
        <button
          type="button"
          className="btn btn-soft !py-1.5"
          onClick={onDismiss}
        >
          {t("Dismiss")}
        </button>
      </div>
      <div className="mt-2 grid grid-cols-2 gap-1.5 sm:mt-3 sm:gap-2 lg:grid-cols-4">
        {items.map(([key, label]) => (
          <label
            key={key}
            className="flex min-h-10 items-center gap-2 rounded-xl bg-surface px-2.5 py-1.5 text-[13px] font-medium text-ink-soft ring-1 ring-line sm:px-3 sm:py-2 sm:text-sm"
          >
            <input
              type="checkbox"
              checked={Boolean(steps[key])}
              onChange={(event) => onStep(key, event.target.checked)}
              className="accent-[var(--accent)]"
            />
            <span className={steps[key] ? "text-muted line-through" : ""}>
              {t(label)}
            </span>
          </label>
        ))}
      </div>
    </section>
  );
}

export interface PaletteCommand {
  id: string;
  label: string;
  hint?: string;
  run: () => void;
}

export function CommandPalette({
  open,
  commands,
  onClose,
}: {
  open: boolean;
  commands: PaletteCommand[];
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return commands
      .filter(
        (command) => !needle || command.label.toLowerCase().includes(needle),
      )
      .slice(0, 12);
  }, [commands, query]);
  useEffect(() => {
    if (open) {
      setQuery("");
      setActive(0);
      requestAnimationFrame(() =>
        inputRef.current?.focus({ preventScroll: true }),
      );
    }
  }, [open]);
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-[var(--z-modal)] flex items-start justify-center bg-black/40 px-4 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:pt-[12dvh]"
      onClick={onClose}
    >
      <div
        className="animate-pop-in w-full max-w-xl overflow-hidden rounded-2xl bg-raised shadow-pop"
        role="dialog"
        aria-modal="true"
        aria-label={t("Command palette")}
        onClick={(event) => event.stopPropagation()}
      >
        <label className="flex items-center gap-2 border-b border-line px-4 py-3">
          <Search size={17} className="text-muted" />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setActive((value) => Math.min(filtered.length - 1, value + 1));
              }
              if (event.key === "ArrowUp") {
                event.preventDefault();
                setActive((value) => Math.max(0, value - 1));
              }
              if (event.key === "Enter") {
                event.preventDefault();
                filtered[active]?.run();
                onClose();
              }
              if (event.key === "Escape") onClose();
            }}
            className="min-w-0 flex-1 bg-transparent text-base text-ink outline-none"
            placeholder={t("Command palette")}
            aria-label={t("Command palette")}
          />
          <kbd className="rounded-md bg-muted-surface px-1.5 py-0.5 text-[11px] text-muted">
            Esc
          </kbd>
        </label>
        <div
          className="scrollbar-thin max-h-[60dvh] overflow-y-auto p-2"
          role="listbox"
        >
          {filtered.map((command, index) => (
            <button
              key={command.id}
              type="button"
              role="option"
              aria-selected={index === active}
              className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm ${index === active ? "bg-accent-soft text-accent-strong" : "text-ink-soft hover:bg-hover"}`}
              onMouseEnter={() => setActive(index)}
              onClick={() => {
                command.run();
                onClose();
              }}
            >
              <span className="flex-1 font-semibold">{command.label}</span>
              {command.hint && (
                <span className="text-xs text-muted">{command.hint}</span>
              )}
            </button>
          ))}
          {!filtered.length && (
            <p className="p-4 text-center text-sm text-muted">
              {t("No commands")}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
