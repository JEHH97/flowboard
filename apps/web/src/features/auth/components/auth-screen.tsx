"use client";

import { useI18n } from "../../../shared/lib/i18n";
import { useEffect, useState } from "react";
import { ArrowRight, Moon, Play, Sun } from "lucide-react";
import Logo from "../../../shared/ui/logo";
import type { User } from "../../../shared/lib/board-types";
import { request } from "../../../shared/lib/board-api";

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
  const { t, locale } = useI18n();
  const [mode, setMode] = useState<"login" | "register" | "forgot" | "check">(
    "login",
  );
  const [checkKind, setCheckKind] = useState<"register" | "forgot">("register");
  const [authEmailEnabled, setAuthEmailEnabled] = useState<boolean | null>(
    null,
  );
  const [notice, setNotice] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    request<{ authEmailEnabled: boolean }>("/auth/capabilities")
      .then((value) => setAuthEmailEnabled(value.authEmailEnabled))
      .catch(() => setAuthEmailEnabled(false));
  }, []);

  async function run(action: () => Promise<unknown>) {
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
          className={mode === "check" ? "hidden" : "grid gap-4"}
          onSubmit={(event) => {
            event.preventDefault();
            if (mode === "check") return;
            void run(async () => {
              if (mode === "login") return onLogin(email.trim(), password);
              if (mode === "forgot") {
                await request("/auth/forgot-password", {
                  method: "POST",
                  body: JSON.stringify({ email: email.trim(), locale }),
                });
                setCheckKind("forgot");
                setMode("check");
                return;
              }
              if (authEmailEnabled) {
                await request("/auth/register", {
                  method: "POST",
                  body: JSON.stringify({
                    displayName: displayName.trim(),
                    email: email.trim(),
                    locale,
                  }),
                });
                setCheckKind("register");
                setMode("check");
                return;
              }
              return onRegister(displayName.trim(), email.trim(), password);
            });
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
          {mode !== "forgot" && !(mode === "register" && authEmailEnabled) && (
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
                minLength={10}
                maxLength={128}
                placeholder={t("At least 10 characters")}
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>
          )}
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
                : mode === "forgot"
                  ? t("Send reset link")
                  : authEmailEnabled
                    ? t("Email me an activation link")
                    : t("Create my workspace")}
            <ArrowRight size={16} aria-hidden="true" />
          </button>
        </form>
        {mode === "check" && (
          <div className="mt-5 space-y-3" role="status">
            <p className="rounded-xl bg-accent-soft px-3.5 py-2.5 text-sm font-medium">
              {t(
                "Check your email. If this address can use Flowboard, we sent the next step there.",
              )}
            </p>
            {notice && <p className="text-sm text-muted">{notice}</p>}
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="btn btn-soft"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await request(
                      checkKind === "forgot"
                        ? "/auth/forgot-password"
                        : "/auth/resend-verification",
                      {
                        method: "POST",
                        body: JSON.stringify({ email: email.trim(), locale }),
                      },
                    );
                    setNotice(
                      t(
                        "If the address is eligible, another email is on its way.",
                      ),
                    );
                  })
                }
              >
                {t("Resend email")}
              </button>
              <button
                type="button"
                className="btn btn-soft"
                onClick={() => setMode("login")}
              >
                {t("Back to sign in")}
              </button>
            </div>
          </div>
        )}
        {mode === "login" && authEmailEnabled && (
          <button
            type="button"
            className="mt-4 text-sm font-semibold text-accent hover:underline"
            onClick={() => setMode("forgot")}
          >
            {t("Forgot your password?")}
          </button>
        )}
        {mode === "login" && authEmailEnabled === false && (
          <p className="mt-4 text-xs leading-relaxed text-muted">
            {t(
              "Email verification and password reset are unavailable because this instance has no email configured.",
            )}
          </p>
        )}
        {mode === "forgot" && (
          <button
            type="button"
            className="mt-4 text-sm font-semibold text-accent hover:underline"
            onClick={() => setMode("login")}
          >
            {t("Back to sign in")}
          </button>
        )}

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
