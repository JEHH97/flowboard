"use client";

import { useI18n } from "../../../shared/lib/i18n";
import { useState } from "react";
import { ArrowRight, Moon, Play, Sun } from "lucide-react";
import Logo from "../../../shared/ui/logo";
import type { User } from "../../../shared/lib/board-types";

export default function AuthScreen({
  dark,
  onToggleTheme,
  onLogin,
  onRegister,
  onDemo,
}: {
  dark: boolean;
  onToggleTheme: () => void;
  onLogin: (email: string, password: string) => Promise<User>;
  onRegister: (
    displayName: string,
    email: string,
    password: string,
  ) => Promise<User>;
  onDemo: () => Promise<User>;
}) {
  const { t } = useI18n();
  const [mode, setMode] = useState<"login" | "register">("login");
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function run(action: () => Promise<User>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (err) {
      setError(
        err instanceof Error ? t(err.message) : t("Something went wrong"),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="relative grid min-h-dvh place-items-center overflow-hidden bg-bg px-4 pt-[max(4.75rem,calc(env(safe-area-inset-top)+4rem))] pb-[max(2.5rem,env(safe-area-inset-bottom))]">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-40 -right-40 h-96 w-96 rounded-full bg-accent-soft blur-3xl"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-48 -left-32 h-96 w-96 rounded-full bg-accent-soft/70 blur-3xl"
      />
      <button
        type="button"
        className="icon-btn auth-theme-btn fixed top-[max(1rem,env(safe-area-inset-top))] right-[max(1rem,env(safe-area-inset-right))] z-10 h-11 w-11 bg-surface shadow-card ring-1 ring-line"
        aria-label={t("Toggle color theme")}
        onClick={onToggleTheme}
      >
        {dark ? <Sun size={17} /> : <Moon size={17} />}
      </button>
      <section className="animate-pop-in relative w-full max-w-md rounded-3xl border border-line bg-surface p-8 shadow-pop sm:p-10">
        <div className="mb-7">
          <Logo size={40} wordmarkClassName="text-[1.375rem]" />
          <p className="eyebrow mt-6">{t("A calmer way to collaborate")}</p>
          <h1 className="font-display mt-1.5 text-[1.75rem] leading-[1.12] font-bold tracking-[-0.03em] text-ink">
            {t("Make work flow.")}{" "}
          </h1>
        </div>
        <p className="mb-6 text-sm leading-relaxed text-muted">
          {t(
            "Bring your team, tasks, and momentum into one shared space.",
          )}{" "}
        </p>

        <div
          className="mb-6 grid grid-cols-2 rounded-xl bg-muted-surface p-1"
          role="tablist"
          aria-label={t("Authentication mode")}
        >
          {(["login", "register"] as const).map((value) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={mode === value}
              className={`rounded-lg px-3 py-2 text-sm font-semibold transition ${
                mode === value
                  ? "bg-surface text-ink shadow-card"
                  : "text-muted hover:text-ink"
              }`}
              onClick={() => {
                setMode(value);
                setError("");
              }}
            >
              {value === "login" ? t("Sign in") : t("Create account")}
            </button>
          ))}
        </div>

        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void run(() =>
              mode === "login"
                ? onLogin(email.trim(), password)
                : onRegister(displayName.trim(), email.trim(), password),
            );
          }}
        >
          {mode === "register" && (
            <label className="field-label">
              {t("Your name")}{" "}
              <input
                className="input"
                value={displayName}
                autoComplete="name"
                required
                maxLength={100}
                placeholder="Ada Lovelace"
                onChange={(event) => setDisplayName(event.target.value)}
              />
            </label>
          )}
          <label className="field-label">
            {t("Email")}{" "}
            <input
              className="input"
              type="email"
              value={email}
              autoComplete="email"
              required
              placeholder="you@example.com"
              onChange={(event) => setEmail(event.target.value)}
            />
          </label>
          <label className="field-label">
            {t("Password")}{" "}
            <input
              className="input"
              type="password"
              value={password}
              autoComplete={
                mode === "login" ? "current-password" : "new-password"
              }
              required
              minLength={8}
              placeholder={t("At least 8 characters")}
              onChange={(event) => setPassword(event.target.value)}
            />
          </label>
          {error && (
            <p
              role="alert"
              className="animate-fade-in rounded-xl bg-danger-soft px-3.5 py-2.5 text-sm font-medium text-danger"
            >
              {error}
            </p>
          )}
          <button
            type="submit"
            className="btn btn-primary w-full !py-3"
            disabled={busy}
          >
            {busy
              ? t("One moment…")
              : mode === "login"
                ? t("Open your workspace")
                : t("Create my workspace")}
            <ArrowRight size={16} aria-hidden="true" />
          </button>
        </form>

        <div className="my-5 flex items-center gap-3 text-xs font-semibold text-muted">
          <span className="h-px flex-1 bg-line" />
          {t("or just look around")} <span className="h-px flex-1 bg-line" />
        </div>
        <button
          type="button"
          className="btn btn-soft w-full !py-3"
          disabled={busy}
          onClick={() => void run(onDemo)}
        >
          <Play size={15} aria-hidden="true" /> {t("Try the live demo")}{" "}
        </button>
        <p className="mt-4 text-center text-xs leading-relaxed text-muted">
          {t(
            "Your demo is a private sandbox on this device: add anything, and it is discarded when you sign out.",
          )}{" "}
        </p>
      </section>
    </main>
  );
}
