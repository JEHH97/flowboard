"use client";
import { useI18n } from "../../../shared/lib/i18n";
import { useEffect, useState } from "react";
import { Zap } from "lucide-react";
import { request } from "../../../shared/lib/board-api";
interface Button {
  id: string;
  name: string;
}
export default function CardButtons({
  boardId,
  cardId,
  readOnly,
  onChanged,
}: {
  boardId: string;
  cardId: string;
  readOnly: boolean;
  onChanged?: () => void;
}) {
  const { t } = useI18n();
  const [buttons, setButtons] = useState<Button[]>([]);
  useEffect(() => {
    void request<{ items: Button[] }>(`/boards/${boardId}/card-buttons`)
      .then((d) => setButtons(d.items))
      .catch(() => undefined);
  }, [boardId]);
  if (!buttons.length || readOnly) return null;
  return (
    <div className="flex flex-wrap gap-2" aria-label={t("Card buttons")}>
      {buttons.map((button) => (
        <button
          key={button.id}
          className="btn btn-soft"
          onClick={() =>
            void request(
              `/boards/${boardId}/cards/${cardId}/buttons/${button.id}/run`,
              { method: "POST", body: "{}" },
            ).then(() => onChanged?.())
          }
        >
          <Zap size={14} /> {button.name}
        </button>
      ))}
    </div>
  );
}
