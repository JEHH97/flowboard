"use client";

import { useCallback, useEffect, useState } from "react";
import { Download, FileUp, LayoutTemplate, Trash2, X } from "lucide-react";
import { request } from "../../../shared/lib/board-api";
import type { Board } from "../../../shared/lib/board-types";
import { useI18n } from "../../../shared/lib/i18n";
import Select from "../../../shared/ui/select";

interface TemplateRow {
  id: string;
  kind: "board" | "card" | "checklist";
  name: string;
  description: string;
  scope: string;
  payload: Record<string, unknown>;
}

export default function TemplatesPanel({
  open,
  board,
  selectedCardId,
  onClose,
  onBoardCreated,
  onChanged,
}: {
  open: boolean;
  board: Board | null;
  selectedCardId: string | null;
  onClose: () => void;
  onBoardCreated: (boardId: string) => void;
  onChanged: () => void;
}) {
  const { t } = useI18n();
  const [items, setItems] = useState<TemplateRow[]>([]);
  const [name, setName] = useState("");
  const [scope, setScope] = useState<"private" | "board">("private");
  const [includeCards, setIncludeCards] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // Destination chosen per template, so applying a checklist never
  // depends on a card being selected behind the panel.
  const [destinations, setDestinations] = useState<Record<string, string>>({});
  const [applied, setApplied] = useState("");
  const allCards = (board?.columns ?? []).flatMap((column) =>
    column.cards.map((card) => ({ card, columnName: column.name })),
  );
  const defaultCardId =
    (selectedCardId && allCards.some(({ card }) => card.id === selectedCardId)
      ? selectedCardId
      : allCards[0]?.card.id) ?? "";
  const load = useCallback(async () => {
    const data = await request<{ items: TemplateRow[] }>(
      board ? `/templates?boardId=${board.id}` : "/templates",
    );
    setItems(data.items);
  }, [board]);
  useEffect(() => {
    if (open) void load().catch((e: Error) => setError(e.message));
  }, [open, load]);
  if (!open) return null;
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await fn();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : t("Template failed"));
    } finally {
      setBusy(false);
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
        aria-label={t("Templates")}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between px-5 pt-5 pb-3">
          <h2 className="flex items-center gap-2 text-lg font-bold">
            <LayoutTemplate size={19} /> {t("Templates")}
          </h2>
          <button
            className="icon-btn"
            onClick={onClose}
            aria-label={t("Close")}
          >
            <X size={18} />
          </button>
        </div>
        <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-5 pb-5">
          {board && (
            <section className="mb-5 rounded-2xl border border-line p-4">
              <h3 className="font-semibold">{t("Save board as template")}</h3>
              <p className="mt-1 text-sm text-muted">
                {t(
                  "Columns, labels and automations are saved. Members, comments and assignees never are.",
                )}
              </p>
              <input
                className="input mt-3"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={board.name}
                aria-label={t("Template name")}
              />
              <div className="mt-3 flex flex-wrap gap-4 text-sm">
                <label className="flex min-h-10 items-center gap-2">
                  <input
                    type="checkbox"
                    checked={includeCards}
                    onChange={(e) => setIncludeCards(e.target.checked)}
                  />
                  {t("Include cards")}
                </label>
                <label className="flex min-h-10 items-center gap-2">
                  <input
                    type="checkbox"
                    checked={scope === "board"}
                    onChange={(e) =>
                      setScope(e.target.checked ? "board" : "private")
                    }
                  />
                  {t("Share with board")}
                </label>
              </div>
              <button
                className="btn btn-primary mt-3"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await request(`/boards/${board.id}/save-as-template`, {
                      method: "POST",
                      body: JSON.stringify({
                        name: name.trim() || board.name,
                        description: "",
                        scope,
                        includeCards,
                        includeAutomations: true,
                        includeChecklists: true,
                      }),
                    });
                    setName("");
                  })
                }
              >
                {t("Save template")}
              </button>
            </section>
          )}
          <label className="btn btn-soft mb-4 cursor-pointer justify-center">
            <FileUp size={16} /> {t("Import template JSON")}
            <input
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                void run(async () => {
                  if (file.size > 1_000_000)
                    throw new Error(t("Template file is too large"));
                  const payload = JSON.parse(await file.text()) as unknown;
                  await request("/templates", {
                    method: "POST",
                    body: JSON.stringify({ scope: "private", payload }),
                  });
                });
              }}
            />
          </label>
          {error && (
            <p className="mb-3 text-sm text-danger" role="alert">
              {error}
            </p>
          )}
          <div className="space-y-3">
            {items.map((item) => (
              <article
                key={item.id}
                className="rounded-2xl border border-line p-4"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="font-semibold">{item.name}</h3>
                    <p className="text-xs tracking-wide text-muted uppercase">
                      {t(item.kind)} · {t(item.scope)}
                    </p>
                    {item.description && (
                      <p className="mt-1 text-sm text-muted">
                        {item.description}
                      </p>
                    )}
                  </div>
                  <div className="flex gap-1">
                    <a
                      className="icon-btn"
                      href={`/api/templates/${item.id}/export`}
                      aria-label={t("Export template")}
                    >
                      <Download size={16} />
                    </a>
                    <button
                      className="icon-btn"
                      aria-label={t("Delete template")}
                      onClick={() =>
                        void run(async () => {
                          await request(`/templates/${item.id}`, {
                            method: "DELETE",
                          });
                        })
                      }
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                </div>
                {item.kind === "board" && (
                  <button
                    className="btn btn-soft mt-3"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        const created = await request<{ id: string }>(
                          `/templates/${item.id}/create-board`,
                          {
                            method: "POST",
                            body: JSON.stringify({ includeCards: true }),
                          },
                        );
                        onBoardCreated(created.id);
                        onClose();
                      })
                    }
                  >
                    {t("Create board")}
                  </button>
                )}
                {item.kind === "card" && board?.columns[0] && (
                  <div className="mt-3 grid gap-2">
                    <label className="field-label">
                      {t("Add to column")}
                      <Select
                        wrapperClassName="w-full"
                        aria-label={t("Add to column")}
                        value={
                          destinations[item.id] ?? board.columns[0]?.id ?? ""
                        }
                        onChange={(e) =>
                          setDestinations((current) => ({
                            ...current,
                            [item.id]: e.target.value,
                          }))
                        }
                      >
                        {board.columns.map((column) => (
                          <option key={column.id} value={column.id}>
                            {column.name}
                          </option>
                        ))}
                      </Select>
                    </label>
                    <button
                      className="btn btn-soft justify-self-start"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          const card = (item.payload.card ?? {}) as {
                            title?: string;
                            description?: string;
                            labels?: string[];
                            priority?: string;
                            checklist?: string[];
                          };
                          const created = await request<{ id: string }>(
                            `/boards/${board.id}/cards`,
                            {
                              method: "POST",
                              body: JSON.stringify({
                                columnId:
                                  destinations[item.id] ?? board.columns[0]?.id,
                                title: card.title ?? item.name,
                                description: card.description ?? "",
                                labels: card.labels ?? [],
                                priority: card.priority ?? "none",
                              }),
                            },
                          );
                          if (card.checklist?.length)
                            await request(
                              `/boards/${board.id}/cards/${created.id}/checklist/bulk`,
                              {
                                method: "POST",
                                body: JSON.stringify({ items: card.checklist }),
                              },
                            );
                          onChanged();
                        })
                      }
                    >
                      {t("Add card")}
                    </button>
                  </div>
                )}
                {item.kind === "checklist" && board && (
                  <div className="mt-3 grid gap-2">
                    {allCards.length === 0 ? (
                      <p className="text-sm text-muted">
                        {t(
                          "No cards on this board yet — add a card first, then apply the checklist.",
                        )}
                      </p>
                    ) : (
                      <>
                        <label className="field-label">
                          {t("Apply to card")}
                          <Select
                            wrapperClassName="w-full"
                            aria-label={t("Apply to card")}
                            value={destinations[item.id] ?? defaultCardId}
                            onChange={(e) =>
                              setDestinations((current) => ({
                                ...current,
                                [item.id]: e.target.value,
                              }))
                            }
                          >
                            {board.columns.map((column) => (
                              <optgroup key={column.id} label={column.name}>
                                {column.cards.map((card) => (
                                  <option key={card.id} value={card.id}>
                                    {card.title}
                                  </option>
                                ))}
                              </optgroup>
                            ))}
                          </Select>
                        </label>
                        <button
                          className="btn btn-soft justify-self-start"
                          disabled={busy}
                          onClick={() =>
                            void run(async () => {
                              const checklist = (item.payload.checklist ??
                                {}) as { items?: string[] };
                              const targetId =
                                destinations[item.id] ?? defaultCardId;
                              await request(
                                `/boards/${board.id}/cards/${targetId}/checklist/bulk`,
                                {
                                  method: "POST",
                                  body: JSON.stringify({
                                    items: checklist.items ?? [],
                                  }),
                                },
                              );
                              const target = allCards.find(
                                ({ card }) => card.id === targetId,
                              );
                              setApplied(
                                `${t("Checklist applied to")} ${target?.card.title ?? ""}`,
                              );
                              onChanged();
                            })
                          }
                        >
                          {t("Apply checklist")}
                        </button>
                      </>
                    )}
                  </div>
                )}
              </article>
            ))}
            {applied && (
              <p
                className="text-sm font-medium text-accent-strong"
                role="status"
              >
                {applied}
              </p>
            )}
            {!items.length && (
              <p className="text-sm text-muted">
                {t("No saved templates yet.")}
              </p>
            )}
          </div>
        </div>
      </aside>
    </div>
  );
}
