"use client";
import { useCallback, useEffect, useState } from "react";
import { Paperclip, Plus, Trash2 } from "lucide-react";
import { request } from "../../../shared/lib/board-api";
import type {
  Card,
  Column,
  CustomField,
} from "../../../shared/lib/board-types";
import { useI18n } from "../../../shared/lib/i18n";

type Attachment = {
  id: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  createdAt: string;
};
type Dependency = {
  dependsOnCardId: string;
  title: string;
  columnName: string;
  archivedAt: string | null;
};

export default function CardRichSections({
  boardId,
  card,
  columns,
  customFields,
  readOnly,
  onChanged,
}: {
  boardId: string;
  card: Card;
  columns: Column[];
  customFields: CustomField[];
  readOnly: boolean;
  onChanged?: () => void;
}) {
  const { t } = useI18n();
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [dependencies, setDependencies] = useState<Dependency[]>([]);
  const [error, setError] = useState("");
  const [blocker, setBlocker] = useState("");
  const [fieldName, setFieldName] = useState("");
  const [fieldType, setFieldType] = useState<CustomField["type"]>("text");
  const [fieldOptions, setFieldOptions] = useState("");
  const load = useCallback(async () => {
    const [a, d] = await Promise.all([
      request<Attachment[]>(
        `/boards/${boardId}/cards/${card.id}/attachments`,
      ).catch(() => []),
      request<Dependency[]>(
        `/boards/${boardId}/cards/${card.id}/dependencies`,
      ).catch(() => []),
    ]);
    setAttachments(a);
    setDependencies(d);
  }, [boardId, card.id]);
  useEffect(() => {
    void load();
  }, [load]);
  const fail = (e: unknown) =>
    setError(e instanceof Error ? e.message : "Request failed");
  const allCards = columns
    .flatMap((c) => c.cards)
    .filter((c) => c.id !== card.id);

  return (
    <div className="grid gap-5 border-t border-line pt-5">
      {error && (
        <p
          className="rounded-xl bg-danger-soft px-3 py-2 text-sm text-danger"
          role="alert"
        >
          {error}
        </p>
      )}
      <section aria-label={t("Custom fields")}>
        <h3 className="mb-2 text-sm font-bold">{t("Custom fields")}</h3>
        <div className="grid gap-2 sm:grid-cols-2">
          {customFields.map((field) => {
            const value = card.customValues?.[field.id] ?? "";
            const save = async (next: string) => {
              try {
                await request(
                  `/boards/${boardId}/cards/${card.id}/custom-fields/${field.id}`,
                  {
                    method: "PUT",
                    body: JSON.stringify({
                      value:
                        next === ""
                          ? null
                          : field.type === "number"
                            ? Number(next)
                            : next,
                    }),
                  },
                );
                onChanged?.();
              } catch (e) {
                fail(e);
              }
            };
            return (
              <label key={field.id} className="field-label">
                {field.name}
                {field.type === "select" ? (
                  <select
                    className="input"
                    disabled={readOnly}
                    value={String(value)}
                    onChange={(e) => void save(e.target.value)}
                  >
                    <option value="">—</option>
                    {field.options.map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    className="input"
                    disabled={readOnly}
                    type={
                      field.type === "number"
                        ? "number"
                        : field.type === "date"
                          ? "date"
                          : "text"
                    }
                    defaultValue={String(value)}
                    onBlur={(e) => {
                      if (e.target.value !== String(value))
                        void save(e.target.value);
                    }}
                  />
                )}
              </label>
            );
          })}
        </div>
        {!readOnly && (
          <div className="mt-3 flex flex-wrap gap-2">
            <input
              className="input min-w-36 flex-1"
              placeholder={t("New field name")}
              value={fieldName}
              onChange={(e) => setFieldName(e.target.value)}
            />
            <select
              className="input w-32"
              value={fieldType}
              onChange={(e) =>
                setFieldType(e.target.value as CustomField["type"])
              }
            >
              <option value="text">{t("Text")}</option>
              <option value="number">{t("Number")}</option>
              <option value="select">{t("Select")}</option>
              <option value="date">{t("Date")}</option>
            </select>
            {fieldType === "select" && (
              <input
                className="input min-w-40 flex-1"
                placeholder="Option A, Option B"
                value={fieldOptions}
                onChange={(e) => setFieldOptions(e.target.value)}
              />
            )}
            <button
              type="button"
              className="btn btn-soft"
              disabled={!fieldName.trim()}
              onClick={async () => {
                try {
                  await request(`/boards/${boardId}/custom-fields`, {
                    method: "POST",
                    body: JSON.stringify({
                      name: fieldName.trim(),
                      type: fieldType,
                      options:
                        fieldType === "select"
                          ? fieldOptions
                              .split(",")
                              .map((x) => x.trim())
                              .filter(Boolean)
                          : [],
                    }),
                  });
                  setFieldName("");
                  setFieldOptions("");
                  onChanged?.();
                } catch (e) {
                  fail(e);
                }
              }}
            >
              <Plus size={14} /> {t("Add field")}
            </button>
          </div>
        )}
      </section>

      <section aria-label={t("Dependencies")}>
        <h3 className="mb-2 text-sm font-bold">{t("Blocked by")}</h3>
        {dependencies.length === 0 ? (
          <p className="text-sm text-muted">{t("No blockers")}</p>
        ) : (
          <ul className="grid gap-1.5">
            {dependencies.map((d) => (
              <li
                key={d.dependsOnCardId}
                className="flex items-center gap-2 rounded-xl bg-muted-surface px-3 py-2 text-sm"
              >
                <span className="min-w-0 flex-1 truncate font-medium">
                  {d.title}
                </span>
                <span className="text-xs text-muted">{d.columnName}</span>
                {!readOnly && (
                  <button
                    type="button"
                    className="icon-btn h-7 w-7"
                    aria-label={`${t("Remove blocker")} ${d.title}`}
                    onClick={async () => {
                      try {
                        await request(
                          `/boards/${boardId}/cards/${card.id}/dependencies/${d.dependsOnCardId}`,
                          { method: "DELETE" },
                        );
                        await load();
                        onChanged?.();
                      } catch (e) {
                        fail(e);
                      }
                    }}
                  >
                    <Trash2 size={14} />
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        {!readOnly && (
          <div className="mt-2 flex gap-2">
            <select
              className="input min-w-0 flex-1"
              value={blocker}
              onChange={(e) => setBlocker(e.target.value)}
              aria-label={t("Blocked by")}
            >
              <option value="">{t("Choose a blocker card")}</option>
              {allCards.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn btn-soft"
              disabled={!blocker}
              onClick={async () => {
                try {
                  await request(
                    `/boards/${boardId}/cards/${card.id}/dependencies`,
                    {
                      method: "POST",
                      body: JSON.stringify({ dependsOnCardId: blocker }),
                    },
                  );
                  setBlocker("");
                  await load();
                  onChanged?.();
                } catch (e) {
                  fail(e);
                }
              }}
            >
              {t("Add")}
            </button>
          </div>
        )}
      </section>

      <section aria-label={t("Attachments")}>
        <h3 className="mb-2 text-sm font-bold">{t("Attachments")}</h3>
        {attachments.length === 0 ? (
          <p className="text-sm text-muted">{t("No file attachments")}</p>
        ) : (
          <ul className="grid gap-1.5">
            {attachments.map((a) => (
              <li
                key={a.id}
                className="flex items-center gap-2 rounded-xl bg-muted-surface px-3 py-2 text-sm"
              >
                <Paperclip size={14} aria-hidden="true" />
                <a
                  className="min-w-0 flex-1 truncate font-medium underline"
                  href={`/api/boards/${boardId}/cards/${card.id}/attachments/${a.id}/download`}
                >
                  {a.fileName}
                </a>
                <span className="text-xs text-muted">
                  {Math.max(1, Math.round(a.sizeBytes / 1024))} KB
                </span>
                {!readOnly && (
                  <button
                    type="button"
                    className="icon-btn h-7 w-7"
                    aria-label={`${t("Delete attachment")} ${a.fileName}`}
                    onClick={async () => {
                      try {
                        await request(
                          `/boards/${boardId}/cards/${card.id}/attachments/${a.id}`,
                          { method: "DELETE" },
                        );
                        await load();
                        onChanged?.();
                      } catch (e) {
                        fail(e);
                      }
                    }}
                  >
                    <Trash2 size={14} />
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        {!readOnly && (
          <label className="btn btn-soft mt-2 cursor-pointer">
            <Paperclip size={14} /> {t("Upload file")}
            <input
              type="file"
              className="sr-only"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (!file) return;
                try {
                  const response = await fetch(
                    `/api/boards/${boardId}/cards/${card.id}/attachments`,
                    {
                      method: "POST",
                      credentials: "include",
                      headers: {
                        "content-type": file.type || "application/octet-stream",
                        "x-file-name": encodeURIComponent(file.name),
                      },
                      body: file,
                    },
                  );
                  if (!response.ok) {
                    const b = await response.json().catch(() => ({}));
                    throw new Error(b.error ?? "Upload failed");
                  }
                  await load();
                  onChanged?.();
                } catch (err) {
                  fail(err);
                }
              }}
            />
          </label>
        )}
      </section>
    </div>
  );
}
