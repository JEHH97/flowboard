"use client";
import { useState } from "react";
import { Download, FileUp, X } from "lucide-react";
import { request } from "../../../shared/lib/board-api";
import type { Board } from "../../../shared/lib/board-types";
import { useI18n } from "../../../shared/lib/i18n";

export default function PortabilityPanel({
  open,
  board,
  onClose,
  onImported,
}: {
  open: boolean;
  board: Board | null;
  onClose: () => void;
  onImported: (id: string) => void;
}) {
  const { t } = useI18n();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/35"
      onClick={onClose}
    >
      <aside
        className="animate-pop-in h-full w-full max-w-md overflow-y-auto bg-raised p-5 shadow-pop"
        role="dialog"
        aria-modal="true"
        aria-label={t("Export and import")}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-bold">{t("Export and import")}</h2>
          <button
            className="icon-btn"
            onClick={onClose}
            aria-label={t("Close")}
          >
            <X size={18} />
          </button>
        </div>
        <p className="mb-4 text-sm text-muted">
          {t(
            "Your data is yours: export the whole board as versioned JSON, cards as CSV, or import a Flowboard or Trello JSON file.",
          )}
        </p>
        {board && (
          <div className="mb-5 grid gap-2">
            <a
              className="btn btn-primary justify-center"
              href={`/api/boards/${board.id}/export.json`}
            >
              <Download size={16} /> {t("Export board JSON")}
            </a>
            <a
              className="btn btn-soft justify-center"
              href={`/api/boards/${board.id}/export.csv`}
            >
              <Download size={16} /> {t("Export cards CSV")}
            </a>
          </div>
        )}
        <label className="btn btn-soft w-full cursor-pointer justify-center">
          <FileUp size={16} />{" "}
          {busy ? t("Importing…") : t("Import Flowboard or Trello JSON")}
          <input
            type="file"
            accept="application/json,.json"
            className="hidden"
            disabled={busy}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              setBusy(true);
              setError("");
              void (async () => {
                try {
                  if (file.size > 5_000_000)
                    throw new Error(t("Import file is too large (5 MB max)"));
                  const payload = JSON.parse(await file.text()) as unknown;
                  const created = await request<{ id: string }>(
                    "/boards/import",
                    { method: "POST", body: JSON.stringify(payload) },
                  );
                  onImported(created.id);
                  onClose();
                } catch (err) {
                  setError(
                    err instanceof Error ? err.message : t("Import failed"),
                  );
                } finally {
                  setBusy(false);
                }
              })();
            }}
          />
        </label>
        {error && (
          <p className="mt-3 text-sm text-danger" role="alert">
            {error}
          </p>
        )}
      </aside>
    </div>
  );
}
