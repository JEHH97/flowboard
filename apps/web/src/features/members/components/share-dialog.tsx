"use client";

import { useI18n } from "../../../shared/lib/i18n";
import { useCallback, useEffect, useRef, useState } from "react";
import { Crown, Link2, LogOut, Mail, UserMinus, X } from "lucide-react";
import {
  invitationExpiryLabel,
  roleOptionLabel,
  ROLE_DESCRIPTIONS,
  ROLE_LABELS,
  type BoardRole,
} from "@flowboard/shared";
import { request } from "../../../shared/lib/board-api";
import Avatar from "../../../shared/ui/avatar";
import { ConfirmDialog, Dialog } from "../../../shared/ui/dialogs";
import Select from "../../../shared/ui/select";
import type {
  BoardMember,
  MembersPanelData,
  PendingInvitation,
  User,
  Viewer,
} from "../../../shared/lib/board-types";

type ConfirmState =
  | { kind: "remove"; member: BoardMember }
  | { kind: "revoke"; invitation: PendingInvitation }
  | { kind: "leave" }
  | null;

const ROLE_ORDER: Record<string, number> = { owner: 0, editor: 1, viewer: 2 };

function sortMembers(members: BoardMember[]): BoardMember[] {
  return [...members].sort(
    (a, b) =>
      (ROLE_ORDER[a.role] ?? 3) - (ROLE_ORDER[b.role] ?? 3) ||
      a.displayName.localeCompare(b.displayName),
  );
}

/**
 * Share dialog = member management panel. The owner invites, changes
 * roles, removes members and revokes pending invitations; editors
 * and viewers see the same list read-only and can leave the board.
 * Every change applies immediately (the API enforces it on the next
 * request and broadcasts it live), so there is no Save step — role
 * selects commit on change, destructive actions confirm first.
 */
export default function ShareDialog({
  open,
  boardId,
  boardName,
  currentUser,
  currentRole,
  liveMembers,
  viewers,
  liveVersion,
  onClose,
  onInvite,
  onMembersChange,
  onLeave,
  onToast,
}: {
  open: boolean;
  boardId: string | null;
  boardName: string;
  currentUser: User;
  currentRole: string;
  /** Board-state members, kept live by realtime events. */
  liveMembers: BoardMember[];
  viewers: Viewer[];
  /** Bumped by board-app on member/invitation events: refetch panel. */
  liveVersion: number;
  onClose: () => void;
  onInvite: (email: string, role: "editor" | "viewer") => Promise<void>;
  onMembersChange: (members: BoardMember[]) => void;
  onLeave: () => Promise<void>;
  onToast: (message: string) => void;
}) {
  const { t } = useI18n();
  const emailRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (open && window.matchMedia("(pointer: fine)").matches)
      emailRef.current?.focus({ preventScroll: true });
  }, [open]);
  const isOwner = currentRole === "owner";
  const [panel, setPanel] = useState<MembersPanelData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [email, setEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<"editor" | "viewer">("editor");
  const [inviting, setInviting] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState>(null);
  const [transfer, setTransfer] = useState<{
    id: string;
    toUserId: string;
    toName: string;
    expiresAt: string;
  } | null>(null);
  const [transferTarget, setTransferTarget] = useState("");
  const loadSeq = useRef(0);

  const load = useCallback(async () => {
    if (!boardId) return;
    const seq = ++loadSeq.current;
    setLoading(true);
    setError("");
    try {
      const data = await request<MembersPanelData>(
        `/boards/${boardId}/members`,
      );
      if (seq !== loadSeq.current) return;
      setPanel(data);
      onMembersChange(data.members);
      const ownership = await request<{ transfer: typeof transfer }>(
        `/boards/${boardId}/ownership-transfer`,
      ).catch(() => ({ transfer: null }));
      setTransfer(ownership.transfer);
    } catch (err) {
      if (seq !== loadSeq.current) return;
      setError(
        err instanceof Error ? err.message : t("Could not load members"),
      );
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [boardId, onMembersChange]);

  useEffect(() => {
    if (open) {
      setEmail("");
      setInviteRole("editor");
      setConfirm(null);
      void load();
    }
  }, [open, load]);

  // Someone else changed membership/invitations while this dialog is
  // open (or our own echo landed): refresh the panel in place.
  const firstLiveVersion = useRef(liveVersion);
  useEffect(() => {
    if (!open || liveVersion === firstLiveVersion.current) return;
    firstLiveVersion.current = liveVersion;
    void load();
  }, [liveVersion, open, load]);

  // Prefer the live board-state list once loaded so role changes and
  // removals from another window render instantly; the panel fetch
  // supplies invitations and the initial presence snapshot.
  const members = sortMembers(
    panel && liveMembers.length ? liveMembers : (panel?.members ?? []),
  );
  const invitations = panel?.invitations ?? [];
  const onlineIds = new Set(viewers.map((viewer) => viewer.userId));

  async function changeRole(member: BoardMember, role: "editor" | "viewer") {
    if (!boardId || busyId) return;
    setBusyId(member.id);
    setError("");
    try {
      const updated = await request<BoardMember>(
        `/boards/${boardId}/members/${member.id}`,
        { method: "PATCH", body: JSON.stringify({ role }) },
      );
      onMembersChange(
        members.map((entry) =>
          entry.id === member.id ? { ...entry, role: updated.role } : entry,
        ),
      );
      onToast(
        role === "viewer"
          ? `${member.displayName} is now a viewer — they can view and comment, but no longer edit.`
          : `${member.displayName} is now an editor — they can create, edit and move cards.`,
      );
      void load();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("Could not change the role"),
      );
      void load();
    } finally {
      setBusyId(null);
    }
  }

  async function runConfirm() {
    if (!boardId || !confirm) return;
    if (confirm.kind === "remove") {
      await request(`/boards/${boardId}/members/${confirm.member.id}`, {
        method: "DELETE",
      });
      onMembersChange(
        members.filter((entry) => entry.id !== confirm.member.id),
      );
      onToast(
        `${confirm.member.displayName} was removed from “${boardName}”. Their cards are now unassigned.`,
      );
    } else if (confirm.kind === "revoke") {
      await request(`/boards/${boardId}/invites/${confirm.invitation.id}`, {
        method: "DELETE",
      });
      onToast(
        `Invitation for ${confirm.invitation.email} revoked — that link no longer works.`,
      );
    } else {
      await onLeave();
    }
    setConfirm(null);
    if (confirm.kind !== "leave") void load();
  }

  return (
    <>
      <Dialog
        open={open}
        title={`${t("Share")} “${boardName}”`}
        eyebrow={t("Members")}
        wide
        onClose={onClose}
      >
        <div className="grid gap-6">
          {isOwner ? (
            <form
              className="grid gap-3"
              onSubmit={async (event) => {
                event.preventDefault();
                if (inviting || !email.trim()) return;
                setInviting(true);
                setError("");
                try {
                  await onInvite(email.trim(), inviteRole);
                  setEmail("");
                  void load();
                } catch (err) {
                  setError(
                    err instanceof Error ? err.message : t("Could not invite"),
                  );
                } finally {
                  setInviting(false);
                }
              }}
            >
              <label className="field-label">
                {t("Invite a teammate")}{" "}
                <span className="relative block">
                  <Mail
                    size={15}
                    aria-hidden="true"
                    className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted"
                  />
                  <input
                    ref={emailRef}
                    className="input !pl-9"
                    type="email"
                    required
                    value={email}
                    placeholder="teammate@example.com"
                    onChange={(event) => setEmail(event.target.value)}
                  />
                </span>
              </label>
              <div className="flex flex-wrap items-end gap-2">
                <label className="field-label min-w-0 flex-1 basis-56">
                  {t("Role")}{" "}
                  <Select
                    wrapperClassName="w-full"
                    value={inviteRole}
                    aria-label={t("Invitation role")}
                    onChange={(event) =>
                      setInviteRole(event.target.value as "editor" | "viewer")
                    }
                  >
                    <option value="editor">{roleOptionLabel("editor")}</option>
                    <option value="viewer">{roleOptionLabel("viewer")}</option>
                  </Select>
                </label>
                <button
                  type="submit"
                  className="btn btn-primary shrink-0"
                  disabled={inviting || !email.trim()}
                >
                  <Link2 size={14} aria-hidden="true" />
                  {inviting ? t("Creating link…") : t("Create invite link")}
                </button>
              </div>
              <p className="text-xs leading-relaxed text-muted">
                {t(
                  "The link works once, only for that email, and expires in 7 days. Inviting the same email again replaces the old link.",
                )}{" "}
              </p>
            </form>
          ) : (
            <p className="rounded-xl bg-muted-surface px-3.5 py-3 text-sm leading-relaxed text-muted ring-1 ring-line">
              {t("You are a")} {currentRole} {t("on this board —")}{" "}
              {ROLE_DESCRIPTIONS[currentRole as BoardRole]?.toLowerCase() ??
                t("you can view and comment")}
              {t(
                ". Only the board owner can invite people or change roles.",
              )}{" "}
            </p>
          )}

          <section aria-label={t("Board members")}>
            <h3 className="mb-2 flex items-baseline justify-between text-sm font-bold text-ink">
              {t("Members")}{" "}
              <span className="tnum text-xs font-semibold text-muted">
                {members.length}
              </span>
            </h3>
            {loading && !panel ? (
              <div className="grid gap-2" aria-label={t("Loading members")}>
                {[0, 1, 2].map((index) => (
                  <div key={index} className="skeleton h-14 rounded-xl" />
                ))}
              </div>
            ) : members.length === 0 ? (
              <p className="rounded-xl bg-muted-surface px-3.5 py-3 text-sm text-muted ring-1 ring-line">
                {t("No members to show yet.")}{" "}
              </p>
            ) : (
              <ul className="grid gap-1.5">
                {members.map((member) => {
                  // The live presence stream is the truth once it has
                  // spoken; the panel snapshot only covers first paint.
                  const online = viewers.length
                    ? onlineIds.has(member.id)
                    : member.online === true;
                  const isSelf = member.id === currentUser.id;
                  return (
                    <li
                      key={member.id}
                      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl px-2.5 py-2 ring-1 ring-transparent transition hover:bg-hover hover:ring-line"
                    >
                      <span className="relative shrink-0">
                        <Avatar name={member.displayName} seed={member.id} />
                        <span
                          className={`absolute -right-0.5 -bottom-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-surface ${
                            online ? "bg-accent" : "bg-line-strong"
                          }`}
                          aria-hidden="true"
                        />
                      </span>
                      <span className="min-w-0 flex-1 basis-40">
                        <span className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-sm font-bold text-ink">
                            {member.displayName}
                          </span>
                          {isSelf && (
                            <span className="rounded-full bg-accent-soft px-1.5 py-px text-[10px] font-bold tracking-wide text-accent-strong uppercase">
                              {t("You")}{" "}
                            </span>
                          )}
                          {member.role === "owner" && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-muted-surface px-1.5 py-px text-[10px] font-bold tracking-wide text-muted uppercase ring-1 ring-line">
                              <Crown size={10} aria-hidden="true" />{" "}
                              {t("Owner")}{" "}
                            </span>
                          )}
                        </span>
                        <span className="block truncate text-xs text-muted">
                          {member.email}
                          {" · "}
                          {online ? t("Online now") : t("Offline")}
                        </span>
                      </span>
                      {isOwner && member.role !== "owner" ? (
                        <span className="flex shrink-0 items-center gap-1.5">
                          <Select
                            wrapperClassName="w-[7.75rem]"
                            value={member.role}
                            disabled={busyId === member.id}
                            aria-label={`${t("Role for")} ${member.displayName}`}
                            onChange={(event) =>
                              void changeRole(
                                member,
                                event.target.value as "editor" | "viewer",
                              )
                            }
                          >
                            <option value="editor">{t("Editor")}</option>
                            <option value="viewer">{t("Viewer")}</option>
                          </Select>
                          <button
                            type="button"
                            className="btn btn-soft !px-2.5 !text-danger"
                            disabled={busyId === member.id}
                            aria-label={`${t("Remove")} ${member.displayName} ${t("from the board")}`}
                            onClick={() =>
                              setConfirm({ kind: "remove", member })
                            }
                          >
                            <UserMinus size={14} aria-hidden="true" />
                            <span className="hidden sm:inline">
                              {t("Remove")}
                            </span>
                          </button>
                        </span>
                      ) : (
                        <span className="shrink-0 rounded-full bg-muted-surface px-2.5 py-1 text-xs font-bold text-ink-soft ring-1 ring-line">
                          {ROLE_LABELS[member.role as BoardRole] ?? member.role}
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {isOwner && (
              <p className="mt-2 text-xs leading-relaxed text-muted">
                {t(
                  "Viewers can view and comment but cannot edit cards. Role changes and removals apply immediately, including to open windows.",
                )}{" "}
              </p>
            )}
          </section>

          {isOwner && (
            <section aria-label={t("Pending invitations")}>
              <h3 className="mb-2 flex items-baseline justify-between text-sm font-bold text-ink">
                {t("Pending invitations")}{" "}
                <span className="tnum text-xs font-semibold text-muted">
                  {invitations.length}
                </span>
              </h3>
              {loading && !panel ? (
                <div className="skeleton h-12 rounded-xl" />
              ) : invitations.length === 0 ? (
                <p className="rounded-xl bg-muted-surface px-3.5 py-3 text-sm text-muted ring-1 ring-line">
                  {t(
                    "No pending invitations. Create an invite link above and it will wait here until it is accepted, revoked or expires.",
                  )}{" "}
                </p>
              ) : (
                <ul className="grid gap-1.5">
                  {invitations.map((invitation) => (
                    <li
                      key={invitation.id}
                      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl bg-muted-surface px-3 py-2.5 ring-1 ring-line"
                    >
                      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-surface text-muted ring-1 ring-line">
                        <Mail size={14} aria-hidden="true" />
                      </span>
                      <span className="min-w-0 flex-1 basis-40">
                        <span className="block truncate text-sm font-semibold text-ink">
                          {invitation.email}
                        </span>
                        <span
                          className="block text-xs text-muted"
                          title={new Date(
                            invitation.expiresAt,
                          ).toLocaleString()}
                        >
                          {ROLE_LABELS[invitation.role]} ·{" "}
                          {invitationExpiryLabel(invitation.expiresAt)}
                        </span>
                      </span>
                      <button
                        type="button"
                        className="btn btn-soft shrink-0 !px-2.5 !text-danger"
                        aria-label={`${t("Revoke invitation for")} ${invitation.email}`}
                        onClick={() =>
                          setConfirm({ kind: "revoke", invitation })
                        }
                      >
                        <X size={14} aria-hidden="true" /> {t("Revoke")}{" "}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          <section
            aria-label={t("Ownership")}
            className="rounded-2xl border border-line bg-muted-surface/60 p-3.5"
          >
            <h3 className="flex items-center gap-2 text-sm font-bold text-ink">
              <Crown size={15} /> {t("Ownership")}{" "}
            </h3>
            {transfer ? (
              <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted">
                <span className="flex-1">
                  {t("Offered to")}{" "}
                  <strong className="text-ink">{transfer.toName}</strong>{" "}
                  {t("until")}{" "}
                  {new Date(transfer.expiresAt).toLocaleDateString()}.
                </span>
                {transfer.toUserId === currentUser.id && (
                  <button
                    type="button"
                    className="btn btn-primary !py-1.5"
                    onClick={async () => {
                      await request(
                        `/boards/${boardId}/ownership-transfer/${transfer.id}/accept`,
                        { method: "POST", body: "{}" },
                      );
                      onToast("You are now the board owner.");
                      setTransfer(null);
                      void load();
                    }}
                  >
                    {t("Accept ownership")}{" "}
                  </button>
                )}
                {(isOwner || transfer.toUserId === currentUser.id) && (
                  <button
                    type="button"
                    className="btn btn-soft !py-1.5"
                    onClick={async () => {
                      await request(
                        `/boards/${boardId}/ownership-transfer/${transfer.id}`,
                        { method: "DELETE" },
                      );
                      setTransfer(null);
                      onToast("Ownership offer cancelled.");
                    }}
                  >
                    {t("Cancel offer")}{" "}
                  </button>
                )}
              </div>
            ) : isOwner ? (
              <form
                className="mt-2 flex flex-wrap gap-2"
                onSubmit={async (event) => {
                  event.preventDefault();
                  if (!transferTarget) return;
                  const created = await request<typeof transfer>(
                    `/boards/${boardId}/ownership-transfer`,
                    {
                      method: "POST",
                      body: JSON.stringify({ toUserId: transferTarget }),
                    },
                  );
                  setTransfer(created);
                  onToast("Ownership offer sent. It expires in 7 days.");
                }}
              >
                <Select
                  wrapperClassName="min-w-48 flex-1"
                  aria-label={t("New owner")}
                  value={transferTarget}
                  onChange={(event) => setTransferTarget(event.target.value)}
                >
                  <option value="">{t("Choose a member…")}</option>
                  {members
                    .filter((member) => member.role !== "owner")
                    .map((member) => (
                      <option key={member.id} value={member.id}>
                        {member.displayName} · {member.role}
                      </option>
                    ))}
                </Select>
                <button
                  type="submit"
                  className="btn btn-soft"
                  disabled={!transferTarget}
                >
                  {t("Transfer ownership")}{" "}
                </button>
                <p className="w-full text-xs text-muted">
                  {t(
                    "You stay owner until they accept. The demo account cannot transfer or receive ownership.",
                  )}{" "}
                </p>
              </form>
            ) : (
              <p className="mt-1 text-sm text-muted">
                {t("Only the owner can offer ownership.")}{" "}
              </p>
            )}
          </section>

          {error && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-danger/10 px-3.5 py-3 text-sm font-medium text-danger ring-1 ring-danger/25"
            >
              <span>{error}</span>
              <button
                type="button"
                className="btn btn-soft !min-h-8 !px-2.5 text-xs"
                onClick={() => void load()}
              >
                {t("Retry")}{" "}
              </button>
            </div>
          )}

          {!isOwner && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
              <p className="min-w-0 flex-1 basis-56 text-xs leading-relaxed text-muted">
                {t(
                  "Leaving removes your access immediately. Cards assigned to you become unassigned; your comments and history stay.",
                )}{" "}
              </p>
              <button
                type="button"
                className="btn btn-soft shrink-0 !text-danger"
                onClick={() => setConfirm({ kind: "leave" })}
              >
                <LogOut size={14} aria-hidden="true" /> {t("Leave board")}{" "}
              </button>
            </div>
          )}
        </div>
      </Dialog>

      <ConfirmDialog
        open={confirm !== null}
        title={
          confirm?.kind === "remove"
            ? `Remove ${confirm.member.displayName}?`
            : confirm?.kind === "revoke"
              ? t("Revoke this invitation?")
              : t("Leave this board?")
        }
        message={
          confirm?.kind === "remove"
            ? `${confirm.member.displayName} will immediately lose access to “${boardName}”, including any window they have open. Cards assigned to them become unassigned and automations that assign to them switch off. Their comments and history stay, and you can invite them again later.`
            : confirm?.kind === "revoke"
              ? `The invite link for ${confirm.invitation.email} will stop working immediately. You can create a new invitation for them at any time.`
              : `You will immediately lose access to “${boardName}”. Cards assigned to you become unassigned and automations that assign to you switch off. Your comments and history stay, and the owner can invite you again later.`
        }
        confirmLabel={
          confirm?.kind === "remove"
            ? "Remove member"
            : confirm?.kind === "revoke"
              ? t("Revoke invitation")
              : "Leave board"
        }
        onCancel={() => setConfirm(null)}
        onConfirm={runConfirm}
      />
    </>
  );
}
