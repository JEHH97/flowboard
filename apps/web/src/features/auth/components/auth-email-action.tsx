"use client";

import { useEffect, useState } from "react";
import { Moon, Sun } from "lucide-react";
import { useI18n } from "../../../shared/lib/i18n";
import { request } from "../../../shared/lib/board-api";
import Logo from "../../../shared/ui/logo";

export default function AuthEmailAction({
  kind,
}: {
  kind: "verify" | "reset";
}) {
  const { t, locale } = useI18n();
  const [token, setToken] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");
  const [dark, setDark] = useState(
    () =>
      typeof window !== "undefined" &&
      (window.localStorage.getItem("flowboard-theme") === "dark" ||
        (!window.localStorage.getItem("flowboard-theme") &&
          window.matchMedia("(prefers-color-scheme: dark)").matches)),
  );

  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
  }, [dark]);
  useEffect(() => {
    const value = new URLSearchParams(window.location.hash.slice(1)).get(
      "token",
    );
    setToken(value ?? "");
    window.history.replaceState(null, "", window.location.pathname);
  }, []);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (password && password !== confirm) {
      setError(t("Passwords do not match."));
      return;
    }
    setBusy(true);
    setError("");
    try {
      await request(
        kind === "verify" ? "/auth/verify-email" : "/auth/reset-password",
        {
          method: "POST",
          body: JSON.stringify({
            token,
            locale,
            ...(password ? { password } : {}),
            ...(currentPassword ? { currentPassword } : {}),
          }),
        },
      );
      setDone(true);
      setPassword("");
      setConfirm("");
      setCurrentPassword("");
    } catch {
      setError(
        t(
          "This link is invalid or expired. Request a new email and try again.",
        ),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="relative grid min-h-dvh place-items-center bg-bg px-4 pt-[max(4.75rem,calc(env(safe-area-inset-top)+4rem))] pb-[max(2.5rem,env(safe-area-inset-bottom))] text-ink">
      <button
        type="button"
        className="icon-btn auth-theme-btn fixed top-[max(1rem,env(safe-area-inset-top))] right-[max(1rem,env(safe-area-inset-right))] z-10 h-11 w-11 bg-surface shadow-card ring-1 ring-line"
        aria-label={t("Toggle color theme")}
        onClick={() => {
          const next = !dark;
          setDark(next);
          document.documentElement.classList.toggle("dark", next);
          window.localStorage.setItem(
            "flowboard-theme",
            next ? "dark" : "light",
          );
        }}
      >
        {dark ? <Sun size={17} /> : <Moon size={17} />}
      </button>
      <section className="animate-pop-in w-full max-w-md rounded-3xl border border-line bg-surface p-8 shadow-pop sm:p-10">
        <Logo size={40} wordmarkClassName="text-[1.375rem]" />
        <p className="eyebrow mt-6">
          {kind === "verify" ? t("Email verification") : t("Password reset")}
        </p>
        <h1 className="font-display mt-1.5 text-[1.75rem] leading-[1.12] font-bold tracking-[-0.03em]">
          {done
            ? t("You are ready to sign in.")
            : kind === "verify"
              ? t("Verify your email.")
              : t("Choose a new password.")}
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-muted" role="status">
          {done
            ? t("Your email is verified. Sign in to open your workspace.")
            : kind === "verify"
              ? t(
                  "New accounts create their password here. Existing accounts can confirm with their current password, or stay signed in and continue.",
                )
              : t(
                  "This link works once. Other sessions and API tokens will be signed out.",
                )}
        </p>
        {!done && (
          <form className="mt-6 grid gap-4" onSubmit={submit}>
            <label className="field-label">
              {kind === "verify"
                ? t("Create password (new accounts)")
                : t("New password")}{" "}
              <input
                className="input"
                type="password"
                autoComplete="new-password"
                minLength={10}
                maxLength={128}
                required={kind === "reset"}
                placeholder={t("At least 10 characters")}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>
            {(kind === "reset" || password) && (
              <label className="field-label">
                {t("Confirm password")}{" "}
                <input
                  className="input"
                  type="password"
                  autoComplete="new-password"
                  minLength={10}
                  maxLength={128}
                  required
                  value={confirm}
                  onChange={(event) => setConfirm(event.target.value)}
                />
              </label>
            )}
            {kind === "verify" && !password && (
              <label className="field-label">
                {t("Current password (existing accounts)")}{" "}
                <input
                  className="input"
                  type="password"
                  autoComplete="current-password"
                  maxLength={128}
                  value={currentPassword}
                  onChange={(event) => setCurrentPassword(event.target.value)}
                />
              </label>
            )}
            {error && (
              <p
                role="alert"
                className="rounded-xl bg-danger-soft px-3.5 py-2.5 text-sm font-medium text-danger"
              >
                {error}
              </p>
            )}
            <button
              type="submit"
              className="btn btn-primary w-full !py-3"
              disabled={busy || !token}
            >
              {busy
                ? t("One moment…")
                : kind === "verify"
                  ? t("Verify email")
                  : t("Reset password")}
            </button>
          </form>
        )}
        <a
          className="mt-5 inline-block text-sm font-semibold text-accent hover:underline"
          href="/"
        >
          {t("Back to sign in")}
        </a>
      </section>
    </main>
  );
}
