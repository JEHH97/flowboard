"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DndContext,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  CHECKLIST_MAX_ITEMS,
  CHECKLIST_TITLE_MAX_LENGTH,
  checklistProgress,
  type AutomationEffect,
  type ChecklistItemRecord,
  type ChecklistState,
} from "@flowboard/shared";
import {
  CheckCircle2,
  GripVertical,
  LayoutTemplate,
  ListChecks,
  Plus,
  Trash2,
} from "lucide-react";
import { ApiError, request } from "../../../shared/lib/board-api";
import { useI18n } from "../../../shared/lib/i18n";
import Avatar from "../../../shared/ui/avatar";

/** Latest checklist mutation seen on the realtime stream, per card. */
export interface LiveChecklistEvent {
  cardId: string;
  groups?: ChecklistState["groups"];
  items: ChecklistItemRecord[];
  checklistDone: number;
  checklistTotal: number;
  seq: number;
  occurredAt: string;
}

type ChecklistResponse = ChecklistState & {
  item: ChecklistItemRecord | null;
  seq: number | null;
  /** Phase 3f: what automation rules did, for the toast. */
  automations?: AutomationEffect[];
};

const isTemp = (item: ChecklistItemRecord) => item.id.startsWith("temp-");

function ChecklistRow({
  item,
  readOnly,
  busy,
  editing,
  editDraft,
  onToggle,
  onStartRename,
  onEditDraftChange,
  onSaveRename,
  onCancelRename,
  onDelete,
  onMoveBy,
}: {
  item: ChecklistItemRecord;
  readOnly: boolean;
  busy: boolean;
  editing: boolean;
  editDraft: string;
  onToggle: (item: ChecklistItemRecord) => void;
  onStartRename: (item: ChecklistItemRecord) => void;
  onEditDraftChange: (value: string) => void;
  onSaveRename: (item: ChecklistItemRecord) => void;
  onCancelRename: () => void;
  onDelete: (item: ChecklistItemRecord) => void;
  onMoveBy: (item: ChecklistItemRecord, delta: number) => void;
}) {
  const { t } = useI18n();
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: item.id, disabled: readOnly || isTemp(item) });
  const editRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editing) {
      editRef.current?.focus();
      editRef.current?.select();
    }
  }, [editing]);

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      aria-busy={busy}
      className={`group flex items-center gap-1.5 rounded-xl px-1.5 py-1 transition-colors hover:bg-hover ${
        isDragging ? "z-10 bg-raised opacity-90 shadow-pop" : ""
      } ${isTemp(item) ? "opacity-60" : ""}`}
    >
      {!readOnly && (
        <button
          type="button"
          className="icon-btn h-7 w-6 shrink-0 cursor-grab touch-none text-muted opacity-60 transition group-hover:opacity-100 focus-visible:opacity-100 active:cursor-grabbing sm:opacity-35"
          aria-label={`${t("Reorder checklist item:")} ${item.title} ${t(". Drag, or use arrow keys to move it.")}`}
          disabled={isTemp(item)}
          {...attributes}
          {...listeners}
          onKeyDown={(event) => {
            // Quick keyboard reorder when not in a dnd-kit drag; the
            // keyboard sensor owns the keys while dragging (Space).
            if (
              !isDragging &&
              (event.key === "ArrowUp" || event.key === "ArrowDown")
            ) {
              event.preventDefault();
              onMoveBy(item, event.key === "ArrowUp" ? -1 : 1);
              return;
            }
            listeners?.onKeyDown?.(event);
          }}
        >
          <GripVertical size={15} aria-hidden="true" />
        </button>
      )}
      <input
        type="checkbox"
        className="checklist-check"
        checked={item.done}
        disabled={readOnly || isTemp(item)}
        aria-label={
          item.done
            ? `Mark checklist item as not done: ${item.title}`
            : `Mark checklist item as done: ${item.title}`
        }
        onChange={() => onToggle(item)}
      />
      {editing ? (
        <input
          ref={editRef}
          className="input min-w-0 flex-1 !h-9"
          aria-label={`${t("Rename checklist item:")} ${item.title}`}
          value={editDraft}
          maxLength={CHECKLIST_TITLE_MAX_LENGTH}
          onChange={(event) => onEditDraftChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              onSaveRename(item);
            } else if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              onCancelRename();
            }
          }}
          onBlur={() => onSaveRename(item)}
        />
      ) : readOnly ? (
        <span
          className="checklist-title min-w-0 flex-1 px-1.5 py-1 text-sm break-words text-ink"
          data-done={item.done}
          title={
            item.done && item.doneByName
              ? `Completed by ${item.doneByName}`
              : undefined
          }
        >
          {item.title}
        </span>
      ) : (
        <button
          type="button"
          className="min-w-0 flex-1 rounded-lg px-1.5 py-1 text-left text-sm break-words text-ink transition hover:bg-raised"
          aria-label={`${t("Rename checklist item:")} ${item.title}`}
          title={
            item.done && item.doneByName
              ? `${t("Completed by")} ${item.doneByName} — ${t("click to rename")}`
              : t("Click to rename")
          }
          disabled={isTemp(item)}
          onClick={() => onStartRename(item)}
        >
          <span className="checklist-title" data-done={item.done}>
            {item.title}
          </span>
        </button>
      )}
      {item.done && item.doneByName && item.doneBy && (
        <span className="shrink-0" aria-hidden="true">
          <Avatar
            name={item.doneByName}
            seed={item.doneBy}
            size="sm"
            title={`${t("Completed by")} ${item.doneByName}`}
          />
        </span>
      )}
      {!readOnly && !editing && (
        <button
          type="button"
          className="icon-btn h-7 w-7 shrink-0 text-muted opacity-60 transition group-hover:opacity-100 hover:!bg-danger-soft hover:!text-danger focus-visible:opacity-100 sm:opacity-35"
          aria-label={`${t("Delete checklist item:")} ${item.title}`}
          disabled={isTemp(item)}
          onClick={() => onDelete(item)}
        >
          <Trash2 size={14} aria-hidden="true" />
        </button>
      )}
    </li>
  );
}

/**
 * The card dialog's Checklist section (Phase 3c): one list per card,
 * between Description and Comments. Editors/owners toggle, add
 * (Enter chains to the next item), rename inline, delete and reorder
 * by grip or keyboard; viewers read progress only. Remote mutations
 * arrive as full-list sequenced events and replace the list live.
 */
export default function CardChecklistSection({
  boardId,
  cardId,
  readOnly,
  liveEvents,
  enabled,
  onProgress,
  onAutomations,
}: {
  boardId: string | null;
  cardId: string;
  readOnly: boolean;
  liveEvents: LiveChecklistEvent[];
  enabled: boolean;
  onProgress: (cardId: string, done: number, total: number) => void;
  onAutomations?: (effects: AutomationEffect[]) => void;
}) {
  const [items, setItems] = useState<ChecklistItemRecord[]>([]);
  const [groups, setGroups] = useState<ChecklistState["groups"]>([]);
  const [targetGroup, setTargetGroup] = useState("");
  const [newGroup, setNewGroup] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [draft, setDraft] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());
  const [templateStatus, setTemplateStatus] = useState<
    "idle" | "saving" | "saved" | "error"
  >("idle");
  const { t } = useI18n();
  const addInputRef = useRef<HTMLInputElement>(null);
  const requestSeq = useRef(0);
  const lastSeq = useRef(0);
  const lastLiveAt = useRef(0);
  const addQueue = useRef<Promise<void>>(Promise.resolve());
  const renameGuard = useRef<string | null>(null);

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, {
      activationConstraint: { delay: 200, tolerance: 8 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
      keyboardCodes: {
        start: ["Space"],
        cancel: ["Escape"],
        end: ["Space", "Enter"],
      },
    }),
  );

  const progress = useMemo(() => checklistProgress(items), [items]);
  const path = boardId ? `/boards/${boardId}/cards/${cardId}/checklist` : null;

  const load = useCallback(async () => {
    if (!path) return;
    const seq = ++requestSeq.current;
    const startedAt = Date.now();
    setLoading(true);
    setLoadError("");
    try {
      const state = await request<ChecklistState>(path);
      if (seq !== requestSeq.current) return;
      // A live event that landed during the fetch is newer than it.
      if (lastLiveAt.current <= startedAt) {
        setItems(state.items);
        setGroups(state.groups ?? []);
      }
      setLoaded(true);
    } catch {
      if (seq !== requestSeq.current) return;
      setLoadError(
        t("Could not load the checklist. Check your connection and retry."),
      );
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [path]);

  useEffect(() => {
    if (!enabled) return;
    setEditingId(null);
    setActionError("");
    void load();
  }, [enabled, load]);

  // Remote (or echoed) full-list events replace the list when newer
  // than anything this dialog already applied.
  useEffect(() => {
    const event = liveEvents.find((entry) => entry.cardId === cardId);
    if (!event || event.seq <= lastSeq.current) return;
    lastSeq.current = event.seq;
    lastLiveAt.current = Date.now();
    setItems((current) => [
      ...event.items,
      ...current.filter((item) => isTemp(item)),
    ]);
    if (event.groups) setGroups(event.groups);
    setLoaded(true);
  }, [liveEvents, cardId]);

  // The merged list is authoritative for the card face, even if a
  // realtime echo was missed. Never report before the first load, so
  // an unloaded dialog cannot wipe the face progress to 0/0.
  useEffect(() => {
    if (loaded && enabled) onProgress(cardId, progress.done, progress.total);
  }, [cardId, enabled, loaded, onProgress, progress.done, progress.total]);

  function applyResponse(result: ChecklistResponse) {
    // Never silent magic: surface every automation effect as a toast.
    if (result.automations?.length) onAutomations?.(result.automations);
    if (result.seq !== null)
      lastSeq.current = Math.max(lastSeq.current, result.seq);
    setItems((current) => [
      ...result.items,
      ...current.filter((item) => isTemp(item)),
    ]);
    if (result.groups) setGroups(result.groups);
    setLoaded(true);
  }

  async function mutate(
    item: ChecklistItemRecord,
    run: () => Promise<ChecklistResponse>,
    optimistic: ChecklistItemRecord[],
    failure: string,
  ) {
    if (!path || busyIds.has(item.id)) return;
    const previous = items;
    setItems(optimistic);
    setBusyIds((current) => new Set([...current, item.id]));
    setActionError("");
    try {
      applyResponse(await run());
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setActionError(
          t("This checklist changed elsewhere — refreshed to the latest."),
        );
        await load();
      } else {
        setItems(previous);
        setActionError(error instanceof Error ? error.message : failure);
      }
    } finally {
      setBusyIds((current) => {
        const next = new Set(current);
        next.delete(item.id);
        return next;
      });
    }
  }

  function toggle(item: ChecklistItemRecord) {
    if (!path) return;
    void mutate(
      item,
      () =>
        request<ChecklistResponse>(`${path}/${item.id}`, {
          method: "PATCH",
          body: JSON.stringify({ done: !item.done, version: item.version }),
        }),
      items.map((entry) =>
        entry.id === item.id ? { ...entry, done: !entry.done } : entry,
      ),
      t("Could not update the checklist item"),
    );
  }

  function add() {
    const title = draft.trim();
    if (!path || !title || items.length >= CHECKLIST_MAX_ITEMS) return;
    const temp: ChecklistItemRecord = {
      id: `temp-${crypto.randomUUID()}`,
      cardId,
      boardId: boardId as string,
      title,
      done: false,
      doneBy: null,
      doneByName: null,
      doneAt: null,
      order: (items.at(-1)?.order ?? 0) + 1024,
      version: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    setItems((current) => [...current, temp]);
    setDraft("");
    setActionError("");
    // Enter chains: keep focus in the composer for the next item and
    // serialise the POSTs so full-list responses land in order.
    addInputRef.current?.focus();
    addQueue.current = addQueue.current.then(async () => {
      try {
        const result = await request<ChecklistResponse>(path, {
          method: "POST",
          body: JSON.stringify({ title, checklistId: targetGroup || null }),
        });
        setItems((current) => current.filter((entry) => entry.id !== temp.id));
        applyResponse(result);
      } catch (error) {
        setItems((current) => current.filter((entry) => entry.id !== temp.id));
        setActionError(
          error instanceof Error ? error.message : t("Could not add the item"),
        );
      }
    });
  }

  function startRename(item: ChecklistItemRecord) {
    if (busyIds.has(item.id)) return;
    renameGuard.current = null;
    setEditingId(item.id);
    setEditDraft(item.title);
    setActionError("");
  }

  function saveRename(item: ChecklistItemRecord) {
    // Enter and the following blur must save exactly once.
    if (renameGuard.current === item.id) return;
    renameGuard.current = item.id;
    const title = editDraft.trim();
    setEditingId(null);
    if (!path || !title || title === item.title) return;
    void mutate(
      item,
      () =>
        request<ChecklistResponse>(`${path}/${item.id}`, {
          method: "PATCH",
          body: JSON.stringify({ title, version: item.version }),
        }),
      items.map((entry) =>
        entry.id === item.id ? { ...entry, title } : entry,
      ),
      t("Could not rename the checklist item"),
    );
  }

  function remove(item: ChecklistItemRecord) {
    if (!path) return;
    if (editingId === item.id) setEditingId(null);
    void mutate(
      item,
      () =>
        request<ChecklistResponse>(`${path}/${item.id}`, {
          method: "DELETE",
        }),
      items.filter((entry) => entry.id !== item.id),
      t("Could not delete the checklist item"),
    );
  }

  function moveTo(item: ChecklistItemRecord, targetIndex: number) {
    if (!path) return;
    const from = items.findIndex((entry) => entry.id === item.id);
    const bounded = Math.max(0, Math.min(targetIndex, items.length - 1));
    if (from === -1 || from === bounded) return;
    const reordered = arrayMove(items, from, bounded);
    const after = reordered[bounded - 1];
    const before = reordered[bounded + 1];
    void mutate(
      item,
      () =>
        request<ChecklistResponse>(`${path}/${item.id}/move`, {
          method: "PATCH",
          body: JSON.stringify({
            version: item.version,
            beforeItemId: before && !isTemp(before) ? before.id : null,
            afterItemId: after && !isTemp(after) ? after.id : null,
          }),
        }),
      reordered,
      t("Could not reorder the checklist"),
    );
  }

  // A saved/error note describes the items as they were; once they
  // change, the button goes back to offering a fresh save.
  useEffect(() => {
    setTemplateStatus((current) => (current === "saving" ? current : "idle"));
  }, [items]);

  async function saveAsTemplate() {
    const titles = items
      .map((item) => item.title.trim().slice(0, 200))
      .filter(Boolean)
      .slice(0, 100);
    if (!titles.length || templateStatus === "saving") return;
    const name =
      (groups.length === 1 ? groups[0]?.title : undefined)
        ?.trim()
        .slice(0, 100) || "Checklist";
    setTemplateStatus("saving");
    try {
      await request("/templates", {
        method: "POST",
        body: JSON.stringify({
          scope: "private",
          payload: {
            format: "flowboard-template/v1",
            kind: "checklist",
            name,
            description: "",
            checklist: { title: name, items: titles },
          },
        }),
      });
      setTemplateStatus("saved");
    } catch {
      setTemplateStatus("error");
    }
  }

  function onDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const item = items.find((entry) => entry.id === active.id);
    const target = items.findIndex((entry) => entry.id === over.id);
    if (item && target !== -1) moveTo(item, target);
  }

  const full = progress.total >= CHECKLIST_MAX_ITEMS;

  return (
    <section
      aria-label={t("Card checklist")}
      className="border-t border-line pt-5"
    >
      <div className="mb-3 flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
        <h3 className="eyebrow">{t("Checklist")}</h3>
        {loaded && progress.total > 0 && (
          <>
            <span className="tnum text-xs font-semibold text-muted">
              {progress.done}/{progress.total}
            </span>
            <span className="tnum text-xs text-muted">{progress.percent}%</span>
            {progress.complete && (
              <span className="checklist-complete-badge inline-flex items-center gap-1 rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-bold text-accent-strong">
                <CheckCircle2 size={12} aria-hidden="true" />
                {t("All done")}{" "}
              </span>
            )}
          </>
        )}
        {loaded && progress.total >= CHECKLIST_MAX_ITEMS - 5 && (
          <span className="tnum text-xs text-muted">
            {progress.total}/{CHECKLIST_MAX_ITEMS} {t("max")}{" "}
          </span>
        )}
        <button
          type="button"
          className="btn btn-soft ml-auto shrink-0 px-2.5 py-1.5 text-xs"
          disabled={
            !loaded || items.length === 0 || templateStatus === "saving"
          }
          onClick={() => void saveAsTemplate()}
        >
          <LayoutTemplate size={14} aria-hidden="true" />
          {templateStatus === "saving"
            ? t("Saving…")
            : templateStatus === "saved"
              ? t("Template saved")
              : t("Save as template")}
        </button>
      </div>
      {(templateStatus === "saved" || templateStatus === "error") && (
        <p
          className={`mb-3 text-sm font-medium ${
            templateStatus === "saved" ? "text-accent-strong" : "text-danger"
          }`}
          role={templateStatus === "saved" ? "status" : "alert"}
        >
          {templateStatus === "saved"
            ? t("Template saved")
            : t("Could not save template")}
        </p>
      )}

      {loaded && progress.total > 0 && (
        <div
          className="mb-3 h-1.5 overflow-hidden rounded-full bg-muted-surface"
          role="progressbar"
          aria-label={`${t("Checklist progress:")} ${progress.done} of ${progress.total} done`}
          aria-valuemin={0}
          aria-valuemax={progress.total}
          aria-valuenow={progress.done}
        >
          <div
            className="checklist-progress-fill h-full rounded-full bg-accent"
            style={{ width: `${progress.percent}%` }}
          />
        </div>
      )}

      {loading && !loaded ? (
        <div className="grid gap-2 py-1" aria-label={t("Loading checklist")}>
          {[0, 1, 2].map((index) => (
            <div key={index} className="flex items-center gap-2.5 px-1.5">
              <span className="skeleton h-5 w-5 shrink-0 !rounded-md" />
              <span
                className="skeleton h-4"
                style={{ width: `${72 - index * 14}%` }}
              />
            </div>
          ))}
        </div>
      ) : loadError && !loaded ? (
        <div className="grid place-items-center px-4 py-6 text-center">
          <p className="text-sm font-medium text-danger" role="alert">
            {loadError}
          </p>
          <button
            type="button"
            className="btn btn-soft mt-4"
            onClick={() => void load()}
          >
            {t("Retry")}{" "}
          </button>
        </div>
      ) : items.length === 0 ? (
        <div className="animate-pop-in grid place-items-center rounded-2xl border border-dashed border-line-strong px-4 py-7 text-center">
          <span className="mb-3 grid h-11 w-11 place-items-center rounded-2xl bg-accent-soft text-accent">
            <ListChecks size={20} aria-hidden="true" />
          </span>
          <p className="font-display text-[0.9375rem] font-bold text-ink">
            {t("No checklist yet")}{" "}
          </p>
          <p className="mt-1 max-w-72 text-sm leading-relaxed text-muted">
            {readOnly
              ? t("This card has no checklist items.")
              : t(
                  "Break this card into steps — add the first item below and tick them off as you go.",
                )}
          </p>
        </div>
      ) : (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={onDragEnd}
        >
          <SortableContext
            items={items.map((item) => item.id)}
            strategy={verticalListSortingStrategy}
          >
            <ul className="grid gap-0.5" aria-label={t("Checklist items")}>
              {items.map((item, index) => (
                <>
                  {(index === 0 ||
                    items[index - 1]?.checklistId !== item.checklistId) &&
                    groups.length > 1 && (
                      <li
                        key={`group-${item.checklistId ?? "default"}`}
                        className="mt-3 mb-1 flex items-center justify-between px-1.5 text-xs font-bold tracking-wide text-muted uppercase"
                      >
                        <span>
                          {groups.find((g) => g.id === item.checklistId)
                            ?.title ?? t("Checklist")}
                        </span>
                        {!readOnly && item.checklistId && (
                          <button
                            type="button"
                            className="normal-case text-danger hover:underline"
                            onClick={async () => {
                              await request(
                                `/boards/${boardId}/cards/${cardId}/checklist-groups/${item.checklistId}`,
                                { method: "DELETE" },
                              );
                              await load();
                            }}
                          >
                            {t("Delete checklist")}{" "}
                          </button>
                        )}
                      </li>
                    )}
                  <ChecklistRow
                    key={item.id}
                    item={item}
                    readOnly={readOnly}
                    busy={busyIds.has(item.id)}
                    editing={editingId === item.id}
                    editDraft={editDraft}
                    onToggle={toggle}
                    onStartRename={startRename}
                    onEditDraftChange={setEditDraft}
                    onSaveRename={saveRename}
                    onCancelRename={() => {
                      renameGuard.current = item.id;
                      setEditingId(null);
                    }}
                    onDelete={remove}
                    onMoveBy={(entry, delta) =>
                      moveTo(
                        entry,
                        items.findIndex(
                          (candidate) => candidate.id === entry.id,
                        ) + delta,
                      )
                    }
                  />
                </>
              ))}
            </ul>
          </SortableContext>
        </DndContext>
      )}

      {actionError && (
        <p className="mt-3 text-sm font-medium text-danger" role="alert">
          {actionError}
        </p>
      )}
      {loadError && loaded && (
        <p className="mt-3 text-sm font-medium text-danger" role="alert">
          {loadError}
        </p>
      )}

      {!readOnly && loaded && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {groups.length > 0 && (
            <select
              className="input w-44"
              aria-label={t("Checklist for new item")}
              value={targetGroup}
              onChange={(e) => setTargetGroup(e.target.value)}
            >
              <option value="">{groups[0]?.title ?? t("Checklist")}</option>
              {groups.slice(1).map((g) => (
                <option key={g.id} value={g.id}>
                  {g.title}
                </option>
              ))}
            </select>
          )}
          <input
            className="input min-w-36 flex-1"
            placeholder={t("New checklist name")}
            value={newGroup}
            onChange={(e) => setNewGroup(e.target.value)}
          />
          <button
            type="button"
            className="btn btn-soft"
            disabled={!newGroup.trim()}
            onClick={async () => {
              const g = await request<ChecklistState["groups"][number]>(
                `/boards/${boardId}/cards/${cardId}/checklist-groups`,
                {
                  method: "POST",
                  body: JSON.stringify({ title: newGroup.trim() }),
                },
              );
              setGroups((c) => [...c, g]);
              setTargetGroup(g.id);
              setNewGroup("");
            }}
          >
            {t("Add checklist")}{" "}
          </button>
        </div>
      )}
      {!readOnly && (
        <div className="mt-3.5 flex items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Plus
              size={15}
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted"
            />
            <input
              ref={addInputRef}
              className="input !pl-9"
              aria-label={t("Add a checklist item")}
              placeholder={
                full
                  ? `Checklist full (${CHECKLIST_MAX_ITEMS} items max)`
                  : "Add an item…"
              }
              value={draft}
              maxLength={CHECKLIST_TITLE_MAX_LENGTH}
              disabled={full || !loaded}
              onChange={(event) => setDraft(event.target.value)}
              onPaste={(event) => {
                const lines = event.clipboardData
                  .getData("text")
                  .split(/\r?\n/)
                  .map((line) => line.replace(/^[-*]\s+/, "").trim())
                  .filter(Boolean)
                  .slice(0, 100);
                if (lines.length < 2) return;
                event.preventDefault();
                void request<ChecklistResponse>(
                  `/boards/${boardId}/cards/${cardId}/checklist/bulk`,
                  { method: "POST", body: JSON.stringify({ items: lines }) },
                )
                  .then((response) => {
                    setItems(response.items);
                    onProgress(
                      cardId,
                      response.checklistDone,
                      response.checklistTotal,
                    );
                  })
                  .catch((error: unknown) =>
                    setActionError(
                      error instanceof ApiError
                        ? error.message
                        : t("Could not add items"),
                    ),
                  );
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  add();
                } else if (event.key === "Escape" && draft) {
                  event.preventDefault();
                  event.stopPropagation();
                  setDraft("");
                }
              }}
            />
          </div>
          <button
            type="button"
            className="btn btn-soft shrink-0"
            disabled={!draft.trim() || full || !loaded}
            onClick={add}
          >
            {t("Add")}{" "}
          </button>
        </div>
      )}
      {!readOnly && draft.trim().length > CHECKLIST_TITLE_MAX_LENGTH - 40 && (
        <p
          className="tnum mt-1.5 text-right text-xs text-muted"
          aria-live="polite"
        >
          {CHECKLIST_TITLE_MAX_LENGTH - draft.trim().length}{" "}
          {t("characters left")}{" "}
        </p>
      )}
    </section>
  );
}
