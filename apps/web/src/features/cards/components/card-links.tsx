"use client";
import { useCallback, useEffect, useState } from "react";
import { ExternalLink, Link2, Trash2 } from "lucide-react";
import { request } from "../../../shared/lib/board-api";
import { useI18n } from "../../../shared/lib/i18n";

interface Link {
  id: string;
  url: string;
  title: string;
}
export default function CardLinks({
  boardId,
  cardId,
  readOnly,
}: {
  boardId: string;
  cardId: string;
  readOnly: boolean;
}) {
  const { t } = useI18n();
  const [links, setLinks] = useState<Link[]>([]);
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    setLinks(await request<Link[]>(`/boards/${boardId}/cards/${cardId}/links`));
  }, [boardId, cardId]);
  useEffect(() => {
    void load().catch(() => undefined);
  }, [load]);
  return (
    <section aria-label={t("Links")}>
      <h3 className="mb-2 flex items-center gap-2 text-sm font-bold">
        <Link2 size={15} /> {t("Links")}
      </h3>
      <ul className="space-y-1.5">
        {links.map((link) => (
          <li
            key={link.id}
            className="flex items-center gap-2 rounded-xl bg-muted-surface px-3 py-2 text-sm"
          >
            <a
              className="min-w-0 flex-1 truncate font-semibold text-accent-strong hover:underline"
              href={link.url}
              target="_blank"
              rel="noreferrer"
            >
              {link.title || link.url}{" "}
              <ExternalLink size={12} className="inline" />
            </a>
            {!readOnly && (
              <button
                className="icon-btn"
                aria-label={t("Delete link")}
                onClick={() =>
                  void request(
                    `/boards/${boardId}/cards/${cardId}/links/${link.id}`,
                    { method: "DELETE" },
                  ).then(load)
                }
              >
                <Trash2 size={14} />
              </button>
            )}
          </li>
        ))}
      </ul>
      {!readOnly && (
        <form
          className="mt-2 grid gap-2 sm:grid-cols-[1fr_1fr_auto]"
          onSubmit={(e) => {
            e.preventDefault();
            setError("");
            void request(`/boards/${boardId}/cards/${cardId}/links`, {
              method: "POST",
              body: JSON.stringify({ url, title }),
            })
              .then(async () => {
                setUrl("");
                setTitle("");
                await load();
              })
              .catch((err: Error) => setError(err.message));
          }}
        >
          <input
            className="input"
            type="url"
            required
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://…"
            aria-label={t("Link URL")}
          />
          <input
            className="input"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={t("Title (optional)")}
            aria-label={t("Link title")}
          />
          <button className="btn btn-soft" type="submit">
            {t("Add")}
          </button>
        </form>
      )}
      {error && (
        <p className="mt-2 text-sm text-danger" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
