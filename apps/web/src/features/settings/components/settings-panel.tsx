"use client";
import { useCallback, useEffect, useState } from "react";
import { KeyRound, Trash2, Webhook, X, Zap } from "lucide-react";
import { request } from "../../../shared/lib/board-api";
import type { Board } from "../../../shared/lib/board-types";
import { useI18n } from "../../../shared/lib/i18n";

interface Token {
  id: string;
  name: string;
  scopes: string[];
  expiresAt: string | null;
  revokedAt: string | null;
}
interface Hook {
  id: string;
  url: string;
  events: string[];
  enabled: boolean;
  lastStatus: number | null;
}
interface Button {
  id: string;
  name: string;
  action: { type: string };
}

export default function SettingsPanel({
  open,
  board,
  isDemo = false,
  onClose,
}: {
  open: boolean;
  board: Board | null;
  /** Demo account: settings stay visible but read-only. */
  isDemo?: boolean;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [tokens, setTokens] = useState<Token[]>([]);
  const [hooks, setHooks] = useState<Hook[]>([]);
  const [buttons, setButtons] = useState<Button[]>([]);
  const [tokenName, setTokenName] = useState("");
  const [newToken, setNewToken] = useState("");
  const [hookUrl, setHookUrl] = useState("");
  const [newSecret, setNewSecret] = useState("");
  const [buttonName, setButtonName] = useState("");
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    setTokens((await request<{ items: Token[] }>("/api-tokens")).items);
    if (board) {
      // Webhooks are owner-only on the API; non-owners get a notice
      // in the panel instead of a failed request.
      if (board.role === "owner") {
        setHooks(
          (await request<{ items: Hook[] }>(`/boards/${board.id}/webhooks`))
            .items,
        );
      } else {
        setHooks([]);
      }
      setButtons(
        (await request<{ items: Button[] }>(`/boards/${board.id}/card-buttons`))
          .items,
      );
    }
  }, [board]);
  useEffect(() => {
    if (open) void load().catch((e: Error) => setError(e.message));
  }, [open, load]);
  if (!open) return null;
  const canManageWebhooks = board?.role === "owner";
  const run = async (fn: () => Promise<void>) => {
    setError("");
    try {
      await fn();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
    }
  };
  return (
    <div
      className="fixed inset-0 z-[var(--z-drawer)] flex justify-end bg-black/35"
      onClick={onClose}
    >
      <aside
        className="drawer-panel animate-pop-in flex h-full w-full max-w-md flex-col bg-raised shadow-pop"
        role="dialog"
        aria-modal="true"
        aria-label={t("Settings")}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between px-5 pt-5 pb-3">
          <h2 className="text-lg font-bold">{t("Settings")}</h2>
          <button
            className="icon-btn"
            onClick={onClose}
            aria-label={t("Close")}
          >
            <X size={18} />
          </button>
        </div>
        <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-5 pb-5">
          {isDemo && (
            <p
              className="mb-4 rounded-xl bg-accent-soft p-3 text-sm font-medium"
              role="note"
            >
              {t("Demo account settings are read-only")}
            </p>
          )}
          {error && (
            <p className="mb-3 text-sm text-danger" role="alert">
              {error}
            </p>
          )}
          <section className="mb-6">
            <h3 className="mb-2 flex items-center gap-2 font-bold">
              <KeyRound size={16} /> {t("API tokens")}
            </h3>
            <p className="mb-2 text-sm text-muted">
              {t(
                "Personal tokens for /api/v1. Shown once, expire after 90 days; revoke any time.",
              )}
            </p>
            <div className="flex gap-2">
              <input
                className="input flex-1"
                disabled={isDemo}
                value={tokenName}
                onChange={(e) => setTokenName(e.target.value)}
                placeholder={t("Token name")}
                aria-label={t("Token name")}
              />
              <button
                className="btn btn-primary"
                disabled={isDemo}
                onClick={() =>
                  void run(async () => {
                    const created = await request<{ token: string }>(
                      "/api-tokens",
                      {
                        method: "POST",
                        body: JSON.stringify({
                          name: tokenName || "API token",
                          scopes: ["read", "write"],
                        }),
                      },
                    );
                    setNewToken(created.token);
                    setTokenName("");
                  })
                }
              >
                {t("Create")}
              </button>
            </div>
            {newToken && (
              <p className="mt-2 rounded-xl bg-accent-soft p-3 font-mono text-xs break-all">
                {newToken}
              </p>
            )}
            <ul className="mt-3 space-y-2">
              {tokens.map((token) => (
                <li
                  key={token.id}
                  className="flex items-center gap-2 rounded-xl border border-line px-3 py-2 text-sm"
                >
                  <span className="flex-1 font-semibold">
                    {token.name}{" "}
                    <span className="text-muted">
                      ({token.scopes.join(", ")})
                      {token.expiresAt
                        ? ` · ${t("expires")} ${token.expiresAt.slice(0, 10)}`
                        : ""}
                      {token.revokedAt ? t(" · revoked") : ""}
                    </span>
                  </span>
                  {!token.revokedAt && (
                    <button
                      className="icon-btn"
                      disabled={isDemo}
                      aria-label={t("Revoke token")}
                      onClick={() =>
                        void run(async () => {
                          await request(`/api-tokens/${token.id}`, {
                            method: "DELETE",
                          });
                        })
                      }
                    >
                      <Trash2 size={15} />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </section>
          {board && (
            <>
              <section className="mb-6">
                <h3 className="mb-2 flex items-center gap-2 font-bold">
                  <Webhook size={16} /> {t("Webhooks")}{" "}
                </h3>
                <p className="mb-2 text-sm text-muted">
                  {t(
                    "Signed HTTPS POSTs for board activity. Private addresses are blocked.",
                  )}
                </p>
                {!canManageWebhooks && (
                  <p
                    className="rounded-xl bg-muted-surface p-3 text-sm font-medium"
                    role="note"
                  >
                    {t("Only the board owner can manage webhooks")}
                  </p>
                )}
                {canManageWebhooks && (
                  <>
                    <div className="flex gap-2">
                      <input
                        className="input flex-1"
                        disabled={isDemo}
                        value={hookUrl}
                        onChange={(e) => setHookUrl(e.target.value)}
                        placeholder="https://example.com/hook"
                        aria-label={t("Webhook URL")}
                      />
                      <button
                        className="btn btn-primary"
                        disabled={isDemo}
                        onClick={() =>
                          void run(async () => {
                            const created = await request<{ secret: string }>(
                              `/boards/${board.id}/webhooks`,
                              {
                                method: "POST",
                                body: JSON.stringify({
                                  url: hookUrl,
                                  events: ["*"],
                                }),
                              },
                            );
                            setNewSecret(created.secret);
                            setHookUrl("");
                          })
                        }
                      >
                        {t("Add")}
                      </button>
                    </div>
                    {newSecret && (
                      <p className="mt-2 rounded-xl bg-accent-soft p-3 font-mono text-xs break-all">
                        {t("secret:")} {newSecret}
                      </p>
                    )}
                    <ul className="mt-3 space-y-2">
                      {hooks.map((hook) => (
                        <li
                          key={hook.id}
                          className="flex items-center gap-2 rounded-xl border border-line px-3 py-2 text-sm"
                        >
                          <span className="min-w-0 flex-1 truncate font-semibold">
                            {hook.url}
                          </span>
                          <button
                            className="icon-btn"
                            disabled={isDemo}
                            aria-label={t("Delete webhook")}
                            onClick={() =>
                              void run(async () => {
                                await request(
                                  `/boards/${board.id}/webhooks/${hook.id}`,
                                  { method: "DELETE" },
                                );
                              })
                            }
                          >
                            <Trash2 size={15} />
                          </button>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </section>
              <section>
                <h3 className="mb-2 flex items-center gap-2 font-bold">
                  <Zap size={16} /> {t("Card buttons")}
                </h3>
                <div className="flex gap-2">
                  <input
                    className="input flex-1"
                    disabled={isDemo}
                    value={buttonName}
                    onChange={(e) => setButtonName(e.target.value)}
                    placeholder={t("e.g. Mark urgent")}
                    aria-label={t("Card button name")}
                  />
                  <button
                    className="btn btn-primary"
                    disabled={isDemo}
                    onClick={() =>
                      void run(async () => {
                        await request(`/boards/${board.id}/card-buttons`, {
                          method: "POST",
                          body: JSON.stringify({
                            name: buttonName || "Mark urgent",
                            action: {
                              type: "set_priority",
                              priority: "urgent",
                            },
                          }),
                        });
                        setButtonName("");
                      })
                    }
                  >
                    {t("Add")}
                  </button>
                </div>
                <ul className="mt-3 space-y-2">
                  {buttons.map((button) => (
                    <li
                      key={button.id}
                      className="flex items-center gap-2 rounded-xl border border-line px-3 py-2 text-sm"
                    >
                      <span className="flex-1 font-semibold">
                        {button.name}{" "}
                        <span className="text-muted">
                          ({button.action.type})
                        </span>
                      </span>
                      <button
                        className="icon-btn"
                        disabled={isDemo}
                        aria-label={t("Delete card button")}
                        onClick={() =>
                          void run(async () => {
                            await request(
                              `/boards/${board.id}/card-buttons/${button.id}`,
                              { method: "DELETE" },
                            );
                          })
                        }
                      >
                        <Trash2 size={15} />
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            </>
          )}
        </div>
      </aside>
    </div>
  );
}
