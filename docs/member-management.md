# Member management

The Share dialog is the board's member panel: who is on the board,
who is invited, and what each person may do. Invite links are
7-day, single-use and bound to the invited email. When the operator
has configured SMTP outside demo mode, the invitation is emailed and
accepting it requires that same address to be a verified Flowboard
account — SMTP only delivers the link; accounts and passwords live
in Flowboard. Without SMTP the owner still gets the link to share
manually. Setup:
[DEPLOY-DOCKER.md](../DEPLOY-DOCKER.md#email-verification-and-password-reset).

- **Everyone** on the board sees the member list (avatar, name,
  email, role, live presence) from **Share** (owner) / **Members**
  (editor/viewer). Outsiders get `403`, like every board route.
- **The owner** additionally sees pending invitations (email, role,
  expiry), creates invite links, changes editor ↔ viewer roles,
  removes members and revokes invitations. Writes require the real
  `manage-members` permission, re-checked inside the mutation
  transaction — the UI only mirrors it.
- **Editors and viewers** see the list read-only and can **leave**
  the board themselves, with a confirmation that spells out the
  consequences.
- Role copy says what the role does: **"Viewer — can view and
  comment"**.

## Invariants

- **The owner is protected.** Nobody can remove or demote the owner,
  and the owner cannot leave or remove themselves, so a board is
  never left ownerless. Attempts answer `409` with the reason.
  `owner` is not an assignable role either; the API rejects it with
  `400`.
- **Ownership transfer needs acceptance.** The owner offers
  ownership to a current member; the offer expires in seven days,
  either side can cancel it, and ownership changes only when the
  recipient accepts, at which point the previous owner becomes an
  editor. The demo account can neither offer nor receive ownership,
  so a public-demo visitor cannot transfer the showcase board to
  themselves.
- **Pending invitations are owner-only data.** The panel payload
  returns an empty invitation list to editors/viewers, realtime
  `invitation.revoked` events carry no email, and the activity entry
  records only the invited role — activity is readable by every
  member, an invitee who never joined is not.
- **One live link per email.** Re-inviting an address replaces its
  previous invitation, so forwarded old links die instead of
  multiplying valid tokens. At most **50 pending invitations** per
  board (anti-abuse ceiling, `409` beyond it); expired invitations
  are cleaned up when a new one is created.

## Effects are immediate

Every change commits with its activity entry in one transaction and
is broadcast as a sequenced realtime event (additive v2):
`member.updated`, `member.removed`, `member.left`,
`invitation.revoked`, each followed by its `activity.created`.

- **Role change** applies on the next API request (permissions are
  checked per request, never cached in the token) and live in open
  windows: a downgraded editor's board turns read-only with a toast
  explaining the new role; commenting keeps working.
- **Removal / leaving** deletes the membership, so the next request
  answers `403` and new socket tickets are refused. The affected
  client receives `member.removed`/`member.left`, shows a toast and
  exits the board; the server then closes their sockets for that
  board (on every instance, via the Redis fan-out) and clears their
  presence, so no further board data reaches them even if the client
  ignores the event. If the event itself was missed, the resync
  snapshot answers `403` and the client leaves the ghost board the
  same way.
- **Assigned cards are unassigned** (active and archived, so a
  restore cannot resurrect a ghost assignee), with version bumps
  carried in the event so clients stay exact. **Automations that
  assign to the departing person switch off** in the same
  transaction with the reason ("The person this rule
  assigns is no longer on the board.") and its `automation.disabled`
  activity entry. Comments, mentions and activity history are
  preserved with their author names.
- **Revoking** deletes the invitation row: the token hash is gone,
  so the link dies immediately. There is deliberately **no
  `revoked_at` column** — keeping credential material around for
  audit would be worse than the activity entry that already records
  who revoked what role, and when. The only migration
  (`0010_member_management.sql`) widens the activity log's
  action/entity check constraints for the new entries.

## API

| Route                                          | Who        | Notes                                              |
| ---------------------------------------------- | ---------- | -------------------------------------------------- |
| `GET /boards/:id/members`                      | any member | `{ members, invitations }`; invitations owner-only |
| `PATCH /boards/:id/members/:userId` `{ role }` | owner      | `editor`/`viewer`; no-op is idempotent             |
| `DELETE /boards/:id/members/:userId`           | owner      | unassigns + disables assign rules                  |
| `POST /boards/:id/members/leave`               | non-owner  | owner gets `409`                                   |
| `DELETE /boards/:id/invites/:invitationId`     | owner      | link dies immediately                              |
| `POST /boards/:id/invites`                     | owner      | replaces same-email invite; cap 50                 |

Errors use the standard shape: `403` permission, `404` unknown
member/invitation, `409` owner protection / invitation cap, `400`
invalid role. Schemas live in `packages/shared` (`membersPanelSchema`,
`updateMemberRoleSchema`, domain rules in `domain/members.ts`).

## Demo seed

The seeded team (Maya, Diego, Sofia, Lucas, Ana as editors, Noah as
viewer) shows in the panel like any real team, and the demo sandbox
is the board owner. Because a sandbox is disposable, its settings
are read-only: the panel and account settings render disabled for
demo sessions, and the API answers 403 for role changes, removal,
leaving, invitations, revocation and ownership transfer attempted as
a demo session. Visitors work on the board content inside their own
sandbox, never on who belongs to it. Signing out discards the
sandbox; the canonical board and its memberships are never mutated
by a session. Demo addresses are reserved: they cannot be
registered or invited to another board.
