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
assignee, priority and overdue filters. Labels are board-scoped and coloured;
cards carry priority, start date and due date, and columns can carry a
soft WIP limit that warns without blocking work. The interface is
available in English and Spanish, with a command palette (Ctrl/⌘ K),
an onboarding checklist and a personal My tasks view across boards.

## Views and global search

The same board snapshot and filters drive Board, Calendar
(month/week, drag a card to change its due date), Table (sortable,
with inline title/priority/due/custom-field editing), Timeline
(start/due bars, no critical path) and Swimlanes grouped by
assignee. Lightweight Analytics summarizes cards by column,
assignee, label and priority, plus overdue/blocked counts and recent
activity. Global search looks
across only the boards you belong to, using PostgreSQL trigram indexes
over card titles and descriptions, with cursor pagination.

## Export, import and links

A board exports as versioned `flowboard-board/v1` JSON (columns, WIP,
labels, custom fields and values, cards with priority/dates,
checklist groups, dependencies, comments, links, attachment metadata
(not file bytes) and automations) or as a cards CSV with custom-field
columns. Import validates size and counts,
runs transactionally through board creation, and also accepts a basic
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

Personal API tokens (read/write scopes, revocable, rate-limited,
shown once) authenticate the public `/api/v1` REST API; an OpenAPI
document lives at `/api/v1/openapi.json`. Board webhooks POST signed
(`x-flowboard-signature: sha256=…`) HTTPS payloads for activity
events, with private-address SSRF blocking, delivery pinned to the
validated DNS answer (no rebinding window), no redirect following,
timeouts and job-queue retries; `WEBHOOKS_ENABLED=false` disables them per instance.
Optional operator SMTP (`SMTP_URL`, `MAIL_FROM`, and `SMTP_CA_FILE`
for a relay chaining to a private CA) sends invitation
mail and a daily unread-notification digest through the job queue;
the demo never sends mail and the product works without email.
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

| Slot       | Options                                                                 |
| ---------- | ----------------------------------------------------------------------- |
| Trigger    | Checklist completed · Checklist reopened · Card enters a column         |
| Conditions | Card is in column X (optional) · Card has label Y (optional)            |
| Action     | Move to column Z (top/bottom) · Assign a person · Add a label · Archive |

Triggers are transitions, not states: _checklist completed_ fires
when the list crosses from incomplete to complete, _checklist
reopened_ on the way back, and _card enters a column_ when a card
arrives by drag, creation or another rule's move. Reordering inside a
column is not an entry, and restoring from the trash does not count
as entering. At most 25 rules per board; references to columns,
labels and people are validated against the board on create and edit.
Owners and editors manage rules; viewers can read them.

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
(`UPLOAD_DIR`, `/data/uploads` in Compose), served only to board
members with type/size/per-board quota limits; `ATTACHMENTS_ENABLED=false`
disables uploads and the demo never accepts files. Operators are
responsible for scanning/backing up uploaded content. Dependencies
mark a card as blocked by another card on the same board, reject
cycles, and surface open blockers on the card face, timeline and
analytics without shifting dates. Custom fields (text, number,
select, date) are board-scoped and integrated into the card dialog,
table, filters/search, templates and export/import. Flowboard is an
installable PWA; its service worker caches only the shell and never
API or authenticated data.

## Current scope

Workspaces/teams beyond per-board membership, OIDC/SSO and an
instance-admin console are conditional: they enter only with real
operator demand, because each adds identity, permission and support
surface. Deliberately not part of the product today: docs/wiki/chat,
CRM/OKR/portfolio, critical-path Gantt, configurable workflow
engines, integration marketplaces and outbound telemetry.

## Ownership transfer

The owner can offer ownership to a current member. The offer expires
in seven days, can be cancelled by either side, and ownership only
changes when the recipient accepts; the previous owner becomes an
editor. The demo account can neither transfer nor receive ownership,
so a public demo can never end up with two owners or a hijacked seed.
