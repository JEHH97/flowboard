"use client";

import { useI18n } from "../../../shared/lib/i18n";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { ApiError, request } from "../../../shared/lib/board-api";
import Logo from "../../../shared/ui/logo";
import { Moon, Sun } from "lucide-react";

const API = "/api";

export default function InviteAcceptance() {
  const { t, locale } = useI18n();
  const { token } = useParams<{ token: string }>();
  const [mode, setMode] = useState<"login" | "register">("login");
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState(t("Checking your invitation…"));
  const [accepted, setAccepted] = useState(false);
  const [needsAuth, setNeedsAuth] = useState(false);
  const [busy, setBusy] = useState(false);
  const [authEmailEnabled, setAuthEmailEnabled] = useState(false);
  const [checkEmail, setCheckEmail] = useState(false);
  const [verifyEmail, setVerifyEmail] = useState("");
  const [dark, setDark] = useState(
    () =>
      typeof window !== "undefined" &&
      (window.localStorage.getItem("flowboard-theme") === "dark" ||
        (!window.localStorage.getItem("flowboard-theme") &&
          window.matchMedia("(prefers-color-scheme: dark)").matches)),
  );
  useEffect(() => {
    request<{ authEmailEnabled: boolean }>("/auth/capabilities")
      .then((value) => setAuthEmailEnabled(value.authEmailEnabled))
      .catch(() => setAuthEmailEnabled(false));
  }, []);
  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
  }, [dark]);

  const acceptInvite = useCallback(async () => {
    try {
      // request() transparently refreshes an expired access token first.
      const result = await request<{ accepted?: boolean; needsAuth?: boolean }>(
        `/invites/${encodeURIComponent(token)}/accept`,
        {
          method: "POST",
          body: JSON.stringify({}),
        },
      );
      if (result.needsAuth) {
        setNeedsAuth(true);
        setMessage(
          t(
            "Sign in — or create your account — with the email address that received this invitation.",
          ),
        );
        return false;
      }
      setAccepted(true);
      setNeedsAuth(false);
      setMessage(t("You’re in. The shared board is ready."));
      return true;
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        setNeedsAuth(true);
        setMessage(
          t(
            "Sign in — or create your account — with the email address that received this invitation.",
          ),
        );
        return false;
      }
      if (error instanceof ApiError && error.code === "EMAIL_NOT_VERIFIED") {
        const me = await request<{ email: string } | null>("/auth/me").catch(
          () => null,
        );
        setNeedsAuth(false);
        setVerifyEmail(me?.email ?? email);
        setMessage(t("Verify your email before accepting this invitation."));
        return false;
      }
      if (error instanceof ApiError) {
        setNeedsAuth(false);
        setMessage(
          t("This invitation is invalid, expired, or meant for another email."),
        );
        return false;
      }
      setNeedsAuth(true);
      setMessage(t("Could not reach the service. Please try again."));
      return false;
    }
  }, [email, t, token]);

  useEffect(() => {
    void acceptInvite();
  }, [acceptInvite]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      if (mode === "register" && authEmailEnabled) {
        await request("/auth/register", {
          method: "POST",
          body: JSON.stringify({
            displayName: displayName.trim(),
            email: email.trim(),
            locale,
          }),
        });
        setCheckEmail(true);
        setNeedsAuth(false);
        setMessage(
          t(
            "Check your email to activate your account, then open this invitation again.",
          ),
        );
        return;
      }
      const response = await fetch(
        `${API}/auth/${mode === "login" ? "login" : "register"}`,
        {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(
            mode === "login"
              ? { email: email.trim(), password }
              : {
                  displayName: displayName.trim(),
                  email: email.trim(),
                  password,
                },
          ),
        },
      );
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as {
          error?: string;
        };
        setMessage(
          (body.error ? t(body.error) : undefined) ??
            (mode === "login"
              ? t("Check your sign-in details, then try the invitation again.")
              : t("Could not create your account. Try signing in instead.")),
        );
        return;
      }
      await acceptInvite();
    } catch {
      setMessage(t("Could not reach the service. Please try again."));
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
        <div className="mb-6">
          <Logo size={40} wordmarkClassName="text-[1.375rem]" />
        </div>
        <p className="eyebrow">{t("A shared space is waiting")}</p>
        <h1 className="font-display mt-1.5 text-[1.75rem] leading-[1.12] font-bold tracking-[-0.03em] text-ink">
          {accepted ? t("Welcome aboard.") : t("Join the board.")}
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-muted" role="status">
          {message}
        </p>
        {needsAuth && !accepted && (
          <>
            <div
              className="mt-6 grid grid-cols-2 rounded-xl bg-muted-surface p-1"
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
                  onClick={() => setMode(value)}
                >
                  {value === "login" ? t("Sign in") : t("Create account")}
                </button>
              ))}
            </div>
            <form onSubmit={submit} className="mt-4 grid gap-4">
              {mode === "register" && (
                <label className="field-label">
                  {t("Your name")}{" "}
                  <input
                    type="text"
                    className="input"
                    autoComplete="name"
                    maxLength={100}
                    value={displayName}
                    onChange={(event) => setDisplayName(event.target.value)}
                    required
                  />
                </label>
              )}
              <label className="field-label">
                {t("Email")}{" "}
                <input
                  type="email"
                  className="input"
                  autoComplete="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  required
                />
              </label>
              {!(mode === "register" && authEmailEnabled) && (
                <label className="field-label">
                  {t("Password")}{" "}
                  <input
                    type="password"
                    className="input"
                    autoComplete={
                      mode === "login" ? "current-password" : "new-password"
                    }
                    minLength={10}
                    maxLength={128}
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    required
                  />
                </label>
              )}
              <button className="btn btn-primary w-full !py-3" disabled={busy}>
                {busy
                  ? t("Joining…")
                  : mode === "login"
                    ? t("Sign in and accept invitation")
                    : authEmailEnabled
                      ? t("Email me an activation link")
                      : t("Create account and accept invitation")}
              </button>
            </form>
          </>
        )}
        {(checkEmail || verifyEmail) && !accepted && (
          <button
            type="button"
            className="btn btn-soft mt-5"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              request("/auth/resend-verification", {
                method: "POST",
                body: JSON.stringify({
                  email: (verifyEmail || email).trim(),
                  locale,
                }),
              })
                .then(() =>
                  setMessage(
                    t(
                      "If the address is eligible, another email is on its way.",
                    ),
                  ),
                )
                .catch(() =>
                  setMessage(
                    t("Could not reach the service. Please try again."),
                  ),
                )
                .finally(() => setBusy(false));
            }}
          >
            {t("Resend email")}
          </button>
        )}
        <a
          className="mt-5 inline-block text-sm font-semibold text-accent hover:underline"
          href="/"
        >
          {t("Back to Flowboard")}{" "}
        </a>
      </section>
    </main>
  );
}
