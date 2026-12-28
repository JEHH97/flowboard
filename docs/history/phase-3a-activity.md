# Phase 3a: board activity log

Every board mutation now leaves a readable trace: who did what, to
which card/column/label, and when. The log is visible to every board
member (owner, editor and viewer), updates live while the panel is
open, and is also filtered per card inside the card dialog.

## What is recorded

Exactly one entry per mutation, written in the same database
transaction as the mutation itself (`recordActivity` in
`apps/api/src/services/activity.ts`), so a rollback never leaves a
phantom entry and a committed mutation never lacks its entry:

- Cards: created, edited (with the changed fields and the new
  assignee when it changed), moved (source and destination column
  names), deleted.
- Columns: created, renamed (previous name kept), moved, deleted.
- Board renamed (previous name kept).
- Labels created and deleted. Recolouring an existing label through
  the create endpoint is not a creation and records nothing.
- A member joining through an invite. Re-accepting an invite as an
  existing member is not a new join and records nothing.

Out of scope for 3a: account/workspace activity, export, and automatic
retention. Entries are kept indefinitely and die only with their
board (`ON DELETE CASCADE`).

## Storage

Migration `0004_phase3_activity.sql` adds `board_activity`:

- `board_id` (cascade), `actor_id` (nullable, `SET NULL` on account
  deletion) plus an `actor_name` snapshot.
- `entity_type` / `entity_id` with **no foreign key on the entity**:
  history must survive the card, column or label it describes being
  deleted.
- `action` (checked enum) and `metadata` JSONB: a flat render snapshot
  taken at mutation time (card title, column names as they were then,
  previous names, changed fields). Entries render without joins and
  stay truthful after later renames.
- `seq`: the realtime sequence of the `activity.created` event (see
  below); `NULL` for seeded demo history, which has no event.
- Indexes on `(board_id, created_at DESC, id DESC)` for the board feed
  and `(entity_id, created_at DESC, id DESC)` for the per-card filter.

## API

`GET /boards/:boardId/activity?limit&cursor&cardId=`

- Requires the `read` action, so owner/editor/viewer can read and
  non-members get 403.
- Newest first, cursor-paginated on `(created_at, id)` so entries
  created in the same instant never duplicate or skip. `limit`
  defaults to 30 and is capped at 100 (Zod, in `packages/shared`).
- `cardId` filters to one card's history, including after the card is
  deleted.
- Response: `{ items, nextCursor }`.

## Realtime

Additive extension of the Phase 2 contract (still v2, no v3): each
recorded mutation reserves **two consecutive sequences inside the
transaction** — the mutation event at `N`, its `activity.created`
event (carrying the full entry) at `N + 1`. Clients therefore see a
gap-free stream exactly as before; missing either event triggers the
same snapshot resync, and the undo window still hides locally deleted
items because `activity.created` never touches board state. The open
panel and card dialog merge live entries over their fetched page,
deduplicated by id.

Mutations that record nothing (label recolour, invite re-accept, board
deletion) keep the single-sequence behaviour.

## UI

- **Activity** button in the top bar opens a right-hand drawer
  (full-screen sheet on mobile) with a timeline: stable-colour avatar,
  actor, natural-language action with the subject quoted, relative
  time (absolute time on hover), loading skeletons, a cared-for empty
  state, error retry and "load earlier" pagination. Escape and the
  backdrop close it; animation uses the Phase 1 tokens and respects
  `prefers-reduced-motion`.
- The card dialog gains an **Activity** section filtered to that card.
- Rendering (`describeActivity`, `formatRelativeTime`) lives in
  `packages/shared/src/domain/activity.ts` and is unit-tested there.

## Demo seed

The sprint board ships with a canonical activity story (joins, column
creation, card creations/moves/edits/assignments) under stable ids
with relative timestamps that refresh on every seed run, like the due
dates. Refresh only ever updates canonical rows on the demo board:
visitor entries are preserved, and no other board is touched.

## Tests

- `tests/api/integration/activity.integration.test.ts`: one entry per
  mutation across all twelve actions, snapshot survival after
  deletion, cursor pagination without duplicates, limit/cursor
  validation, viewer reads / non-member 403, join recorded once,
  rollback leaves no entry, seed canonical/visitor/isolation.
- `tests/shared/unit/activity.test.ts`: natural-language rendering,
  relative time, query bounds.
- `tests/web/e2e/board.spec.ts`: panel updates live across two
  contexts; card dialog shows only that card's history.
