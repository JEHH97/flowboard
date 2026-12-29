"use client";

import type React from "react";

import {
  Bell,
  CalendarClock,
  LayoutDashboard,
  ListFilter,
  ListTodo,
  Moon,
  Plus,
  Search,
  Share2,
  Sun,
  X,
} from "lucide-react";
import Avatar from "../../../shared/ui/avatar";
import { UserMenu, type UserMenuActions } from "./user-menu";
import Logo, { LogoMark } from "../../../shared/ui/logo";
import Select from "../../../shared/ui/select";
import { useI18n } from "../../../shared/lib/i18n";
import type {
  Board,
  BoardLabel,
  BoardMember,
  BoardSummary,
  Filters,
  User,
  Viewer,
} from "../../../shared/lib/board-types";

type BoardDialog = "create" | "rename" | "delete" | null;

export function Sidebar({
  boards,
  board,
  user,
  onSelectBoard,
  onNewBoard,
  onOpenMyTasks,
  userMenu,
}: {
  boards: BoardSummary[];
  board: Board | null;
  user: User;
  onSelectBoard: (id: string) => void;
  onNewBoard: () => void;
  onOpenMyTasks: () => void;
  userMenu: UserMenuActions;
}) {
  const { t } = useI18n();
  const loadBoard = onSelectBoard;
  const setBoardDialog: (dialog: BoardDialog) => void = () => onNewBoard();
  return (
    <aside className="app-sidebar relative z-[var(--z-topbar)] hidden h-full w-56 shrink-0 flex-col border-r border-line bg-surface px-3 py-6 md:flex lg:w-64 lg:px-4">
      <a href="#home" className="px-2" aria-label={t("Flowboard home")}>
        <Logo size={34} />
      </a>
      <button
        type="button"
        className="mt-8 flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-sm font-semibold text-ink-soft transition hover:bg-hover"
        onClick={onOpenMyTasks}
      >
        <ListTodo size={16} aria-hidden="true" /> {t("My tasks")}
      </button>
      <p className="eyebrow mt-6 mb-2 px-2 !text-muted">{t("Your boards")}</p>
      <nav
        className="scrollbar-thin flex min-h-0 flex-col gap-1 overflow-y-auto"
        aria-label={t("Boards")}
      >
        {boards.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => void loadBoard(item.id)}
            className={`flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-sm font-semibold transition ${
              board?.id === item.id
                ? "bg-accent-soft text-accent-strong"
                : "text-ink-soft hover:bg-hover"
            }`}
            aria-current={board?.id === item.id ? "page" : undefined}
          >
            <LayoutDashboard size={16} aria-hidden="true" />
            <span className="truncate">{item.name}</span>
          </button>
        ))}
      </nav>
      <button
        type="button"
        className="mt-2 flex items-center gap-2 rounded-xl px-3 py-2.5 text-left text-sm font-semibold text-muted transition hover:bg-hover hover:text-ink"
        onClick={() => setBoardDialog("create")}
      >
        <Plus size={15} aria-hidden="true" /> {t("New board")}
      </button>
      <div className="mt-auto border-t border-line px-2 pt-4">
        <UserMenu user={user} variant="sidebar" actions={userMenu} />
      </div>
    </aside>
  );
}

export function TopBar({
  boards,
  board,
  user,
  connected,
  liveStatus,
  activeViewers,
  dark,
  onSelectBoard,
  onNewBoard,
  onInvite,
  onOpenNotifications,
  onOpenSearch,
  unreadNotifications = 0,
  onToggleTheme,
  userMenu,
}: {
  boards: BoardSummary[];
  board: Board | null;
  user: User;
  connected: boolean;
  liveStatus: "connecting" | "live" | "reconnecting";
  activeViewers: Viewer[];
  dark: boolean;
  onSelectBoard: (id: string) => void;
  onNewBoard: () => void;
  onInvite: () => void;
  onOpenNotifications?: () => void;
  onOpenSearch?: () => void;
  unreadNotifications?: number;
  onToggleTheme: () => void;
  userMenu: UserMenuActions;
}) {
  const { t } = useI18n();
  return (
    <header className="app-topbar sticky top-0 z-[var(--z-topbar)] flex shrink-0 items-center gap-1 border-b border-line bg-surface/85 px-2.5 py-2 backdrop-blur sm:gap-3 sm:px-6 sm:py-3">
      <span className="mobile-logo hidden min-[430px]:block md:hidden">
        <LogoMark size={32} />
      </span>
      <nav
        className="mobile-boards-nav scrollbar-thin flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto md:hidden"
        aria-label={t("Boards")}
      >
        {boards.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => void onSelectBoard(item.id)}
            className={`board-pill max-w-32 shrink-0 truncate rounded-full px-2.5 py-1.5 text-sm font-semibold transition sm:max-w-44 sm:px-3 ${
              board?.id === item.id
                ? "bg-accent-soft text-accent-strong"
                : "text-muted hover:bg-hover"
            }`}
          >
            {item.name}
          </button>
        ))}
      </nav>
      {/* Always visible, never at the end of the scrolling pill
          list: creating a board must be one obvious tap away. */}
      <button
        type="button"
        className="mobile-new-board inline-flex min-h-10 shrink-0 items-center gap-1 rounded-full bg-accent-soft px-2.5 text-xs font-bold text-accent-strong ring-1 ring-accent/30 transition hover:bg-hover md:hidden"
        aria-label={t("New board")}
        onClick={onNewBoard}
      >
        <Plus size={15} aria-hidden="true" />
        {t("New")}
      </button>
      <div className="desktop-breadcrumb hidden min-w-0 flex-1 items-center gap-2 text-sm text-muted md:flex">
        <span>{t("Boards")}</span>
        <span aria-hidden="true">/</span>
        <strong className="truncate text-ink">
          {board?.name ?? t("No board")}
        </strong>
        {board && (
          <span className="rounded-full bg-muted-surface px-2 py-0.5 text-[11px] font-bold tracking-wide uppercase ring-1 ring-line">
            {board.role}
          </span>
        )}
      </div>
      <span
        className={`live-status inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full px-2.5 max-sm:w-8 max-sm:justify-center max-sm:px-0 text-xs font-bold ring-1 ${
          connected
            ? "online bg-accent-soft text-accent-strong ring-accent/30"
            : "bg-muted-surface text-muted ring-line"
        }`}
        role="status"
        title={
          liveStatus === "reconnecting"
            ? t(
                "Live updates are reconnecting. Your board still works; changes sync when the connection returns.",
              )
            : undefined
        }
      >
        <span
          className={`h-2 w-2 rounded-full ${connected ? "animate-pulse bg-accent" : "bg-muted"}`}
          aria-hidden="true"
        />
        <span className="hidden sm:inline">
          {liveStatus === "live"
            ? t("Live")
            : liveStatus === "reconnecting"
              ? t("Reconnecting")
              : t("Connecting")}
        </span>
      </span>
      <div
        className="hidden -space-x-2 lg:flex"
        aria-label={`${t("Active viewers:")} ${activeViewers.map((v) => v.displayName).join(", ")}`}
      >
        {activeViewers.slice(0, 4).map((viewer) => (
          <Avatar
            key={viewer.userId}
            name={viewer.displayName}
            seed={viewer.userId}
            size="sm"
          />
        ))}
        {activeViewers.length > 4 && (
          <span className="grid h-6 w-6 place-items-center rounded-full bg-muted-surface text-[10px] font-bold text-muted ring-2 ring-surface">
            +{activeViewers.length - 4}
          </span>
        )}
      </div>
      <button
        type="button"
        className="icon-btn shrink-0"
        aria-label={t("Search all boards")}
        title={t("Search all boards")}
        onClick={onOpenSearch}
      >
        <Search size={16} />
      </button>
      <button
        type="button"
        className="icon-btn relative shrink-0"
        aria-label={t("Notifications")}
        title={t("Notifications")}
        onClick={onOpenNotifications}
      >
        <Bell size={16} />
        {unreadNotifications > 0 && (
          <span className="tnum absolute -top-1 -right-1 grid h-4 min-w-4 place-items-center rounded-full bg-danger px-1 text-[10px] font-bold text-white">
            {Math.min(99, unreadNotifications)}
          </span>
        )}
      </button>
      {board && (
        <button
          type="button"
          className={`topbar-share btn shrink-0 !px-3.5 max-sm:hidden ${
            board.role === "owner" ? "btn-primary" : "btn-soft"
          }`}
          aria-label={
            board.role === "owner"
              ? t("Share board and manage members")
              : t("View board members")
          }
          onClick={onInvite}
        >
          <Share2 size={14} aria-hidden="true" />{" "}
          <span className="hidden sm:inline">
            {board.role === "owner" ? t("Share") : t("Members")}
          </span>
        </button>
      )}
      <button
        type="button"
        className="topbar-theme icon-btn shrink-0 max-sm:hidden"
        aria-label={t("Toggle color theme")}
        onClick={onToggleTheme}
      >
        {dark ? <Sun size={16} /> : <Moon size={16} />}
      </button>
      <UserMenu user={user} variant="avatar" actions={userMenu} />
    </header>
  );
}

export function BoardHeading({
  board,
  todayLabel,
  stats,
  filters,
  filtersActive,
  labels,
  members,
  filtersOpen,
  onFiltersChange,
  onClearFilters,
}: {
  board: Board;
  todayLabel: string;
  stats: { total: number; overdue: number; dueToday: number; visible: number };
  filters: Filters;
  filtersActive: boolean;
  labels: BoardLabel[];
  members: BoardMember[];
  filtersOpen: boolean;
  onFiltersChange: React.Dispatch<React.SetStateAction<Filters>>;
  onClearFilters: () => void;
}) {
  const { t } = useI18n();
  const setFilters = onFiltersChange;
  return (
    <div className="board-heading shrink-0 px-4 pt-3 sm:px-6 lg:pt-6">
      <div className="flex items-center justify-between gap-3 lg:flex-wrap lg:items-end lg:gap-4">
        <div className="min-w-0">
          <p className="heading-eyebrow eyebrow hidden lg:block">
            {todayLabel}
          </p>
          <h1 className="board-title font-display max-w-full truncate text-xl leading-[1.15] font-bold tracking-[-0.032em] sm:text-2xl lg:mt-1.5 lg:text-[2rem] lg:leading-[1.08] lg:whitespace-normal lg:break-words">
            {board.name}
          </h1>
          <p className="heading-subtitle mt-1 hidden text-sm text-muted lg:block">
            {t("A little progress adds up. Keep the momentum going.")}
          </p>
        </div>
        <div className="heading-stats flex shrink-0 items-center gap-1.5 sm:gap-2">
          <span className="tnum inline-flex h-8 items-center gap-1.5 rounded-xl bg-surface px-2.5 text-xs font-semibold text-muted ring-1 ring-line sm:h-[2.625rem] sm:px-3">
            <strong className="font-display text-sm font-bold text-ink sm:text-base">
              {stats.total}
            </strong>{" "}
            <span className="hidden sm:inline">{t("cards")}</span>
          </span>
          <span className="tnum inline-flex h-8 items-center gap-1.5 rounded-xl bg-surface px-2.5 text-xs font-semibold text-muted ring-1 ring-line sm:h-[2.625rem] sm:px-3">
            <strong className="font-display text-sm font-bold text-ink sm:text-base">
              {stats.dueToday}
            </strong>{" "}
            <span className="hidden sm:inline">{t("due today")}</span>
          </span>
          <span
            className={`tnum inline-flex items-center gap-1.5 rounded-xl text-xs font-semibold ring-1 ${
              stats.overdue
                ? "bg-danger-soft text-danger ring-danger/20"
                : "bg-surface text-muted ring-line"
            } h-8 px-2.5 sm:h-[2.625rem] sm:px-3`}
          >
            <strong className="font-display text-sm font-bold sm:text-base">
              {stats.overdue}
            </strong>{" "}
            <span className="hidden sm:inline">{t("overdue")}</span>
          </span>
        </div>
      </div>

      {(filtersOpen || filtersActive) && (
        <div className="animate-pop-in mt-5 flex flex-wrap items-center gap-2">
          <label className="relative min-w-52 flex-1 sm:max-w-xs">
            <Search
              size={15}
              className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted"
              aria-hidden="true"
            />
            <input
              className="input !pl-9"
              value={filters.query}
              placeholder={t("Search cards…")}
              aria-label={t("Search cards")}
              onChange={(event) =>
                setFilters((f) => ({ ...f, query: event.target.value }))
              }
            />
          </label>
          <label className="sr-only" htmlFor="filter-label">
            {t("Filter by label")}{" "}
          </label>
          <Select
            id="filter-label"
            wrapperClassName="shrink-0"
            className="w-[9.5rem]"
            value={filters.label}
            onChange={(event) =>
              setFilters((f) => ({ ...f, label: event.target.value }))
            }
          >
            <option value="">{t("All labels")}</option>
            {labels.map((label) => (
              <option key={label.id} value={label.name}>
                {label.name}
              </option>
            ))}
          </Select>
          <label className="sr-only" htmlFor="filter-assignee">
            {t("Filter by assignee")}{" "}
          </label>
          <Select
            id="filter-assignee"
            wrapperClassName="shrink-0"
            className="w-[10.5rem]"
            value={filters.assignee}
            onChange={(event) =>
              setFilters((f) => ({
                ...f,
                assignee: event.target.value,
              }))
            }
          >
            <option value="">{t("Everyone")}</option>
            {members.map((member) => (
              <option key={member.id} value={member.id}>
                {member.displayName}
              </option>
            ))}
          </Select>
          <label className="sr-only" htmlFor="filter-priority">
            {t("Filter by priority")}{" "}
          </label>
          <Select
            id="filter-priority"
            wrapperClassName="shrink-0"
            className="w-[9.5rem]"
            value={filters.priority}
            onChange={(event) =>
              setFilters((f) => ({ ...f, priority: event.target.value }))
            }
          >
            <option value="">{t("All priorities")}</option>
            <option value="urgent">{t("Urgent")}</option>
            <option value="high">{t("High")}</option>
            <option value="medium">{t("Medium")}</option>
            <option value="low">{t("Low")}</option>
            <option value="none">{t("None")}</option>
          </Select>
          {(board.customFields ?? []).length > 0 && (
            <>
              <Select
                id="filter-custom-field"
                wrapperClassName="shrink-0"
                className="w-[10rem]"
                value={filters.customField ?? ""}
                onChange={(event) =>
                  setFilters((f) => ({
                    ...f,
                    customField: event.target.value,
                    customValue: "",
                  }))
                }
              >
                <option value="">{t("Custom fields")}</option>
                {(board.customFields ?? []).map((field) => (
                  <option key={field.id} value={field.id}>
                    {field.name}
                  </option>
                ))}
              </Select>
              {filters.customField &&
                (() => {
                  const field = board.customFields?.find(
                    (f) => f.id === filters.customField,
                  );
                  return field?.type === "select" ? (
                    <Select
                      id="filter-custom-value"
                      wrapperClassName="shrink-0"
                      className="w-[10rem]"
                      value={filters.customValue ?? ""}
                      onChange={(event) =>
                        setFilters((f) => ({
                          ...f,
                          customValue: event.target.value,
                        }))
                      }
                    >
                      <option value="">{t("Any value")}</option>
                      {field.options.map((o) => (
                        <option key={o} value={o}>
                          {o}
                        </option>
                      ))}
                    </Select>
                  ) : (
                    <input
                      className="input w-36"
                      placeholder={field?.name}
                      value={filters.customValue ?? ""}
                      onChange={(event) =>
                        setFilters((f) => ({
                          ...f,
                          customValue: event.target.value,
                        }))
                      }
                    />
                  );
                })()}
            </>
          )}
          <button
            type="button"
            aria-pressed={filters.overdueOnly}
            className={`btn ${
              filters.overdueOnly
                ? "bg-danger-soft text-danger ring-1 ring-danger/30"
                : "btn-soft"
            }`}
            onClick={() =>
              setFilters((f) => ({ ...f, overdueOnly: !f.overdueOnly }))
            }
          >
            <CalendarClock size={14} aria-hidden="true" /> {t("Overdue")}
          </button>
          {filtersActive && (
            <button
              type="button"
              className="btn btn-soft"
              onClick={() => onClearFilters()}
            >
              <X size={14} aria-hidden="true" /> {t("Clear")}
              <span className="text-muted">
                ({stats.visible}/{stats.total})
              </span>
            </button>
          )}
          {filtersActive && (
            <span className="inline-flex items-center gap-1 text-xs text-muted">
              <ListFilter size={13} aria-hidden="true" />
              {t("Dragging pauses while filters are on.")}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
