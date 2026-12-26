"use client";

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  COMMENT_MAX_LENGTH,
  filterMentionMembers,
  findMentionQuery,
  formatRelativeTime,
  parseCommentBody,
  resolveMentionIds,
  type CommentPage,
  type CommentRecord,
} from "@flowboard/shared";
import { MessageSquare, Pencil, SendHorizontal, Trash2 } from "lucide-react";
import { request } from "./api";
import Avatar from "./avatar";
import type { BoardMember } from "./types";

/** Comment mutations seen on the realtime stream this session. */
export type LiveCommentEvent =
  | {
      type: "comment.created" | "comment.updated";
      comment: CommentRecord;
      occurredAt: string;
    }
  | {
      type: "comment.deleted";
      commentId: string;
      cardId: string;
      occurredAt: string;
    };

function mergeComments(
  fetched: CommentRecord[],
  live: LiveCommentEvent[],
  cardId: string,
): CommentRecord[] {
  const byId = new Map(fetched.map((comment) => [comment.id, comment]));
  for (const event of live) {
    if (event.type === "comment.deleted") {
      const existing = byId.get(event.commentId);
      // A canonical demo comment restored by a later seed run reuses
      // its id with a fresh createdAt; an old tombstone must not
      // delete the restored row.
      if (
        event.cardId === cardId &&
        (!existing || existing.createdAt <= event.occurredAt)
      )
        byId.delete(event.commentId);
    } else if (event.comment.cardId === cardId) {
      const existing = byId.get(event.comment.id);
      // Never roll a comment back to an older edit than the fetch.
      if (!existing || event.comment.updatedAt >= existing.updatedAt)
        byId.set(event.comment.id, event.comment);
    }
  }
  return [...byId.values()].sort(
    (a, b) =>
      a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
  );
}

/** Plain text in, safe React nodes out — never raw HTML. */
export function CommentBody({ comment }: { comment: CommentRecord }) {
  const segments = parseCommentBody(comment.body, comment.mentions);
  return (
    <p className="text-sm leading-relaxed break-words whitespace-pre-wrap text-ink-soft">
      {segments.map((segment, index) => {
        if (segment.type === "mention")
          return (
            <span
              key={index}
              className="-mx-0.5 rounded-md bg-accent-soft px-1 py-px font-semibold text-accent-strong"
              title={`Mentioned ${segment.displayName}`}
            >
              {segment.text}
            </span>
          );
        if (segment.type === "link")
          return (
            <a
              key={index}
              href={segment.href}
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium break-all text-accent-strong underline decoration-accent/40 underline-offset-2 transition hover:decoration-accent"
            >
              {segment.text}
            </a>
          );
        return <span key={index}>{segment.text}</span>;
      })}
    </p>
  );
}

interface MentionState {
  start: number;
  query: string;
  activeIndex: number;
}

/**
 * Textarea with "@" member autocomplete: full keyboard support
 * (arrows + Enter/Tab to pick, Escape to dismiss) and the
 * combobox/listbox ARIA wiring screen readers expect.
 */
function MentionTextarea({
  value,
  onChange,
  onPickMention,
  onSubmitShortcut,
  members,
  ariaLabel,
  placeholder,
  rows = 2,
  autoFocus = false,
  disabled = false,
}: {
  value: string;
  onChange: (value: string) => void;
  onPickMention: (member: BoardMember) => void;
  onSubmitShortcut: () => void;
  members: BoardMember[];
  ariaLabel: string;
  placeholder: string;
  rows?: number;
  autoFocus?: boolean;
  disabled?: boolean;
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const listboxId = useId();
  const [mention, setMention] = useState<MentionState | null>(null);
  const options = useMemo(
    () => (mention ? filterMentionMembers(members, mention.query) : []),
    [members, mention],
  );
  const open = mention !== null && options.length > 0;
  const activeIndex = mention
    ? Math.min(mention.activeIndex, Math.max(0, options.length - 1))
    : 0;

  function refreshMention(text: string, caret: number) {
    const found = findMentionQuery(text, caret);
    setMention(
      found ? { start: found.start, query: found.query, activeIndex: 0 } : null,
    );
  }

  function pick(member: BoardMember) {
    const textarea = textareaRef.current;
    if (!textarea || !mention) return;
    const caret = textarea.selectionStart ?? value.length;
    const inserted = `@${member.displayName} `;
    const next = value.slice(0, mention.start) + inserted + value.slice(caret);
    onChange(next);
    onPickMention(member);
    setMention(null);
    requestAnimationFrame(() => {
      textarea.focus();
      const position = mention.start + inserted.length;
      textarea.setSelectionRange(position, position);
    });
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      setMention(null);
      onSubmitShortcut();
      return;
    }
    if (!open) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      setMention((current) =>
        current
          ? {
              ...current,
              activeIndex:
                (activeIndex + delta + options.length) % options.length,
            }
          : current,
      );
    } else if (event.key === "Enter" || event.key === "Tab") {
      const member = options[activeIndex];
      if (member) {
        event.preventDefault();
        pick(member);
      }
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setMention(null);
    }
  }

  return (
    <div className="relative min-w-0 flex-1">
      <textarea
        ref={textareaRef}
        className="input resize-y"
        aria-label={ariaLabel}
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-activedescendant={
          open ? `${listboxId}-option-${activeIndex}` : undefined
        }
        role="combobox"
        placeholder={placeholder}
        rows={rows}
        autoFocus={autoFocus}
        disabled={disabled}
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
          refreshMention(
            event.target.value,
            event.target.selectionStart ?? event.target.value.length,
          );
        }}
        onClick={(event) =>
          refreshMention(
            value,
            event.currentTarget.selectionStart ?? value.length,
          )
        }
        onKeyDown={onKeyDown}
        onBlur={() => {
          // Delay so a pointer pick (mousedown) lands first.
          setTimeout(() => setMention(null), 120);
        }}
      />
      {open && (
        <ul
          id={listboxId}
          role="listbox"
          aria-label="Mention a board member"
          className="animate-pop-in absolute right-0 bottom-full left-0 z-20 mb-2 max-h-56 overflow-y-auto rounded-xl border border-line bg-raised p-1.5 shadow-pop"
        >
          {options.map((member, index) => (
            <li
              key={member.id}
              id={`${listboxId}-option-${index}`}
              role="option"
              aria-selected={index === activeIndex}
              className={`flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 ${
                index === activeIndex ? "bg-accent-soft" : ""
              }`}
              onMouseDown={(event) => {
                event.preventDefault();
                pick(member);
              }}
              onMouseEnter={() =>
                setMention((current) =>
                  current ? { ...current, activeIndex: index } : current,
                )
              }
            >
              <span aria-hidden="true">
                <Avatar name={member.displayName} seed={member.id} size="sm" />
              </span>
              <span className="min-w-0 flex-1 truncate text-sm font-semibold text-ink">
                {member.displayName}
              </span>
              <span className="text-xs text-muted capitalize">
                {member.role}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function mentionIdsFor(
  body: string,
  members: BoardMember[],
  pickedIds: ReadonlySet<string>,
): string[] {
  const ids = new Set(resolveMentionIds(body, members));
  for (const id of pickedIds) {
    const member = members.find((entry) => entry.id === id);
    if (
      member &&
      body.toLowerCase().includes(`@${member.displayName.toLowerCase()}`)
    )
      ids.add(id);
  }
  return [...ids];
}

function CharacterHint({ value }: { value: string }) {
  const remaining = COMMENT_MAX_LENGTH - value.trim().length;
  if (remaining > 400) return null;
  return (
    <span
      className={`tnum text-xs ${remaining < 0 ? "font-semibold text-danger" : "text-muted"}`}
      aria-live="polite"
    >
      {remaining < 0
        ? `${-remaining} over the ${COMMENT_MAX_LENGTH} limit`
        : `${remaining} characters left`}
    </span>
  );
}

export default function CardCommentsSection({
  boardId,
  cardId,
  members,
  currentUser,
  boardRole,
  liveEvents,
  enabled,
  onCommentCount,
}: {
  boardId: string | null;
  cardId: string;
  members: BoardMember[];
  currentUser: { id: string; displayName: string } | null;
  boardRole: string;
  liveEvents: LiveCommentEvent[];
  enabled: boolean;
  onCommentCount: (cardId: string, count: number) => void;
}) {
  const [fetched, setFetched] = useState<CommentRecord[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [total, setTotal] = useState<number | null>(null);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [draft, setDraft] = useState("");
  const [pickedIds, setPickedIds] = useState<Set<string>>(new Set());
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [editPickedIds, setEditPickedIds] = useState<Set<string>>(new Set());
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState("");
  const [, setTick] = useState(0);
  const listEndRef = useRef<HTMLDivElement>(null);
  const requestSeq = useRef(0);

  // Keep relative times honest while the dialog stays open.
  useEffect(() => {
    const timer = setInterval(() => setTick((value) => value + 1), 60_000);
    return () => clearInterval(timer);
  }, []);

  const load = useCallback(async () => {
    if (!boardId) return;
    const seq = ++requestSeq.current;
    setLoading(true);
    setLoadError("");
    try {
      const page = await request<CommentPage>(
        `/boards/${boardId}/cards/${cardId}/comments`,
      );
      if (seq !== requestSeq.current) return;
      setFetched(page.items);
      setNextCursor(page.nextCursor);
      setTotal(page.total);
    } catch {
      if (seq !== requestSeq.current) return;
      setLoadError("Could not load comments. Check your connection and retry.");
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [boardId, cardId]);

  useEffect(() => {
    if (!enabled) return;
    setFetched([]);
    setNextCursor(null);
    setTotal(null);
    setDraft("");
    setPickedIds(new Set());
    setSendError("");
    setEditingId(null);
    setConfirmDeleteId(null);
    setDeleteError("");
    void load();
  }, [enabled, load]);

  const comments = useMemo(
    () => mergeComments(fetched, liveEvents, cardId),
    [fetched, liveEvents, cardId],
  );

  // The page total is the authoritative card-face count (the loaded
  // window may be only the newest page). Realtime comment events
  // carry their own exact count, so this only fires on fetch and on
  // local send/delete adjustments below.
  useEffect(() => {
    if (enabled && total !== null) onCommentCount(cardId, total);
  }, [cardId, total, enabled, onCommentCount]);

  async function loadEarlier() {
    if (!boardId || !nextCursor || loadingEarlier) return;
    setLoadingEarlier(true);
    try {
      const page = await request<CommentPage>(
        `/boards/${boardId}/cards/${cardId}/comments?cursor=${encodeURIComponent(nextCursor)}`,
      );
      setFetched((current) => {
        const known = new Set(current.map((comment) => comment.id));
        return [
          ...page.items.filter((comment) => !known.has(comment.id)),
          ...current,
        ];
      });
      setNextCursor(page.nextCursor);
      setTotal(page.total);
    } catch {
      setLoadError("Could not load earlier comments. Retry in a moment.");
    } finally {
      setLoadingEarlier(false);
    }
  }

  async function send() {
    const body = draft.trim();
    if (!boardId || !body || body.length > COMMENT_MAX_LENGTH || sending)
      return;
    setSending(true);
    setSendError("");
    try {
      const created = await request<CommentRecord>(
        `/boards/${boardId}/cards/${cardId}/comments`,
        {
          method: "POST",
          body: JSON.stringify({
            body,
            mentionedUserIds: mentionIdsFor(body, members, pickedIds),
          }),
        },
      );
      setFetched((current) => [
        ...current.filter((comment) => comment.id !== created.id),
        created,
      ]);
      setTotal((current) => (current === null ? current : current + 1));
      setDraft("");
      setPickedIds(new Set());
      requestAnimationFrame(() => {
        listEndRef.current?.scrollIntoView({
          block: "nearest",
          behavior: window.matchMedia("(prefers-reduced-motion: reduce)")
            .matches
            ? "auto"
            : "smooth",
        });
      });
    } catch (error) {
      setSendError(
        error instanceof Error ? error.message : "Could not post the comment",
      );
    } finally {
      setSending(false);
    }
  }

  function startEdit(comment: CommentRecord) {
    setEditingId(comment.id);
    setEditDraft(comment.body);
    setEditPickedIds(
      new Set(comment.mentions.map((mention) => mention.userId)),
    );
    setEditError("");
    setConfirmDeleteId(null);
  }

  async function saveEdit(comment: CommentRecord) {
    const body = editDraft.trim();
    if (!boardId || !body || body.length > COMMENT_MAX_LENGTH || editSaving)
      return;
    setEditSaving(true);
    setEditError("");
    try {
      const updated = await request<CommentRecord>(
        `/boards/${boardId}/cards/${cardId}/comments/${comment.id}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            body,
            mentionedUserIds: mentionIdsFor(body, members, editPickedIds),
          }),
        },
      );
      setFetched((current) =>
        current.map((entry) => (entry.id === updated.id ? updated : entry)),
      );
      setEditingId(null);
    } catch (error) {
      setEditError(
        error instanceof Error ? error.message : "Could not save the comment",
      );
    } finally {
      setEditSaving(false);
    }
  }

  async function remove(comment: CommentRecord) {
    if (!boardId || deletingId) return;
    setDeletingId(comment.id);
    setDeleteError("");
    try {
      await request(
        `/boards/${boardId}/cards/${cardId}/comments/${comment.id}`,
        { method: "DELETE" },
      );
      setFetched((current) =>
        current.filter((entry) => entry.id !== comment.id),
      );
      setTotal((current) =>
        current === null ? current : Math.max(0, current - 1),
      );
      setConfirmDeleteId(null);
      if (editingId === comment.id) setEditingId(null);
    } catch (error) {
      setDeleteError(
        error instanceof Error ? error.message : "Could not delete the comment",
      );
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <section aria-label="Card comments" className="border-t border-line pt-5">
      <div className="mb-4 flex items-baseline gap-2">
        <h3 className="eyebrow">Comments</h3>
        {!loading && !loadError && total !== null && (
          <span className="tnum text-xs font-semibold text-muted">{total}</span>
        )}
      </div>

      {loading && comments.length === 0 ? (
        <div className="grid gap-4 py-1" aria-label="Loading comments">
          {[0, 1].map((index) => (
            <div key={index} className="flex items-start gap-3">
              <span className="skeleton h-8 w-8 shrink-0 !rounded-full" />
              <span className="grid flex-1 gap-2 pt-1">
                <span className="skeleton h-3.5 w-32" />
                <span className="skeleton h-10 w-full" />
              </span>
            </div>
          ))}
        </div>
      ) : loadError && comments.length === 0 ? (
        <div className="grid place-items-center px-4 py-8 text-center">
          <p className="text-sm font-medium text-danger" role="alert">
            {loadError}
          </p>
          <button
            type="button"
            className="btn btn-soft mt-4"
            onClick={() => void load()}
          >
            Retry
          </button>
        </div>
      ) : comments.length === 0 ? (
        <div className="animate-pop-in grid place-items-center px-4 py-8 text-center">
          <span className="mb-3 grid h-11 w-11 place-items-center rounded-2xl bg-accent-soft text-accent">
            <MessageSquare size={20} aria-hidden="true" />
          </span>
          <p className="font-display text-[0.9375rem] font-bold text-ink">
            No comments yet
          </p>
          <p className="mt-1 max-w-64 text-sm leading-relaxed text-muted">
            Start the conversation — mention a teammate with @ to loop them in.
          </p>
        </div>
      ) : (
        <>
          {nextCursor && (
            <button
              type="button"
              className="btn btn-soft mb-4 w-full"
              disabled={loadingEarlier}
              onClick={() => void loadEarlier()}
            >
              {loadingEarlier
                ? "Loading earlier comments…"
                : "Load earlier comments"}
            </button>
          )}
          <ol className="grid gap-4" aria-label="Comments">
            {comments.map((comment) => {
              const isAuthor = currentUser?.id === comment.authorId;
              const canDelete = isAuthor || boardRole === "owner";
              const editing = editingId === comment.id;
              const confirming = confirmDeleteId === comment.id;
              return (
                <li key={comment.id} className="animate-pop-in flex gap-3">
                  <span aria-hidden="true">
                    <Avatar
                      name={comment.authorName}
                      seed={comment.authorId}
                      size="md"
                    />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
                      <strong className="font-bold text-ink">
                        {comment.authorName}
                      </strong>
                      <span
                        className="tnum text-xs text-muted"
                        title={new Date(comment.createdAt).toLocaleString()}
                      >
                        {formatRelativeTime(comment.createdAt)}
                      </span>
                      {comment.editedAt && (
                        <span
                          className="text-xs text-muted italic"
                          title={`Edited ${new Date(comment.editedAt).toLocaleString()}`}
                        >
                          edited
                        </span>
                      )}
                    </p>
                    {editing ? (
                      <div className="mt-2 grid gap-2">
                        <MentionTextarea
                          value={editDraft}
                          onChange={setEditDraft}
                          onPickMention={(member) =>
                            setEditPickedIds(
                              (current) => new Set([...current, member.id]),
                            )
                          }
                          onSubmitShortcut={() => void saveEdit(comment)}
                          members={members}
                          ariaLabel="Edit comment"
                          placeholder="Edit your comment…"
                          rows={3}
                          autoFocus
                          disabled={editSaving}
                        />
                        {editError && (
                          <p
                            className="text-sm font-medium text-danger"
                            role="alert"
                          >
                            {editError}
                          </p>
                        )}
                        <div className="flex flex-wrap items-center gap-2">
                          <CharacterHint value={editDraft} />
                          <span className="ml-auto flex gap-2">
                            <button
                              type="button"
                              className="btn btn-soft"
                              disabled={editSaving}
                              onClick={() => setEditingId(null)}
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              className="btn btn-primary"
                              disabled={
                                editSaving ||
                                !editDraft.trim() ||
                                editDraft.trim().length > COMMENT_MAX_LENGTH
                              }
                              onClick={() => void saveEdit(comment)}
                            >
                              {editSaving ? "Saving…" : "Save comment"}
                            </button>
                          </span>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="mt-1.5 rounded-2xl rounded-tl-md border border-line bg-muted-surface px-3.5 py-2.5">
                          <CommentBody comment={comment} />
                        </div>
                        {(isAuthor || canDelete) &&
                          (confirming ? (
                            <div className="animate-pop-in mt-2 flex flex-wrap items-center gap-2 rounded-xl bg-danger-soft px-3 py-2">
                              <p className="text-sm font-medium text-danger">
                                Delete this comment?
                              </p>
                              <span className="ml-auto flex gap-2">
                                <button
                                  type="button"
                                  className="btn btn-soft"
                                  disabled={deletingId === comment.id}
                                  onClick={() => setConfirmDeleteId(null)}
                                >
                                  Keep it
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-danger"
                                  autoFocus
                                  disabled={deletingId === comment.id}
                                  onClick={() => void remove(comment)}
                                >
                                  {deletingId === comment.id
                                    ? "Deleting…"
                                    : "Delete comment"}
                                </button>
                              </span>
                            </div>
                          ) : (
                            <div className="mt-1.5 flex gap-1">
                              {isAuthor && (
                                <button
                                  type="button"
                                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs font-semibold text-muted transition hover:bg-hover hover:text-ink"
                                  aria-label={`Edit comment by ${comment.authorName}`}
                                  onClick={() => startEdit(comment)}
                                >
                                  <Pencil size={12} aria-hidden="true" /> Edit
                                </button>
                              )}
                              {canDelete && (
                                <button
                                  type="button"
                                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs font-semibold text-muted transition hover:bg-danger-soft hover:text-danger"
                                  aria-label={`Delete comment by ${comment.authorName}`}
                                  onClick={() => {
                                    setDeleteError("");
                                    setConfirmDeleteId(comment.id);
                                  }}
                                >
                                  <Trash2 size={12} aria-hidden="true" /> Delete
                                </button>
                              )}
                            </div>
                          ))}
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        </>
      )}
      <div ref={listEndRef} />
      {deleteError && (
        <p className="mt-3 text-sm font-medium text-danger" role="alert">
          {deleteError}
        </p>
      )}
      {loadError && comments.length > 0 && (
        <p className="mt-3 text-sm font-medium text-danger" role="alert">
          {loadError}
        </p>
      )}

      <div className="mt-5 flex items-start gap-3">
        <span aria-hidden="true">
          <Avatar
            name={currentUser?.displayName ?? "You"}
            seed={currentUser?.id}
            size="md"
          />
        </span>
        <div className="grid min-w-0 flex-1 gap-2">
          <MentionTextarea
            value={draft}
            onChange={setDraft}
            onPickMention={(member) =>
              setPickedIds((current) => new Set([...current, member.id]))
            }
            onSubmitShortcut={() => void send()}
            members={members}
            ariaLabel="Write a comment"
            placeholder="Write a comment… use @ to mention a teammate"
            rows={2}
            disabled={sending}
          />
          {sendError && (
            <p className="text-sm font-medium text-danger" role="alert">
              {sendError}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <span className="hidden text-xs text-muted sm:inline">
              Ctrl+Enter to post
            </span>
            <CharacterHint value={draft} />
            <button
              type="button"
              className="btn btn-primary ml-auto"
              disabled={
                sending ||
                !draft.trim() ||
                draft.trim().length > COMMENT_MAX_LENGTH
              }
              onClick={() => void send()}
            >
              <SendHorizontal size={14} aria-hidden="true" />
              {sending ? "Posting…" : "Comment"}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
