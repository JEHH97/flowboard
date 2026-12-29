"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Archive,
  BarChart3,
  Check,
  ChevronDown,
  Command,
  Download,
  History,
  LayoutDashboard,
  ListFilter,
  ListTodo,
  Pencil,
  Search,
  Settings,
  Shapes,
  Trash2,
  Users,
  Zap,
} from "lucide-react";
import { useI18n } from "../../../shared/lib/i18n";
import { Portal, useAnchoredMenu } from "../../../shared/ui/overlay";
import type { Board } from "../../../shared/lib/board-types";

type MenuItem = {
  id: string;
  label: string;
  ariaLabel?: string;
  icon: ReactNode;
  run: () => void;
  checked?: boolean;
  danger?: boolean;
};

/**
 * Proposal A: one "Board" menu grouped by intent — View, Collaborate,
 * Automate, Data — instead of a row of loose buttons. Full keyboard
 * support (arrows, Home/End, Esc with focus return); on mobile it
 * becomes a bottom sheet.
 */
export function BoardMenu({
  board,
  filtersOpen,
  onToggleFilters,
  onOpenAnalytics,
  onOpenSearch,
  onOpenCommandPalette,
  onOpenMembers,
  onOpenActivity,
  onOpenMyTasks,
  onOpenAutomations,
  onOpenTemplates,
  onOpenArchived,
  onOpenPortability,
  onOpenSettings,
  onRenameBoard,
  onDeleteBoard,
}: {
  board: Board;
  filtersOpen: boolean;
  onToggleFilters: () => void;
  onOpenAnalytics: () => void;
  onOpenSearch: () => void;
  onOpenCommandPalette: () => void;
  onOpenMembers: () => void;
  onOpenActivity: () => void;
  onOpenMyTasks: () => void;
  onOpenAutomations: () => void;
  onOpenTemplates: () => void;
  onOpenArchived: () => void;
  onOpenPortability: () => void;
  onOpenSettings: () => void;
  onRenameBoard: () => void;
  onDeleteBoard: () => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuStyle = useAnchoredMenu(open, buttonRef, {
    width: 256,
    align: "right",
    placement: "below",
    estimatedHeight: 520,
    onEscape: () => close(),
  });

  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) buttonRef.current?.focus({ preventScroll: true });
  };

  useEffect(() => {
    if (!open) return;
    menuRef.current
      ?.querySelector<HTMLElement>('[role^="menuitem"]')
      ?.focus({ preventScroll: true });
  }, [open]);

  const groups: { heading: string; items: MenuItem[] }[] = [
    {
      heading: t("View"),
      items: [
        {
          id: "filters",
          label: t("Filters"),
          icon: <ListFilter size={15} aria-hidden="true" />,
          run: onToggleFilters,
          checked: filtersOpen,
        },
        {
          id: "analytics",
          label: t("Analytics"),
          icon: <BarChart3 size={15} aria-hidden="true" />,
          run: onOpenAnalytics,
        },
        {
          id: "search",
          label: t("Search all boards"),
          icon: <Search size={15} aria-hidden="true" />,
          run: onOpenSearch,
        },
        {
          // Touch has no Ctrl+K: the palette needs a visible door.
          id: "command-palette",
          label: t("Command palette"),
          icon: <Command size={15} aria-hidden="true" />,
          run: onOpenCommandPalette,
        },
      ],
    },
    {
      heading: t("Collaborate"),
      items: [
        {
          id: "members",
          label: board.role === "owner" ? t("Share") : t("Members"),
          ariaLabel:
            board.role === "owner"
              ? t("Share board and manage members")
              : t("View board members"),
          icon: <Users size={15} aria-hidden="true" />,
          run: onOpenMembers,
        },
        {
          id: "activity",
          label: t("Activity"),
          ariaLabel: t("Open board activity"),
          icon: <History size={15} aria-hidden="true" />,
          run: onOpenActivity,
        },
        {
          id: "my-tasks",
          label: t("My tasks"),
          icon: <ListTodo size={15} aria-hidden="true" />,
          run: onOpenMyTasks,
        },
      ],
    },
    {
      heading: t("Automate"),
      items: [
        {
          id: "automations",
          label: t("Automations"),
          ariaLabel: t("Open automations"),
          icon: <Zap size={15} aria-hidden="true" />,
          run: onOpenAutomations,
        },
        {
          id: "templates",
          label: t("Templates"),
          icon: <Shapes size={15} aria-hidden="true" />,
          run: onOpenTemplates,
        },
      ],
    },
    {
      heading: t("Data"),
      items: [
        {
          id: "archived",
          label: t("Archived"),
          ariaLabel: t("Open archived items"),
          icon: <Archive size={15} aria-hidden="true" />,
          run: onOpenArchived,
        },
        {
          id: "portability",
          label: t("Export / import"),
          icon: <Download size={15} aria-hidden="true" />,
          run: onOpenPortability,
        },
        {
          id: "settings",
          label: t("Settings"),
          icon: <Settings size={15} aria-hidden="true" />,
          run: onOpenSettings,
        },
      ],
    },
  ];

  const boardItems: MenuItem[] = [
    ...(board.role !== "viewer"
      ? [
          {
            id: "rename",
            label: t("Rename board"),
            icon: <Pencil size={15} aria-hidden="true" />,
            run: onRenameBoard,
          },
        ]
      : []),
    ...(board.role === "owner"
      ? [
          {
            id: "delete",
            label: t("Delete board"),
            icon: <Trash2 size={15} aria-hidden="true" />,
            run: onDeleteBoard,
            danger: true,
          },
        ]
      : []),
  ];

  const onMenuKeyDown = (event: React.KeyboardEvent) => {
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ??
        [],
    );
    const index = items.indexOf(document.activeElement as HTMLElement);
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    } else if (event.key === "Tab") {
      close(false);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      items[(index + delta + items.length) % items.length]?.focus({
        preventScroll: true,
      });
    } else if (event.key === "Home") {
      event.preventDefault();
      items[0]?.focus({ preventScroll: true });
    } else if (event.key === "End") {
      event.preventDefault();
      items[items.length - 1]?.focus({ preventScroll: true });
    }
  };

  const renderItem = (item: MenuItem) => (
    <button
      key={item.id}
      type="button"
      role={item.checked === undefined ? "menuitem" : "menuitemcheckbox"}
      aria-checked={item.checked}
      aria-label={item.ariaLabel}
      className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm transition focus-visible:bg-hover focus-visible:outline-none ${
        item.danger
          ? "font-medium text-danger hover:bg-danger-soft"
          : "text-ink-soft hover:bg-hover"
      }`}
      onClick={() => {
        close(false);
        item.run();
      }}
    >
      <span className="text-muted">{item.icon}</span>
      <span className="flex-1">{item.label}</span>
      {item.checked && (
        <Check size={14} className="text-accent" aria-hidden="true" />
      )}
    </button>
  );

  return (
    <div className="relative ml-auto shrink-0">
      <button
        ref={buttonRef}
        type="button"
        className="btn btn-soft !px-2.5 sm:!px-3.5"
        aria-label={t("Board menu")}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" && !open) {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        <LayoutDashboard size={14} aria-hidden="true" />
        <span className="hidden min-[430px]:inline">{t("Board")}</span>
        <ChevronDown
          size={14}
          aria-hidden="true"
          className={`hidden min-[430px]:block transition-transform duration-200 ${open ? "rotate-180" : ""}`}
        />
      </button>
      {open && (
        <Portal>
          <button
            type="button"
            aria-hidden="true"
            tabIndex={-1}
            className="fixed inset-0 z-[var(--z-menu-backdrop)] cursor-default bg-ink/20 backdrop-blur-[1px] sm:bg-transparent sm:backdrop-blur-none"
            onClick={() => close()}
          />
          <div
            ref={menuRef}
            role="menu"
            aria-label={t("Board menu")}
            onKeyDown={onMenuKeyDown}
            style={menuStyle}
            className="animate-pop-in scrollbar-thin fixed z-[var(--z-menu)] overflow-y-auto rounded-2xl border border-line bg-raised p-2 shadow-pop sm:rounded-xl"
          >
            {groups.map((group, groupIndex) => (
              <div
                key={group.heading}
                role="group"
                aria-label={group.heading}
                className={
                  groupIndex > 0 ? "mt-1 border-t border-line pt-1" : ""
                }
              >
                <p className="eyebrow px-2.5 pt-1.5 pb-1 !text-muted">
                  {group.heading}
                </p>
                {group.items.map(renderItem)}
              </div>
            ))}
            {boardItems.length > 0 && (
              <div className="mt-1 border-t border-line pt-1">
                {boardItems.map(renderItem)}
              </div>
            )}
          </div>
        </Portal>
      )}
    </div>
  );
}
