# Phase 3c — Card checklists

One checklist per card: acceptance criteria as tickable steps, with
progress on the card face and live updates in every open dialog.
Multiple named lists and per-item assignees/due dates are deliberately
out of scope.

## Data model

Migration `0006_phase3_checklists.sql` (additive) adds
`checklist_items`: `id`, `card_id` (FK cascade — deleting the card
deletes its checklist), denormalised `board_id` (board-scoped
progress and permission checks never join through columns, same as
`card_comments`), `title` (1–200 chars, DB-checked), `done`,
`done_by` (FK `SET NULL`, so completion history survives account
deletion), `done_at`, fractional `order` (double precision, the
card/column pattern), `version` for optimistic concurrency, and
timestamps. Indexes cover `(card_id, order, id)` and `board_id`.
The same migration widens the activity enums with the `checklist`
entity and its five actions, so an item mutation and its activity
entry commit together from the first deploy.

## API

All under `/boards/:boardId/cards/:cardId/checklist`:

| Route                            | Action   | Notes                                    |
| -------------------------------- | -------- | ---------------------------------------- |
| `GET …/checklist`                | `read`   | Full list + progress                     |
| `POST …/checklist`               | `update` | Append; 201 with full list               |
| `PATCH …/checklist/:itemId`      | `update` | Toggle and/or rename; `version` required |
| `PATCH …/checklist/:itemId/move` | `update` | `version` + before/after neighbours      |
| `DELETE …/checklist/:itemId`     | `update` | Answers with the remaining list          |

- Writing needs the `update` action: viewers read the checklist and
  keep commenting (Phase 3b), but every item write is a 403.
- Toggle/rename/move carry the item `version`; a stale dialog gets a
  consistent `409 CONFLICT` instead of silently overwriting, exactly
  like cards. No-op updates publish and record nothing.
- Every mutation answers with the **full list plus progress**
  (`items`, `checklistDone`, `checklistTotal`, `item`, `seq`), so
  clients always hold exact versions and ordering after a rebalance.
- Limits are shared constants (`packages/shared`): titles ≤ 200
  chars and at most **50 items per card** — generous for acceptance
  criteria, small enough that the shared public demo account cannot
  flood a board. Overflow is a `400` with a plain-language message.
- Ordering reuses the fractional placement helper from cards/columns,
  including the exhausted-gap rebalance (siblings respaced to even
  1024 steps with bumped versions). Writes lock the card row first,
  serialising checklist mutations per card so progress is exact.

## Activity

Create, complete, reopen, rename and delete each record one
`checklist.*` entry in the same transaction as the mutation, with
card title, item title (and previous title on rename) and the
resulting `done/total` snapshot in metadata — rendered naturally,
e.g. “Sofia Patel completed checklist item ‘Closing the tab removes
the avatar’ on Build realtime presence avatars with heartbeat ·
2/3”. Card history includes checklist entries alongside comments.

**Reordering records no activity.** It is arrangement, not progress,
and a drag would spam the timeline; the sequenced event still
carries the new order to every client. This is the one deliberate
exception, covered by tests.

## Realtime and snapshot

Every checklist mutation publishes one sequenced
`checklist.updated` event (contract v2, additive) carrying the
card's full item list and progress, followed by its
`activity.created` event when one was recorded — the Phase 3a
paired-sequence pattern, so sequence gaps still resync from the
snapshot. Clients apply progress to the card face incrementally and
replace the open dialog's list when the event seq is newer than
anything already applied; a card inside its undo window is never
resurrected by a checklist event.

The board snapshot stays a single query: checklist progress comes
from one aggregated subquery (`count(*)` + `count(*) filter (where
done)`) joined once per card next to the comment-count subquery, so
label joins can never multiply either count. Card create/update/move
payloads carry the same `checklistDone`/`checklistTotal`, so a card
event never resets face progress.

## UI

- Dialog order is **Description → Checklist → Comments → Activity**:
  what the card is, what “done” means, the conversation, the history.
- Header shows `done/total`, percent, an eased progress bar and an
  “All done” badge with a small pop when the last item is ticked.
- Animated checkbox (tick scales in), soft strike-through that sweeps
  across the title, completer avatar, click-to-rename inline
  (Enter/blur saves once, Escape cancels), hover/focus delete.
- Adding is inline with **Enter chaining** — the composer keeps focus
  and POSTs serialise, so several items can be typed in one flow;
  optimistic rows settle into the server list without flicker.
- Reorder by grip drag (dnd-kit sortable) or keyboard: arrow keys on
  the focused grip move the item, Space picks it up for the full
  sortable keyboard flow. Viewers get no grip, composer or actions
  and disabled checkboxes.
- Empty state is a calm dashed panel; loading skeletons, inline
  errors with retry, and a 409 refreshes the list with an explanation
  instead of losing the edit silently. Mobile, dark mode, visible
  focus and `prefers-reduced-motion` are covered by the design tokens.
- Card face shows `ListChecks 3/5` (a check-circle when complete) in
  the meta row next to description/comments/due/avatar, plus a 3px
  progress bar under the row — only when the card has items.

## Demo seed

Six cards carry canonical acceptance checklists (19 items, stable
ids): the Backlog Redis spike and Ready saved-filters untouched
(0/3), In progress presence and activity API plus QA invitation
expiry partially done (2/3 each, matching their comment threads),
and the Done demo-dataset card fully ticked (4/4). Completed items
carry who/when, and four canonical `checklist.completed` activity
entries keep the panel story coherent. Refresh only ever updates
canonical rows on the demo board — visitor items, comments and
activity are preserved, a canonical item a visitor toggled, renamed
or deleted is restored, and no other board is touched. The item
version only bumps when canonical content actually changed, so a
routine reseed does not 409 an open dialog.

## Tests

- `tests/api/integration/checklists.integration.test.ts`: full CRUD
  with progress/doneBy/versions, viewer read+comment vs every write
  403, non-member 403, unknown card/item 404, malformed id 400,
  stale-version 409 on toggle/rename/move, silent no-op, fractional
  move + exhausted-gap rebalance with sibling version bumps,
  non-adjacent neighbours 400, snapshot progress exact next to
  labels and comments, activity actions/metadata/card history with
  no entry for moves, title bounds and the 50-item cap boundary,
  seed canonical progress/activity/visitor preservation/isolation.
- `tests/shared/unit/checklist.test.ts`: progress rounding/clamping,
  schema bounds and version requirements, viewer authorization,
  activity descriptions for every checklist verb.
- `tests/web/unit/realtime-events.test.ts`: checklist events update
  face progress only, undo-window non-resurrection, card events keep
  progress.
- `tests/web/e2e/board.spec.ts`: two contexts on the seeded presence
  card — face `2/3`, ticking the last item in one dialog completes
  the other dialog and face live, activity entry lands; then chained
  Enter adds on an empty-checklist card, grip keyboard reorder is
  seen in the second dialog, items are deleted and the seeded card
  is restored, leaving the demo pristine.
