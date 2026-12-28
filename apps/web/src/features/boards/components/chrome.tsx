"use client";

import type React from "react";

import {
  Archive,
  Bell,
  CalendarClock,
  Command,
  History,
  LayoutDashboard,
  ListFilter,
  ListTodo,
  LogOut,
  Moon,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Share2,
  Sun,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import Avatar from "../../../shared/ui/avatar";
import Logo, { LogoMark } from "../../../shared/ui/logo";
import Select from "../../../shared/ui/select";
import { useI18n, type Locale } from "../../../shared/lib/i18n";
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
  onLogout,
}: {
  boards: BoardSummary[];
  board: Board | null;
  user: User;
  onSelectBoard: (id: string) => void;
  onNewBoard: () => void;
  onLogout: () => void;
}) {
  const { t } = useI18n();
  const loadBoard = onSelectBoard;
  const setBoardDialog: (dialog: BoardDialog) => void = () => onNewBoard();
  const logout = onLogout;
  return (
    <aside className="sticky top-0 hidden h-screen w-64 shrink-0 flex-col border-r border-line bg-surface px-4 py-6 md:flex">
      <a href="#home" className="px-2" aria-label={t("Flowboard home")}>
        <Logo size={34} />
      </a>
      <p className="eyebrow mt-10 mb-2 px-2 !text-muted">{t("Your boards")}</p>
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
      <div className="mt-auto flex items-center gap-3 border-t border-line px-2 pt-4">
        <Avatar name={user.displayName} seed={user.id} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-bold">{user.displayName}</p>
          <p className="truncate text-xs text-muted">{user.email}</p>
        </div>
        <button
          type="button"
          className="icon-btn shrink-0"
          aria-label={t("Sign out")}
          title={t("Sign out")}
          onClick={() => void logout()}
        >
          <LogOut size={16} />
        </button>
      </div>
    </aside>
  );
}

export function TopBar({
  boards,
  board,
  connected,
  activeViewers,
  dark,
  onSelectBoard,
  onNewBoard,
  onInvite,
  onOpenActivity,
  onOpenArchived,
  onOpenAutomations,
  onOpenNotifications,
  onOpenMyTasks,
  onOpenPalette,
  onOpenTemplates,
  unreadNotifications = 0,
  locale = "en",
  onLocaleChange,
  onToggleTheme,
  onLogout,
}: {
  boards: BoardSummary[];
  board: Board | null;
  connected: boolean;
  activeViewers: Viewer[];
  dark: boolean;
  onSelectBoard: (id: string) => void;
  onNewBoard: () => void;
  onInvite: () => void;
  onOpenActivity: () => void;
  onOpenArchived: () => void;
  onOpenAutomations: () => void;
  onOpenNotifications?: () => void;
  onOpenMyTasks?: () => void;
  onOpenPalette?: () => void;
  onOpenTemplates?: () => void;
  unreadNotifications?: number;
  locale?: Locale;
  onLocaleChange?: (locale: Locale) => void;
  onToggleTheme: () => void;
  onLogout: () => void;
}) {
  const { t } = useI18n();
  const loadBoard = onSelectBoard;
  const setBoardDialog: (dialog: BoardDialog) => void = () => onNewBoard();
  const setInviteOpen: (open: boolean) => void = () => onInvite();
  const toggleTheme = onToggleTheme;
  const logout = onLogout;
  return (
    <header className="scrollbar-thin sticky top-0 z-30 flex items-center gap-2 overflow-x-auto border-b border-line bg-surface/85 px-4 py-3 backdrop-blur sm:gap-3 sm:px-6">
      <span className="md:hidden">
        <LogoMark size={32} />
      </span>
      <nav
        className="scrollbar-thin flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto md:hidden"
        aria-label={t("Boards")}
      >
        {boards.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => void loadBoard(item.id)}
            className={`max-w-44 shrink-0 truncate rounded-full px-3 py-1.5 text-sm font-semibold transition ${
              board?.id === item.id
                ? "bg-accent-soft text-accent-strong"
                : "text-muted hover:bg-hover"
            }`}
          >
            {item.name}
          </button>
        ))}
        <button
          type="button"
          className="icon-btn shrink-0"
          aria-label={t("New board")}
          onClick={() => setBoardDialog("create")}
        >
          <Plus size={16} />
        </button>
      </nav>
      <div className="hidden min-w-0 flex-1 items-center gap-2 text-sm text-muted 2xl:flex">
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
      >
        <span
          className={`h-2 w-2 rounded-full ${connected ? "animate-pulse bg-accent" : "bg-muted"}`}
          aria-hidden="true"
        />
        <span className="hidden sm:inline">
          {connected ? t("Live") : t("Connecting")}
        </span>
      </span>
      <div
        className="hidden -space-x-2 2xl:flex"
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
      {board && (
        <button
          type="button"
          className="btn btn-soft shrink-0 !px-3.5"
          aria-label={t("Open board activity")}
          onClick={onOpenActivity}
        >
          <History size={14} aria-hidden="true" />{" "}
          <span className="hidden 2xl:inline">{t("Activity")}</span>
        </button>
      )}
      {board && (
        <button
          type="button"
          className="btn btn-soft shrink-0 !px-3.5"
          aria-label={t("Open archived items")}
          onClick={onOpenArchived}
        >
          <Archive size={14} aria-hidden="true" />{" "}
          <span className="hidden 2xl:inline">{t("Archived")}</span>
        </button>
      )}
      {board && (
        <button
          type="button"
          className="btn btn-soft shrink-0 !px-3.5"
          aria-label={t("Open automations")}
          onClick={onOpenAutomations}
        >
          <Zap size={14} aria-hidden="true" />{" "}
          <span className="hidden 2xl:inline">{t("Automations")}</span>
        </button>
      )}
      {board && (
        <button
          type="button"
          className={`btn shrink-0 !px-3.5 ${
            board.role === "owner" ? "btn-primary" : "btn-soft"
          }`}
          aria-label={
            board.role === "owner"
              ? t("Share board and manage members")
              : t("View board members")
          }
          onClick={() => setInviteOpen(true)}
        >
          <Share2 size={14} aria-hidden="true" />{" "}
          <span className="hidden 2xl:inline">
            {board.role === "owner" ? t("Share") : t("Members")}
          </span>
        </button>
      )}
      <button
        type="button"
        className="btn btn-soft shrink-0 !px-3 max-xl:hidden"
        onClick={onOpenTemplates}
      >
        {t("Templates")}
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
      <button
        type="button"
        className="btn btn-soft shrink-0 !px-3 max-lg:hidden"
        onClick={onOpenMyTasks}
      >
        <ListTodo size={14} /> {t("My tasks")}
      </button>
      <button
        type="button"
        className="icon-btn shrink-0 max-sm:hidden"
        aria-label={t("Command palette")}
        title={`${t("Command palette")} (Ctrl/⌘ K)`}
        onClick={onOpenPalette}
      >
        <Command size={16} />
      </button>
      <label className="sr-only" htmlFor="locale-select">
        {t("Language")}
      </label>
      <Select
        id="locale-select"
        wrapperClassName="shrink-0 max-sm:hidden"
        className="w-[5.5rem] !py-2"
        value={locale}
        onChange={(event) => onLocaleChange?.(event.target.value as Locale)}
        aria-label={t("Language")}
      >
        <option value="en">EN</option>
        <option value="es">ES</option>
      </Select>
      <button
        type="button"
        className="icon-btn shrink-0"
        aria-label={t("Toggle color theme")}
        onClick={toggleTheme}
      >
        {dark ? <Sun size={16} /> : <Moon size={16} />}
      </button>
      <button
        type="button"
        className="icon-btn shrink-0 md:hidden"
        aria-label={t("Sign out")}
        onClick={() => void logout()}
      >
        <LogOut size={16} />
      </button>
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
  boardMenuOpen,
  onFiltersChange,
  onClearFilters,
  onBoardMenuOpenChange,
  onBoardDialog,
}: {
  board: Board;
  todayLabel: string;
  stats: { total: number; overdue: number; dueToday: number; visible: number };
  filters: Filters;
  filtersActive: boolean;
  labels: BoardLabel[];
  members: BoardMember[];
  boardMenuOpen: boolean;
  onFiltersChange: React.Dispatch<React.SetStateAction<Filters>>;
  onClearFilters: () => void;
  onBoardMenuOpenChange: React.Dispatch<React.SetStateAction<boolean>>;
  onBoardDialog: (dialog: BoardDialog) => void;
}) {
  const { t } = useI18n();
  const setFilters = onFiltersChange;
  const setBoardMenuOpen = onBoardMenuOpenChange;
  const setBoardDialog = onBoardDialog;
  return (
    <div className="px-4 pt-6 sm:px-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <p className="eyebrow">{todayLabel}</p>
          <h1 className="font-display mt-1.5 max-w-full text-[2rem] leading-[1.08] font-bold tracking-[-0.032em] break-words">
            {board.name}
          </h1>
          <p className="mt-1 text-sm text-muted">
            {t("A little progress adds up. Keep the momentum going.")}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="tnum inline-flex h-[2.625rem] items-center gap-1.5 rounded-xl bg-surface px-3 text-xs font-semibold text-muted ring-1 ring-line">
            <strong className="font-display text-base font-bold text-ink">
              {stats.total}
            </strong>{" "}
            {t("cards")}
          </span>
          <span className="tnum inline-flex h-[2.625rem] items-center gap-1.5 rounded-xl bg-surface px-3 text-xs font-semibold text-muted ring-1 ring-line">
            <strong className="font-display text-base font-bold text-ink">
              {stats.dueToday}
            </strong>{" "}
            {t("due today")}
          </span>
          <span
            className={`tnum inline-flex h-[2.625rem] items-center gap-1.5 rounded-xl px-3 text-xs font-semibold ring-1 ${
              stats.overdue
                ? "bg-danger-soft text-danger ring-danger/20"
                : "bg-surface text-muted ring-line"
            }`}
          >
            <strong className="font-display text-base font-bold">
              {stats.overdue}
            </strong>{" "}
            {t("overdue")}
          </span>
          {board.role !== "viewer" && (
            <div className="relative">
              <button
                type="button"
                className="icon-btn !h-[2.625rem] !w-[2.625rem] bg-surface ring-1 ring-line"
                aria-label={t("Board options")}
                aria-haspopup="menu"
                aria-expanded={boardMenuOpen}
                onClick={() => setBoardMenuOpen((value) => !value)}
              >
                <MoreHorizontal size={18} aria-hidden="true" />
              </button>
              {boardMenuOpen && (
                <>
                  <button
                    type="button"
                    aria-hidden="true"
                    tabIndex={-1}
                    className="fixed inset-0 z-10 cursor-default"
                    onClick={() => setBoardMenuOpen(false)}
                  />
                  <div
                    role="menu"
                    className="animate-pop-in absolute top-11 right-0 z-20 w-48 rounded-xl border border-line bg-raised p-1.5 shadow-pop"
                    onKeyDown={(event) => {
                      if (event.key === "Escape") onBoardMenuOpenChange(false);
                    }}
                  >
                    <button
                      type="button"
                      role="menuitem"
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm text-ink-soft transition hover:bg-hover"
                      onClick={() => {
                        setBoardMenuOpen(false);
                        setBoardDialog("rename");
                      }}
                    >
                      <Pencil size={14} aria-hidden="true" />{" "}
                      {t("Rename board")}
                    </button>
                    {board.role === "owner" && (
                      <button
                        type="button"
                        role="menuitem"
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm font-medium text-danger transition hover:bg-danger-soft"
                        onClick={() => {
                          setBoardMenuOpen(false);
                          setBoardDialog("delete");
                        }}
                      >
                        <Trash2 size={14} aria-hidden="true" />{" "}
                        {t("Delete board")}
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-2">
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
    </div>
  );
}
