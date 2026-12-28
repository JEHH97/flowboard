# Phase 3d — Archive with trash

Archiving replaces deleting as the primary removal action. Archived
cards and columns leave the board but keep everything — fractional
order, labels, comments, checklist — and wait in the board's
**Archived items** drawer, restorable exactly as they left.
Permanent deletion exists only from that drawer. Archiving whole
boards, auto-archiving by age and a cross-board trash are out of
scope.

## Data model

Migration `0007_phase3_archive.sql` (additive) adds `archived_at`
(timestamptz) and `archived_by` (FK `SET NULL`, so the record
survives account deletion) to `cards` and `columns`, indexes for
active-board filtering and the trash list, and widens the activity
action enum with `card.archived`, `card.restored`,
`column.archived` and `column.restored`.

An archived column takes its cards with it **untouched**: their own
`archived_at` is not rewritten. A card archived individually before
its column therefore stays archived when the column is restored —
the column comes back exactly as it left. In the trash list such a
card appears nested under its column (badged "Archived"), never as
a standalone entry.

## API

| Route                                             | Action   | Notes                              |
| ------------------------------------------------- | -------- | ---------------------------------- |
| `GET /boards/:boardId/archived`                   | `read`   | Trash: standalone cards + columns  |
| `POST /boards/:boardId/cards/:cardId/archive`     | `update` | 409 if already archived            |
| `POST /boards/:boardId/cards/:cardId/restore`     | `update` | Full card back, original slot      |
| `POST /boards/:boardId/columns/:columnId/archive` | `update` | Cards go with it, untouched        |
| `POST /boards/:boardId/columns/:columnId/restore` | `update` | Column + its active cards          |
| `DELETE /boards/:boardId/cards/:cardId`           | `delete` | Permanent, archived only           |
| `DELETE /boards/:boardId/columns/:columnId`       | `delete` | Permanent, archived only, cascades |

- Editors and owners archive/restore/delete permanently; **every
  role lists the trash** (`read`), viewers included.
- Deleting an active card/column is a consistent
  `409 CONFLICT` — "Archive the card before deleting it
  permanently…" — never a silent success. Archiving twice or
  restoring something active is likewise a 409, so no duplicate
  activity or events are ever recorded.
- Payloads are shared Zod schemas (`archivedBoardSchema` and
  friends): standalone cards carry their column name, who archived
  them and when, plus comment/checklist counts; columns carry their
  cards with the same counts, so the permanent-delete confirmation
  can say exactly what would be lost.

## Exclusion and read-only rule

Archived items are excluded from the board snapshot — and therefore
from stats, search and filters, which are all snapshot-derived.
Ordering queries (append, move destination, rebalance, move
ordering payloads) consider active siblings only.

Archived content is **read-only until restored**, one consistent
rule everywhere: editing or moving an archived card, creating a
card in an archived column, renaming/moving an archived column,
and every comment or checklist write on an archived card answer
`409 CONFLICT`. Reads keep working: comments, checklist, card
activity and the trash list itself. Restoring a card whose column
is archived is a 409 asking to restore the column first.

## Restore position

The fractional order is preserved while archived, so restoring
normally returns the item to its exact original slot. If a newer
sibling landed on the very same order value meanwhile (appending
reuses the vacated tail), the restored item slips in right after
the colliding sibling at the fractional midpoint; if that gap is
exhausted, the active list is rebalanced to even 1024 steps with
the restored item inserted at its position and sibling versions
bumped. Restore events carry the full ordering, like moves, so
clients apply a rebalance exactly.

## Activity and realtime

Archive, restore and permanent deletion each record one activity
entry in the same transaction as the mutation, rendered naturally
("Maya Chen archived card “…” from Done", "archived column
“Sprint 23” with 2 cards", "permanently deleted card …"). The
`card.deleted` / `column.deleted` actions and events now mean
permanent deletion only, with comment/checklist counts in the
metadata snapshot; the history itself survives, as before.

Sequenced events (contract v2, additive): `card.archived`,
`card.restored` (full card + ordering), `column.archived` (with the
card ids it took), `column.restored` (column + its active cards +
ordering), each followed by its `activity.created` partner — no
sequence gaps, other clients see it live, and an open trash drawer
refreshes itself. If someone else archives the card whose dialog
you have open, the dialog closes with a toast saying where it went.

## Undo, without the fragile window

The old deferred-delete mechanism (hide locally, DELETE after 6s,
flush on pagehide/dismiss/logout) is gone. Archiving hits the
server immediately; the toast's **Undo** simply calls restore.
Dismissing or expiring the toast changes nothing, closing the tab
leaves no half-deleted state, and anything archived can always be
restored later from Archived items.

## UI

- **Archive** in the card menu (hover/focus `…` on the card face),
  the column menu, and the card dialog footer — replacing Delete
  everywhere it was the primary action. Column archiving confirms
  first, naming how many cards go with it; card archiving is
  instant with the Undo toast.
- **Archived items** drawer from the top bar (all roles): search
  across titles, columns and labels; columns and cards sections;
  archived-by/when, label chips, comment/checklist counts; Restore
  and Delete permanently for editors/owners, read-only browsing
  for viewers. Permanent deletion confirms with exactly what is
  lost (cards, comments, checklist items) and notes that activity
  history stays.
- Calm empty states for an empty trash and for a search with no
  matches, loading skeletons, inline errors with retry, exit/entry
  animations consistent with Phase 1, and mobile / dark / visible
  focus / `prefers-reduced-motion` covered by the design tokens.

## Demo seed

The visible sprint stays at **22 active cards**. The trash holds
two individually archived cards — "Retire the legacy board export
endpoint" (Done, with a canonical comment and a completed
checklist) and "Spike: board templates for onboarding" (Backlog,
descoped) — plus the archived **Sprint 23** column with its two
cards, all with stable ids and matching `card.archived` /
`column.archived` activity.

Refresh criterion: canonical archived rows are restored to their
archived state on every seed run (a visitor restoring one finds it
back in the trash after a restart, like canonical checklist
items), visitor-archived rows are never touched, visitor title
edits are preserved, and a canonical archived row a visitor
**deleted permanently is not resurrected** — permanent deletion
from the trash is final, detected via its deletion activity entry.
Only the demo account's board is ever seeded.

## Tests

- `tests/api/integration/archive.integration.test.ts`: snapshot
  exclusion, exact-slot restore, order-collision midpoint and
  exhausted-gap rebalance, viewer list-vs-act permissions, outsider
  403, direct-delete/already-archived/restore-active 409s,
  read-only archived cards (edit/move/comment/checklist 409, reads
  200), column archive/restore exactly-as-it-left (individually
  archived card stays), archived-column guards, column restore
  collision, permanent deletion only from the trash with
  comment/checklist cascade and surviving activity.
- `tests/api/integration/demo-seed.integration.test.ts`: canonical
  trash contents, visitor archive preserved, restored canonical
  re-archived, permanently deleted canonical not resurrected,
  active sprint intact.
- `tests/shared/unit/archive.test.ts`: restore placement
  (free/collision/tail/exhausted), activity rendering, permission
  mapping, payload/event schemas.
- `tests/web/unit/realtime-events.test.ts`: archived/restored card
  and column events applied incrementally.
- `tests/web/e2e/board.spec.ts`: two contexts — archive card live
  with Undo, archive from the card menu and restore from the trash
  drawer in the other context, archive/restore a whole column,
  canonical Sprint 23 in the demo trash, demo left pristine.
