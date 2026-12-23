"use client";

import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import Logo from "./board/logo";

const API = "/api";

export default function InviteAcceptance() {
  const { token } = useParams<{ token: string }>();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("Checking your invitation…");
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);

  const acceptInvite = useCallback(async () => {
    const response = await fetch(
      `${API}/invites/${encodeURIComponent(token)}/accept`,
      { method: "POST", credentials: "include" },
    );
    if (response.status === 401) {
      setMessage(
        "Sign in with the email address that received this invitation.",
      );
      return false;
    }
    if (!response.ok) {
      setMessage(
        "This invitation is invalid, expired, or meant for another email.",
      );
      return false;
    }
    setAccepted(true);
    setMessage("You’re in. The shared board is ready.");
    return true;
  }, [token]);

  useEffect(() => {
    void acceptInvite();
  }, [acceptInvite]);

  async function signIn(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    try {
      const response = await fetch(`${API}/auth/login`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      if (!response.ok) {
        setMessage(
          "Check your sign-in details, then try the invitation again.",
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
    <main className="grid min-h-screen place-items-center bg-bg px-4 py-10">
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
        {!accepted && (
          <form onSubmit={signIn} className="mt-6 grid gap-4">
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
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
              />
            </label>
            <button className="btn btn-primary w-full !py-3" disabled={busy}>
              {busy ? "Joining…" : "Sign in and accept invitation"}
            </button>
          </form>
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
