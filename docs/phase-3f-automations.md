# Phase 3f — Board automations

Boards can carry user-defined **"when X, do Y"** rules. A rule is
deliberately small in v1 — **one trigger, optional conditions, one
action** — so it reads as one sentence and behaves predictably:

> When a checklist is completed and it is in In progress, move it to
> the bottom of In review.

Card dependencies ("blocked by") are **out of scope for v1** and
documented as a v2 candidate below.

## Rule anatomy

| Slot       | v1 options                                                              |
| ---------- | ----------------------------------------------------------------------- |
| Trigger    | Checklist completed · Checklist reopened · Card enters a column         |
| Conditions | Card is in column X (optional) · Card has label Y (optional)            |
| Action     | Move to column Z (top/bottom) · Assign a person · Add a label · Archive |

Triggers are **transitions, not states**:

- _Checklist completed_ fires when a card's checklist crosses from
  incomplete to complete — the last open item ticked, or the last
  open item removed. Editing an already-complete list never fires.
- _Checklist reopened_ fires on complete → incomplete (unticking an
  item, adding an item to a complete list, or emptying it).
- _Card enters a column_ fires when a card arrives by drag, by
  creation, or by another automation's move. Reordering inside a
  column is not an entry.

At most **25 rules per board** (anti-abuse ceiling). References to
columns, labels and people are validated against the board when a
rule is created or edited; a rule pointing elsewhere is a `400`.

## Execution: same transaction, never silent

Rules run **on the server inside the same database transaction** as
the mutation that triggered them (checklist toggle, card move, card
creation). Trigger and effects commit or roll back together — there
is no queue, no delay and no half-applied cascade.

Every effect is explained three ways:

1. The person who triggered it gets the effects in the mutation
   response and sees one **toast per effect** ("Automation moved
   “Presence” to In review.").
2. The **activity log** records `automation.moved` / `.assigned` /
   `.labeled` / `.archived` with the rule sentence snapshotted and
   who triggered it. Rule create/edit/delete/disable are logged too.
3. **Realtime**: effects reuse the ordinary sequenced events
   (`card.moved`, `card.updated`, `card.archived`), each followed by
   its `activity.created`, all in one consecutive, gapless sequence
   block after the originating event. Other clients apply them
   incrementally; a gap resyncs from the snapshot as in Phase 2.
   Rule CRUD publishes `automation.created/updated/deleted` so open
   panels and column indicators stay live.

## Anti-loop contract

- Rules evaluate in **deterministic order**: position (creation
  order in v1), then `created_at`, then id. Conditions and no-op
  checks always see the card's freshest state, including earlier
  actions in the same cascade.
- **Each rule fires at most once per originating mutation.** A rule
  cannot trigger itself, and two rules moving a card back and forth
  stop after the second move instead of ping-ponging.
- **At most 5 automation actions** run per mutation
  (`AUTOMATION_MAX_CHAIN`); further matches are dropped, not queued.
- **No-op actions do not fire**: already in the destination column,
  already assigned to that person, label already present. Overlapping
  rules and replays are therefore idempotent.
- If a referenced column is archived or deleted, a label deleted, or
  the assignee leaves the board, the rule **switches itself off**
  with a human-readable `disabled_reason` shown in the panel, an
  `automation.disabled` activity entry, and an
  `automation.updated` event. The original mutation still succeeds.
  The check runs at every evaluation and when the panel lists rules.
  Switching a broken rule back on is refused (`400`) until its
  references resolve again (restore the column, or edit the rule).

## Permissions and API

Rules are board configuration: **owner/editor** create, edit, toggle
and delete; **viewer** reads them (exactly what will happen to cards
is never a secret); outsiders get `403`, like every board route.

| Route                                               | Who          |
| --------------------------------------------------- | ------------ |
| `GET /boards/:boardId/automations`                  | member       |
| `POST /boards/:boardId/automations`                 | owner/editor |
| `PATCH /boards/:boardId/automations/:automationId`  | owner/editor |
| `DELETE /boards/:boardId/automations/:automationId` | owner/editor |

Payloads are the shared Zod schemas (`automationInputSchema`,
`automationPatchSchema` in `packages/shared/src/domain/automations.ts`).
Checklist, card-create and card-move responses gain an
`automations: AutomationEffect[]` field listing what fired.

Schema: migration `0009_phase3_automations.sql` adds
`board_automations` (`board_id` FK cascade, `trigger`/`conditions`/
`action` JSONB validated by the shared schemas on every write,
`enabled`, `disabled_reason`, `position`, `created_by` SET NULL,
timestamps, board+position index) and widens the activity
entity/action enums. JSONB plus discriminated unions means v2
triggers/actions extend the unions instead of reshaping stored rows.

## UI

The **Automations** panel (top bar) lists rules as sentences with an
on/off switch, edit and delete (with confirmation), and the
auto-disable reason when present. The builder is guided in three
steps — **When… / If… (optional) / Then…** — using the app's one
aligned Select, with a live sentence preview and a warning when a
move rule could never change anything. An empty board offers
one-click examples derived from its own columns/labels. Viewers see
the rules read-only. Columns referenced by enabled rules carry a
subtle ⚡ count badge in their header. Mobile drawer, dark mode,
focus rings and reduced-motion follow the existing panel patterns.

## Templates and the demo

The Phase 3e `automations: []` seam is filled (template definitions
reference columns/labels by name; seeding resolves ids and creates
ordinary editable rules in the board-creation transaction):

- **Software sprint** (v3): checklist completed in In progress →
  In review and in QA → Done, plus the explicit way back —
  checklist reopened in In review → In progress and in Done → QA.
- **Simple Kanban** (v3): checklist completed in Doing → Done,
  reopened in Done → Doing. New accounts still start on Simple
  Kanban, so the pair is there from the first board.
- **Bug triage** (v3): checklist completed in Fixing → Verifying,
  reopened in Verifying → Fixing.
- Product launch and Personal carry no rules yet.

The demo board **Sprint 24 · Plataforma** seeds the four Software
sprint rules as canonical rows with stable ids, only on the demo
account's board. Completing the presence checklist in In progress
(2/3 → **All done**) really moves the card to In review, with a
toast; unticking an item there reopens the checklist and the
inverse rule moves it back to In progress, toast included. Refresh criterion: on every seed run the canonical rules are
restored to their definition and switched back on, and canonical
active cards return to their canonical column/order and leave the
trash — so the demo restarts pristine even after an automation
moved a card. Visitor-created rules, cards and comments are never
touched, and visitor edits to canonical titles are preserved.

## Going back is its own rule

A rule is **not** a state the board maintains: "when the checklist
is completed in In progress, move to In review" fires on the
transition and then is done. Unticking an item afterwards does not
undo it by itself — the card no longer satisfies the original
condition, but nothing re-evaluates old rules against new state.

The return trip is simply another rule with the opposite trigger:

> When a checklist is reopened and it is in In review, move it to
> the bottom of In progress.

Templates and the demo seed ship both directions as a pair (above),
and the panel's one-click examples create the pair together. A
single rule you create yourself does **not** reverse on its own;
create its inverse if you want the round trip. The pair cannot
ping-pong: the forward rule only matches in the origin column, the
inverse only in the destination, and each rule fires at most once
per mutation anyway.

## Examples

- _When a checklist is completed and it is in QA, move it to the
  bottom of Done._ — the QA gate clears itself.
- _When a card enters In review and it has the Urgent label, assign
  it to Maya Chen._ — urgent reviews get an owner on arrival.
- _When a card enters Done, archive it._ — finished work files
  itself into Archived items (restorable, never deleted).
- _When a checklist is reopened and it is in In review, move it to
  the top of In progress._ — bounced work returns to the top.

## Future (v2 candidates, not in 3f)

- Card dependencies ("blocked by / blocking") with unblock triggers.
- More triggers (due date approaching, label added, assignee
  changed) and multi-action rules, extending the same unions.
- Rule reordering in the panel (evaluation order is already stored).
- Restoring a card counting as entering its column.

## Tests

- `tests/shared/unit/automations.test.ts`: schemas, caps, pure
  evaluator, sentence rendering, activity descriptions.
- `tests/api/integration/automations.integration.test.ts`: CRUD and
  permissions, reference validation, checklist/entered/reopened
  execution with conditions, assign/label/archive actions, toast
  effects, activity + gapless seq, ping-pong and chain cap, broken
  destination auto-disable, transactional rollback, per-board cap,
  template seeding with round-trip pairs (forward once, back
  once, repeated, no ping-pong), demo seed canonical (4 rules)/
  visitor/isolation/pristine.
- `tests/web/e2e/board.spec.ts`: two contexts — completing a
  checklist moves the card live in the other window with a toast for
  the triggerer, unticking moves it back via the inverse rule, and
  creating a rule from the panel UI.
