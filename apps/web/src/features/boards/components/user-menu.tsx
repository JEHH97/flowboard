"use client";

import { useEffect, useRef, useState } from "react";
import {
  Check,
  KeyRound,
  Languages,
  ListTodo,
  LogOut,
  Moon,
  Settings,
  Sun,
  UserRound,
} from "lucide-react";
import Avatar from "../../../shared/ui/avatar";
import { Dialog } from "../../../shared/ui/dialogs";
import { Portal, useAnchoredMenu } from "../../../shared/ui/overlay";
import { request } from "../../../shared/lib/board-api";
import { useI18n, type Locale } from "../../../shared/lib/i18n";
import type { User } from "../../../shared/lib/board-types";

export type UserMenuActions = {
  onOpenMyTasks: () => void;
  onOpenSettings: () => void;
  onUserChange: (user: User) => void;
  onLogout: () => void;
  locale: Locale;
  onLocaleChange: (locale: Locale) => void;
  dark: boolean;
  onToggleTheme: () => void;
};

/**
 * Functional user menu behind the avatar (topbar) and the sidebar
 * user block: identity, My tasks, language/theme preferences,
 * account settings (profile + password), API settings and sign out.
 * Language lives here (and in Account settings), not in the topbar:
 * it is a personal preference, not board chrome. The menu renders
 * in a portal so board cards can never paint over it.
 */
export function UserMenu({
  user,
  variant,
  actions,
}: {
  user: User;
  variant: "avatar" | "sidebar";
  actions: UserMenuActions;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuStyle = useAnchoredMenu(open, buttonRef, {
    width: 288,
    align: variant === "avatar" ? "right" : "left",
    placement: variant === "avatar" ? "below" : "above",
    estimatedHeight: 400,
    onEscape: () => close(),
  });

  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) buttonRef.current?.focus({ preventScroll: true });
  };

  useEffect(() => {
    if (open)
      menuRef.current
        ?.querySelector<HTMLElement>('[role="menuitem"]')
        ?.focus({ preventScroll: true });
  }, [open]);

  const onMenuKeyDown = (event: React.KeyboardEvent) => {
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLElement>(
        '[role="menuitem"], [role="menuitemradio"]',
      ) ?? [],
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

  const item = (
    label: string,
    icon: React.ReactNode,
    run: () => void,
    danger = false,
  ) => (
    <button
      type="button"
      role="menuitem"
      className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm transition focus-visible:bg-hover focus-visible:outline-none ${
        danger
          ? "font-medium text-danger hover:bg-danger-soft"
          : "text-ink-soft hover:bg-hover"
      }`}
      onClick={() => {
        close(false);
        run();
      }}
    >
      <span className="text-muted">{icon}</span>
      <span className="flex-1">{label}</span>
    </button>
  );

  return (
    <div className="relative shrink-0">
      {variant === "avatar" ? (
        <button
          ref={buttonRef}
          type="button"
          className="avatar-btn rounded-full transition hover:ring-2 hover:ring-accent/40 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
          aria-label={`${t("Account")}: ${user.displayName}`}
          aria-haspopup="menu"
          aria-expanded={open}
          title={user.displayName}
          onClick={() => setOpen((value) => !value)}
        >
          <Avatar name={user.displayName} seed={user.id} size="sm" />
        </button>
      ) : (
        <button
          ref={buttonRef}
          type="button"
          className="flex min-w-0 flex-1 items-center gap-3 rounded-xl px-1 py-1 text-left transition hover:bg-hover focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
          aria-label={`${t("Account")}: ${user.displayName}`}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          <Avatar name={user.displayName} seed={user.id} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-bold">
              {user.displayName}
            </span>
            <span className="block truncate text-xs text-muted">
              {user.email}
            </span>
          </span>
        </button>
      )}
      {open && (
        <Portal>
          <button
            type="button"
            aria-hidden="true"
            tabIndex={-1}
            className="fixed inset-0 z-[var(--z-menu-backdrop)] cursor-default"
            onClick={() => close()}
          />
          <div
            ref={menuRef}
            role="menu"
            aria-label={t("Account")}
            onKeyDown={onMenuKeyDown}
            style={menuStyle}
            className="animate-pop-in scrollbar-thin fixed z-[var(--z-menu)] overflow-y-auto rounded-2xl border border-line bg-raised p-2 shadow-pop sm:rounded-xl"
          >
            <div className="flex items-center gap-3 px-2.5 py-2">
              <Avatar name={user.displayName} seed={user.id} />
              <div className="min-w-0">
                <p className="truncate text-sm font-bold">{user.displayName}</p>
                <p className="truncate text-xs text-muted">{user.email}</p>
              </div>
            </div>
            <div className="mt-1 border-t border-line pt-1">
              {item(
                t("My tasks"),
                <ListTodo size={15} aria-hidden="true" />,
                actions.onOpenMyTasks,
              )}
              {item(
                t("Account settings"),
                <UserRound size={15} aria-hidden="true" />,
                () => setProfileOpen(true),
              )}
              {item(
                t("Settings"),
                <Settings size={15} aria-hidden="true" />,
                actions.onOpenSettings,
              )}
            </div>
            <div className="mt-1 border-t border-line pt-1">
              <div className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm text-ink-soft">
                <span className="text-muted">
                  <Languages size={15} aria-hidden="true" />
                </span>
                <span className="flex-1">{t("Language")}</span>
                <LanguagePills
                  locale={actions.locale}
                  onChange={actions.onLocaleChange}
                  inMenu
                />
              </div>
              {item(
                t("Toggle color theme"),
                actions.dark ? (
                  <Sun size={15} aria-hidden="true" />
                ) : (
                  <Moon size={15} aria-hidden="true" />
                ),
                actions.onToggleTheme,
              )}
            </div>
            <div className="mt-1 border-t border-line pt-1">
              {item(
                t("Sign out"),
                <LogOut size={15} aria-hidden="true" />,
                actions.onLogout,
                true,
              )}
            </div>
          </div>
        </Portal>
      )}
      {profileOpen && (
        <ProfileDialog
          user={user}
          locale={actions.locale}
          onLocaleChange={actions.onLocaleChange}
          onClose={() => setProfileOpen(false)}
          onUserChange={actions.onUserChange}
        />
      )}
    </div>
  );
}

function ProfileDialog({
  user,
  locale,
  onLocaleChange,
  onClose,
  onUserChange,
}: {
  user: User;
  locale: Locale;
  onLocaleChange: (locale: Locale) => void;
  onClose: () => void;
  onUserChange: (user: User) => void;
}) {
  const { t } = useI18n();
  const [displayName, setDisplayName] = useState(user.displayName);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  const run = async (work: () => Promise<string>) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      setNotice(await work());
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : t("Something went wrong"),
      );
    } finally {
      setBusy(false);
    }
  };

  const isDemo = Boolean(user.isDemo);
  return (
    <Dialog open title={t("Account settings")} onClose={onClose}>
      <div className="space-y-5">
        <div>
          <p className="text-sm font-bold">{user.displayName}</p>
          <p className="text-xs text-muted">{user.email}</p>
          {!isDemo && (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-muted-surface px-2.5 py-1 text-xs font-semibold">
                {user.emailVerified
                  ? t("Email verified")
                  : user.authEmailEnabled
                    ? t("Email not verified")
                    : t("Email verification unavailable")}
              </span>
              {user.authEmailEnabled && !user.emailVerified && (
                <button
                  type="button"
                  className="btn btn-soft"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await request("/auth/resend-verification", {
                        method: "POST",
                        body: JSON.stringify({ email: user.email, locale }),
                      });
                      return t(
                        "If the address is eligible, another email is on its way.",
                      );
                    })
                  }
                >
                  {t("Resend email")}
                </button>
              )}
            </div>
          )}
          {!isDemo && !user.authEmailEnabled && (
            <p className="mt-2 text-xs leading-relaxed text-muted">
              {t(
                "Email verification and password reset are unavailable because this instance has no email configured.",
              )}
            </p>
          )}
        </div>
        {isDemo && (
          <p
            className="rounded-xl bg-accent-soft p-3 text-sm font-medium"
            role="note"
          >
            {t("Demo account settings are read-only")}
          </p>
        )}
        <div className="flex items-center justify-between gap-3">
          <p className="flex items-center gap-2 text-sm font-semibold">
            <Languages size={15} aria-hidden="true" /> {t("Language")}
          </p>
          <LanguagePills locale={locale} onChange={onLocaleChange} />
        </div>
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            void run(async () => {
              const updated = await request<User>("/auth/profile", {
                method: "PATCH",
                body: JSON.stringify({ displayName }),
              });
              onUserChange(updated);
              return t("Profile updated");
            });
          }}
        >
          <label className="block text-sm font-semibold" htmlFor="profile-name">
            {t("Display name")}
          </label>
          <div className="flex gap-2">
            <input
              id="profile-name"
              className="input flex-1"
              disabled={isDemo}
              value={displayName}
              maxLength={100}
              required
              onChange={(event) => setDisplayName(event.target.value)}
            />
            <button
              type="submit"
              className="btn btn-primary"
              disabled={busy || isDemo}
            >
              {t("Save")}
            </button>
          </div>
        </form>
        <form
          className="space-y-2 border-t border-line pt-4"
          onSubmit={(event) => {
            event.preventDefault();
            void run(async () => {
              await request("/auth/change-password", {
                method: "POST",
                body: JSON.stringify({ currentPassword, newPassword }),
              });
              setCurrentPassword("");
              setNewPassword("");
              return t("Password changed. Other sessions were signed out.");
            });
          }}
        >
          <p className="flex items-center gap-2 text-sm font-semibold">
            <KeyRound size={15} aria-hidden="true" /> {t("Change password")}
          </p>
          <label className="sr-only" htmlFor="profile-current-password">
            {t("Current password")}
          </label>
          <input
            id="profile-current-password"
            className="input w-full"
            disabled={isDemo}
            type="password"
            autoComplete="current-password"
            placeholder={t("Current password")}
            value={currentPassword}
            required
            onChange={(event) => setCurrentPassword(event.target.value)}
          />
          <label className="sr-only" htmlFor="profile-new-password">
            {t("New password")}
          </label>
          <input
            id="profile-new-password"
            className="input w-full"
            disabled={isDemo}
            type="password"
            autoComplete="new-password"
            placeholder={t("New password")}
            value={newPassword}
            minLength={10}
            maxLength={128}
            required
            onChange={(event) => setNewPassword(event.target.value)}
          />
          <button
            type="submit"
            className="btn btn-soft"
            disabled={busy || isDemo}
          >
            {t("Change password")}
          </button>
        </form>
        {error && (
          <p role="alert" className="text-sm font-medium text-danger">
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="text-sm font-medium text-accent-strong">
            {notice}
          </p>
        )}
      </div>
    </Dialog>
  );
}

/** ES/EN segmented selector; the current language is checked. */
function LanguagePills({
  locale,
  onChange,
  inMenu = false,
}: {
  locale: Locale;
  onChange: (locale: Locale) => void;
  inMenu?: boolean;
}) {
  const { t } = useI18n();
  return (
    <span
      className="inline-flex rounded-full bg-muted-surface p-0.5 ring-1 ring-line"
      role="group"
      aria-label={t("Language")}
    >
      {(
        [
          ["es", "ES", t("Spanish")],
          ["en", "EN", t("English")],
        ] as const
      ).map(([value, code, name]) => (
        <button
          key={value}
          type="button"
          role={inMenu ? "menuitemradio" : undefined}
          aria-checked={inMenu ? locale === value : undefined}
          aria-pressed={inMenu ? undefined : locale === value}
          aria-label={name}
          className={`lang-pill inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-bold tracking-wider transition focus-visible:outline-none ${
            locale === value
              ? "bg-surface text-ink shadow-sm ring-1 ring-line"
              : "text-muted hover:text-ink"
          }`}
          onClick={() => onChange(value)}
        >
          {locale === value && <Check size={11} aria-hidden="true" />}
          {code}
        </button>
      ))}
    </span>
  );
}
