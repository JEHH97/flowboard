# Features

How Flowboard behaves today, feature by feature. Roles are owner,
editor and viewer per board; the permission table is in the
[README](../README.md#roles-and-permissions) and member administration
is documented in [member management](member-management.md).

## Boards, columns and cards

Cards and columns drag with mouse, touch long-press or keyboard.
Ordering is fractional and server-computed with optimistic-concurrency
versions, so simultaneous moves conflict cleanly instead of losing
updates. Search is accent-insensitive and combines with label,
assignee, priority and overdue filters. Labels are board-scoped and
coloured; cards carry priority, start date and due date, and columns
can carry a soft WIP limit that warns without blocking work. The
interface is available in English and Spanish, with an onboarding
checklist and a personal My tasks view across boards.

## Navigation

The topbar stays minimal: board identity, live status, presence,
search, notifications, Share/Members and the user menu. Everything
board-scoped lives in one **Board** menu grouped by intent — View
(filters, analytics, search, command palette), Collaborate (members,
activity, My tasks), Automate (automations, templates) and Data
(archived, export/import, settings). Language and theme live in the
user menu, not the topbar. The command palette opens with Ctrl/⌘ K
or from the Board menu, so touch devices have a visible door to it.

On desktop the mouse wheel scrolls the column under the cursor
vertically and never slides the board sideways by accident;
Shift+wheel and trackpad sideways swipes scroll the board
horizontally, and dragging the board background (or empty column
space) pans it. Cards, buttons and inputs keep their own drag,
click and text-selection behaviour.

## Views and global search

The same board snapshot and filters drive Board, Calendar
(month/week, drag a card to change its due date), Table (sortable,
with inline title/priority/due/custom-field editing), Timeline
(start/due bars, no critical path) and Swimlanes grouped by
assignee. Lightweight Analytics summarizes cards by column,
assignee, label and priority, plus overdue/blocked counts and recent
activity. Global search looks across only the boards you belong to,
using PostgreSQL trigram indexes over card titles and descriptions,
with cursor pagination. Before you type, it offers suggestions that
are real queries with counts — assigned to me, overdue, recent cards
and the labels actually in use — so a suggestion always delivers
what it promises.

## Mobile and PWA

The phone gets the same features, not a reduced subset. Columns
swipe horizontally (a swipe starting on a card still moves the
board) and scroll vertically inside; menus become bottom sheets;
below 640 px the calendar is an agenda list grouped by day instead
of a squeezed grid, and the table keeps its first column sticky
while the rest scrolls sideways. Touch targets grow to roughly
40–44 px on coarse pointers, text inputs reach 16 px so iOS Safari
does not auto-zoom on focus, and drawers, sheets and toasts respect
the safe-area insets.

Flowboard is an installable PWA (manifest, 192/512 px and maskable
icons, standalone display). The service worker caches only the app
shell — the start page, manifest and icons — and serves it as an
offline fallback for navigation. It never caches `/api/` traffic,
auth, realtime or attachments, so board data is always live or
absent, never stale.

## Export, import and links

Export requires editor or owner; viewers cannot take a copy of the
board out. A board exports as versioned `flowboard-board/v1` JSON
(columns, WIP,
labels, custom fields and values, cards with priority/dates,
checklist groups, dependencies, comments, links, attachment metadata
(not file bytes) and automations) or as a cards CSV with custom-field
columns, with cells guarded against spreadsheet formula injection.
Import validates size and counts, is rate-limited per user, runs
transactionally through board creation, and also accepts a basic
Trello JSON export (lists, cards, labels, checklists and due dates;
Trello attachments are not imported). Cards can carry safe http(s)
link attachments with a title.
Attachment files travel in the ZIP export (`export.zip`: `board.json`
plus `attachments/<cardId>/…`, each attachment naming its path; up to
500 files / 100 MB per board, streamed). The JSON and CSV exports
carry attachment metadata only — file name, content type, size and
sha256, never the bytes — so for a full server backup also copy the
uploads volume (`/data/uploads`) alongside the database dump.

## API, webhooks, email and card buttons

Personal API tokens authenticate the public `/api/v1` REST API; an
OpenAPI document lives at `/api/v1/openapi.json`. Tokens carry `read`
and/or `write` scopes, are shown once and stored hashed, are capped
at 10 active per user, are rate-limited per token, and accept an
expiry chosen at creation — 90 days by default, up to 365 — and a
password change revokes every token. Tokens created before the
default existed keep their stored expiry until revoked. Board membership still applies:
a token sees only its owner's boards, at the owner's role.

Board webhooks are managed by the board owner only, because a
webhook sends board activity out. They POST signed HTTPS payloads
for activity events, with private-address SSRF blocking (one
generic "Webhook URL is not allowed" answer, so the endpoint is
not a DNS oracle), delivery pinned to the validated DNS answer
(no rebinding window), no redirect following, timeouts and
job-queue retries; `WEBHOOKS_ENABLED=false` disables them per
instance. Leaving a board, being removed, or handing ownership
over disables the departing person's webhooks, and automations
and card buttons stop with their creator's editor role.

Receivers verify a delivery from three headers:
`x-flowboard-timestamp` (Unix seconds), `x-flowboard-delivery`
(a unique id — deduplicate retries on it) and
`x-flowboard-signature: sha256=…`, the HMAC-SHA256 of
`<timestamp>.<raw body>` under the webhook secret. Reject
timestamps more than five minutes from your clock. (Deliveries
used to sign the body alone; receivers must move to the
timestamped form.) The signing secret is shown once and stored
in the database, where it must stay readable to sign deliveries
— database or backup access therefore implies webhook-secret
access.
Accounts live in Flowboard: user records, password hashes, sessions
and permissions are the API's and PostgreSQL's, never the mail
server's. Optional operator SMTP (`SMTP_URL`, `MAIL_FROM`, and
`SMTP_CA_FILE` for a relay chaining to a private CA) is only the
messenger: it sends invitation mail, a daily unread-notification
digest to verified accounts, email verification and password-reset
mail through the job queue. With SMTP outside demo mode, new
accounts activate from the emailed link and create their password
there; existing unverified accounts verify before accepting
invitations or creating persistent access. The demo never sends mail
and the product works without email, with verification and reset
shown as unavailable. Operator setup, step by step:
[DEPLOY-DOCKER.md](../DEPLOY-DOCKER.md#email-verification-and-password-reset).
Automations gain due-soon and due-overdue triggers scanned hourly,
and boards can define card action buttons (move, checklist, priority,
archive).

## Activity log

Every board mutation records exactly one activity entry in the same
transaction as the mutation, so a rollback leaves no phantom entry
and a committed change never lacks one. Entries snapshot the names
that matter (card title, source and destination columns, actor), so
history stays readable after renames and deletions. The log is
visible to every member, paginated by cursor, filterable per card,
and updates live while open. Automation effects and membership
changes are recorded the same way: nothing happens silently.

## Comments and mentions

Every role can comment, viewers included; editing cards stays
editor/owner. Only the author edits a comment; the author or the
board owner deletes one. Mentions are structured data validated
against board membership and highlighted in place. Mentions,
assignments, comments on cards you participate in, and due-soon or
overdue assigned cards create grouped in-app notifications in the
same transaction, delivered live to open windows. Descriptions and
comments support a safe Markdown subset (headings, emphasis, lists,
checklists, code, quotes and http(s) links); raw HTML stays inert
text and there is no HTML injection surface. Length and rate limits
keep a public board from becoming a spam target, and long threads
paginate by cursor.

## Checklists

Multiple named checklists per card, with add / rename / delete / reorder and
mark-done recording who completed each item. Progress (`2/3` plus a
thin bar) shows on the card face and updates live in every open
client. Editors and owners write; viewers read. Completing a
checklist does not move the card by itself: movement is an explicit
[automation rule](#automations), defined by the board.

## Archive and trash

Archiving is the primary, reversible action for cards and columns;
permanent deletion exists only inside the trash. Archiving a column
archives its cards with it, and restoring returns everything to its
preserved position. A card archived individually before its column
stays archived when the column is restored. Archived content is
excluded from the board, stats, search and filters, and is read-only
until restored. The undo toast restores through the same API, so
undo works across clients instead of hiding a deferred delete.

## Board templates

New boards can start blank or from thirteen predefined templates
(Software sprint, Simple Kanban, Bug triage, Product launch, Personal,
Content calendar, Hiring pipeline, Employee onboarding, Support
tickets, Simple sales pipeline, Event planning, Retrospective and
Roadmap Now / Next / Later), with
columns, coloured labels, optional sample cards and, where the flow
calls for it, automation rules. Seeding is one transaction; an
unknown template creates nothing. A new account's first board starts
from Simple Kanban. The activity log records which template a board
came from. Any board can be saved as a private or board-shared
template with an explicit preview choice for cards, checklists and
automations; members, assignees, comments and activity are never
copied. Card and checklist templates use the same versioned
`flowboard-template/v1` JSON for export and import, and pasting several
lines into a checklist creates one item per line.

## Automations

Boards carry user-defined **"when X, do Y"** rules. A rule is
deliberately small: one trigger, optional conditions, one action, so
it reads as one sentence and behaves predictably.

> When a checklist is completed and it is in In progress, move it to
> the bottom of In review.

| Slot       | Options                                                                                  |
| ---------- | ---------------------------------------------------------------------------------------- |
| Trigger    | Checklist completed · Checklist reopened · Card enters a column · Due soon · Due overdue |
| Conditions | Card is in column X (optional) · Card has label Y (optional)                             |
| Action     | Move to column Z (top/bottom) · Assign a person · Add a label · Archive                  |

Triggers are transitions, not states: _checklist completed_ fires
when the list crosses from incomplete to complete, _checklist
reopened_ on the way back, and _card enters a column_ when a card
arrives by drag, creation or another rule's move. Reordering inside a
column is not an entry, and restoring from the trash does not count
as entering. Due-soon and due-overdue triggers are scanned hourly
and fire once per due-date crossing. At most 25 rules per board;
references to columns, labels and people are validated against the
board on create and edit. Owners and editors manage rules; viewers
can read them.

### Execution: same transaction, never silent

Rules run on the server inside the same database transaction as the
mutation that triggered them, so trigger and effects commit or roll
back together. Every effect is explained three ways: a toast to the
person who triggered it, an activity entry naming the rule, and the
ordinary sequenced realtime events other clients apply live.

### Anti-loop contract

- Rules evaluate in deterministic order and always see the card's
  freshest state, including earlier actions in the same cascade.
- Each rule fires at most once per originating mutation, and at most
  five automation actions run per mutation. Two rules moving a card
  back and forth stop instead of ping-ponging.
- No-op actions do not fire: already in the destination column,
  already assigned, label already present.
- If a referenced column is archived or deleted, a label deleted, or
  the assignee leaves the board, the rule switches itself off with a
  human-readable reason shown in the panel. The original mutation
  still succeeds, and switching a broken rule back on is refused
  until its references resolve again.

### Going back is its own rule

A rule is not a state the board maintains. "When the checklist is
completed in In progress, move to In review" fires on the transition
and is done; unticking an item afterwards does not undo it by
itself. The return trip is another rule with the opposite trigger:

> When a checklist is reopened and it is in In review, move it to
> the bottom of In progress.

Templates and the demo board ship both directions as a pair, and the
panel's one-click examples create the pair together. A single rule
you create yourself does not reverse on its own; create its inverse
if you want the round trip. The pair cannot ping-pong: the forward
rule only matches in the origin column and the inverse only in the
destination.

## Rich cards

Cards can carry file attachments stored on the instance volume
(`UPLOAD_DIR`, `/data/uploads` in Compose). Uploading requires editor
or owner; only an allowlist of types is accepted (PNG/JPEG/GIF/WebP,
PDF, plain text/CSV/Markdown, ZIP and Office documents) and the file
bytes must match the declared type, so markup disguised as an image
is rejected. Per-file and per-board quota limits apply (10 MB and
100 MB by default). Downloads require board membership and are
served as `Content-Disposition: attachment` with `nosniff`.
`ATTACHMENTS_ENABLED=false` disables uploads, and uploads are also
disabled while the demo seed mode is on (`RUN_SEED=true`). There is
no antivirus scanning and no object storage: operators are
responsible for scanning and backing up the uploads volume.
Dependencies
mark a card as blocked by another card on the same board, reject
cycles, and surface open blockers on the card face, timeline and
analytics without shifting dates. Custom fields (text, number,
select, date) are board-scoped and integrated into the card dialog,
table, filters/search, templates and export/import.

## The demo sandbox

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/demo-sandbox-dark.svg">
  <img alt="Demo sandbox lifecycle: each entry clones the canonical Sprint 24 board into a private sandbox; content is free, identity is locked, signing out discards the sandbox, and an abandoned one expires after 2 hours idle or 8 hours at most." src="assets/demo-sandbox-light.svg">
</picture>

**Try the live demo** gives each device its own ephemeral sandbox: a
private clone of the canonical Sprint 24 board owned by a throwaway
demo user. Inside it, content is fully free — create, rename and
delete boards (including the Sprint clone itself), cards, comments,
checklists, columns, labels, automations and templates — and nothing
persists: signing out discards the sandbox whole, an abandoned one
expires after 2 hours without activity (8 hours at most), and the
next entry starts from the pristine
canonical board. Simultaneous demo sessions are isolated, realtime
included; two visitors no longer collaborate on one shared board, so
real collaboration takes a registered account and an invitation.
Identity stays locked: the API answers `403` for profile or password
changes, preferences, notification read state, API tokens, webhooks,
invitations, membership changes and ownership transfer, while the
settings UI renders read-only. Sandboxes hold at most 10 boards and
500 cards, and creation is rate-limited per IP. The canonical seed
belongs exclusively to the demo account, refreshes every six hours
while seed mode is on, and no other account receives it or can open
the canonical board. See [SECURITY.md](../SECURITY.md#security-model)
for the full model.

## Current scope

Workspaces/teams beyond per-board membership, OIDC/SSO and an
instance-admin console are conditional: they enter only with real
operator demand, because each adds identity, permission and support
surface. Deliberately not part of the product today: docs/wiki/chat,
CRM/OKR/portfolio, critical-path Gantt, configurable workflow
engines, integration marketplaces and outbound telemetry.
Email verification and password reset depend on operator SMTP;
there is no two-factor authentication. The limits that matter for
operators are listed in
[SECURITY.md](../SECURITY.md#known-limits).

## Ownership transfer

The owner can offer ownership to a current member. The offer expires
in seven days, can be cancelled by either side, and ownership only
changes when the recipient accepts; the previous owner becomes an
editor. Demo sessions can neither transfer nor receive ownership, so a
sandbox can never end up with two owners or a hijacked seed.
