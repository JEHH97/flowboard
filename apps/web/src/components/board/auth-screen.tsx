"use client";

import { useState } from "react";
import { ArrowRight, Moon, Play, Sun } from "lucide-react";
import type { User } from "./types";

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
  const [mode, setMode] = useState<"login" | "register">("login");
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function run(action: () => Promise<User>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="relative grid min-h-screen place-items-center overflow-hidden bg-bg px-4 py-10">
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
        className="icon-btn absolute top-5 right-5 bg-surface shadow-card ring-1 ring-line"
        aria-label="Toggle color theme"
        onClick={onToggleTheme}
      >
        {dark ? <Sun size={17} /> : <Moon size={17} />}
      </button>
      <section className="animate-pop-in relative w-full max-w-md rounded-3xl border border-line bg-surface p-8 shadow-pop sm:p-10">
        <div className="mb-7 flex items-center gap-3">
          <span className="grid h-11 w-11 place-items-center rounded-2xl bg-accent text-2xl font-black text-on-accent shadow-card">
            f
          </span>
          <div>
            <p className="eyebrow">A calmer way to collaborate</p>
            <h1 className="text-2xl font-black tracking-tight text-ink">
              Make work flow.
            </h1>
          </div>
        </div>
        <p className="mb-6 text-sm leading-relaxed text-muted">
          Bring your team, tasks, and momentum into one shared space.
        </p>

        <div
          className="mb-6 grid grid-cols-2 rounded-xl bg-muted-surface p-1"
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
              onClick={() => {
                setMode(value);
                setError("");
              }}
            >
              {value === "login" ? "Sign in" : "Create account"}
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
              Your name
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
            Email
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
            Password
            <input
              className="input"
              type="password"
              value={password}
              autoComplete={
                mode === "login" ? "current-password" : "new-password"
              }
              required
              minLength={8}
              placeholder="At least 8 characters"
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
              ? "One moment…"
              : mode === "login"
                ? "Open your workspace"
                : "Create my workspace"}
            <ArrowRight size={16} aria-hidden="true" />
          </button>
        </form>

        <div className="my-5 flex items-center gap-3 text-xs font-semibold text-muted">
          <span className="h-px flex-1 bg-line" />
          or just look around
          <span className="h-px flex-1 bg-line" />
        </div>
        <button
          type="button"
          className="btn btn-soft w-full !py-3"
          disabled={busy}
          onClick={() => void run(onDemo)}
        >
          <Play size={15} aria-hidden="true" /> Try the live demo
        </button>
        <p className="mt-4 text-center text-xs leading-relaxed text-muted">
          The demo board is shared with other visitors, so changes there are
          public.
        </p>
      </section>
    </main>
  );
}
