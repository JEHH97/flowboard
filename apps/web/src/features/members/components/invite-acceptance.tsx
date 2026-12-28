"use client";

import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { ApiError, request } from "../../../shared/lib/board-api";
import Logo from "../../../shared/ui/logo";

const API = "/api";

export default function InviteAcceptance() {
  const { token } = useParams<{ token: string }>();
  const [mode, setMode] = useState<"login" | "register">("login");
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("Checking your invitation…");
  const [accepted, setAccepted] = useState(false);
  const [needsAuth, setNeedsAuth] = useState(false);
  const [busy, setBusy] = useState(false);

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
          "Sign in — or create your account — with the email address that received this invitation.",
        );
        return false;
      }
      setAccepted(true);
      setNeedsAuth(false);
      setMessage("You’re in. The shared board is ready.");
      return true;
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        setNeedsAuth(true);
        setMessage(
          "Sign in — or create your account — with the email address that received this invitation.",
        );
        return false;
      }
      if (error instanceof ApiError) {
        setNeedsAuth(false);
        setMessage(
          "This invitation is invalid, expired, or meant for another email.",
        );
        return false;
      }
      setNeedsAuth(true);
      setMessage("Could not reach the service. Please try again.");
      return false;
    }
  }, [token]);

  useEffect(() => {
    void acceptInvite();
  }, [acceptInvite]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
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
          body.error ??
            (mode === "login"
              ? "Check your sign-in details, then try the invitation again."
              : "Could not create your account. Try signing in instead."),
        );
        return;
      }
      await acceptInvite();
    } catch {
      setMessage("Could not reach the service. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="grid min-h-screen place-items-center bg-bg px-4 py-10 text-ink">
      <section className="animate-pop-in w-full max-w-md rounded-3xl border border-line bg-surface p-8 shadow-pop sm:p-10">
        <div className="mb-6">
          <Logo size={40} wordmarkClassName="text-[1.375rem]" />
        </div>
        <p className="eyebrow">A shared space is waiting</p>
        <h1 className="font-display mt-1.5 text-[1.75rem] leading-[1.12] font-bold tracking-[-0.03em] text-ink">
          {accepted ? "Welcome aboard." : "Join the board."}
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-muted" role="status">
          {message}
        </p>
        {needsAuth && !accepted && (
          <>
            <div
              className="mt-6 grid grid-cols-2 rounded-xl bg-muted-surface p-1"
              role="tablist"
              aria-label="Authentication mode"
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
                  {value === "login" ? "Sign in" : "Create account"}
                </button>
              ))}
            </div>
            <form onSubmit={submit} className="mt-4 grid gap-4">
              {mode === "register" && (
                <label className="field-label">
                  Your name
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
                Email
                <input
                  type="email"
                  className="input"
                  autoComplete="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  required
                />
              </label>
              <label className="field-label">
                Password
                <input
                  type="password"
                  className="input"
                  autoComplete={
                    mode === "login" ? "current-password" : "new-password"
                  }
                  minLength={8}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  required
                />
              </label>
              <button className="btn btn-primary w-full !py-3" disabled={busy}>
                {busy
                  ? "Joining…"
                  : mode === "login"
                    ? "Sign in and accept invitation"
                    : "Create account and accept invitation"}
              </button>
            </form>
          </>
        )}
        <a
          className="mt-5 inline-block text-sm font-semibold text-accent hover:underline"
          href="/"
        >
          Back to Flowboard
        </a>
      </section>
    </main>
  );
}
