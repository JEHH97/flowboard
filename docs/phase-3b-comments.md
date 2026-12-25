# Phase 3b: card comments with mentions

Every card now has a conversation. All board members — owner, editor
**and viewer** — can comment and mention teammates; card editing
itself stays editor/owner, exactly as before. Mentions are
highlighted in place; there are no notifications or emails, no
threads, no reactions and no attachments in this subphase.

## Permissions

A new `comment` board action (`packages/shared/src/domain/authorization.ts`)
is granted to all three roles and is deliberately separate from
`create`/`update`, so viewers join the conversation without gaining
card edits:

- Read comments: any member. Non-members get 403.
- Create: any member (the `comment` action).
- Edit: only the author — not even the board owner.
- Delete: the author, or the board owner moderating.
- Mentioning a non-member is rejected with 400.

## Storage

Migration `0005_phase3_comments.sql` (additive) adds:

- `card_comments`: `card_id` (cascade — deleting the card deletes its
  conversation), a denormalised `board_id` (cascade) so board-scoped
  counts and permission checks never join through columns,
  `author_id` (cascade), plain-text `body` (DB-checked 1–2000
  characters, non-blank), `created_at`, `updated_at`, `edited_at`.
  Indexes on `(card_id, created_at, id)` for the conversation,
  `(board_id)`, and `(author_id, created_at)` for the anti-spam
  window.
- `comment_mentions`: `(comment_id, user_id)` composite primary key,
  both sides cascade. Mentions are structured rows validated against
  board membership at write time; the `"@Display Name"` occurrence in
  the body is matched at render time.
- The activity enums widen to `comment.created` / `comment.updated` /
  `comment.deleted` with entity type `comment`.

## API

- `GET /boards/:boardId/cards/:cardId/comments` — chronological
  conversation with author names and structured mentions.
- `POST …/comments` — `{ body, mentionedUserIds? }`, 201 with the
  comment. Structured ids are validated against membership and
  unioned with unambiguous `@Display Name` occurrences in the body.
- `PATCH …/comments/:commentId` — author only; a no-op edit publishes
  and records nothing.
- `DELETE …/comments/:commentId` — author or owner; returns
  `{ id, cardId, commentCount }`.

Validation lives in `packages/shared` (Zod): body trimmed, 1–2000
characters, at most 20 mentions. Anti-spam for the public demo: at
most **20 new comments per author per rolling minute** (429
`RATE_LIMITED` beyond that; the shared demo account makes this a
demo-wide bound too), on top of the global IP rate limit.

## Activity and realtime

Comment create/edit/delete follow the Phase 3a pattern exactly: the
mutation and its activity entry commit in one transaction, reserving
two consecutive board sequences — the `comment.*` event at `N`, its
`activity.created` at `N + 1`. Activity metadata snapshots the card
title plus `cardId`/`commentId` (never the body), so the board panel
and the per-card history both show "commented on card …" and stay
readable after deletion.

The realtime contract stays v2, extended additively:
`comment.created` / `comment.updated` carry the full comment plus the
card's new `commentCount`; `comment.deleted` carries the ids plus the
count. Clients apply the count to the card face incrementally (a card
inside its undo window is never resurrected for a count), and an open
dialog merges live comment events over its fetched conversation,
deduplicated by id and guarded against stale edits/tombstones. The
board snapshot loads `commentCount` per card from one aggregated
subquery joined once per card, so the snapshot stays a single query
and label joins cannot multiply the count. Card payloads in
`card.created/updated/moved` events carry the count too.

## Rendering safety

Bodies are plain text — no markdown, no raw HTML. The shared
tokenizer (`packages/shared/src/domain/comments.ts`) splits a body
into text / mention / link segments that the web app renders as React
nodes: mentions only for structured member mentions actually present
in the text, links only for `http(s)://` URLs (sentence punctuation
trimmed, `javascript:` and friends stay inert), line breaks
preserved.

## UI

The card dialog is split into **Description**, **Comments** and
**Activity** sections (`card-dialog-sections.tsx`,
`card-comments.tsx`). Comments show stable-colour avatars, relative
time (absolute on hover), an "edited" mark, highlighted mentions and
safe links, with loading skeletons, a cared-for empty state and error
retry. The composer has the current user's avatar, `@` autocomplete
over board members (accent-insensitive, arrows + Enter/Tab to pick,
Escape to dismiss, `aria-activedescendant` listbox wiring), a
character counter near the limit and Ctrl+Enter to post. Edit is
inline; delete asks inline before removing. Viewers see read-only
card fields but a live composer. The card face gains a comment
icon + count aligned with the description/due-date/assignee
indicators. Phase 1 tokens throughout: dark mode, visible focus and
`prefers-reduced-motion` included; the dialog is full-width-safe on
mobile.

## Demo seed

The sprint board ships a canonical conversation: 16 comments across
8 cards with structured mentions, one edited comment and the viewer
(Noah) taking part, under stable ids with relative timestamps that
refresh on every seed run. Matching `comment.created` activity
entries keep the panel story coherent. Refresh only ever updates
canonical rows on the demo board — visitor comments and activity are
preserved, and no other board is touched.

## Tests

- `tests/api/integration/comments.integration.test.ts`: every role
  comments (viewer included, card edit still 403), non-member 403s,
  invalid mention / empty / overlong 400s, author-only edit (owner
  included in the denial), author-or-owner delete, no-op edit records
  nothing, snapshot count exact with labels attached, comment
  activity in board + card history with paired sequences, per-author
  rate limit, seed canonical/mentions/activity/visitor
  preservation/isolation.
- `tests/shared/unit/comments.test.ts`: safe rendering (raw HTML and
  dangerous schemes stay text, http(s) linkify with punctuation
  trimming, structured-mention boundaries, longest-name wins),
  mention resolution, autocomplete query/filter, schema bounds.
  Authorization and activity-description units cover the new action
  and verbs; `tests/web/unit/realtime-events.test.ts` covers
  comment-event counts and undo-window non-resurrection.
- `tests/web/e2e/board.spec.ts`: two contexts on one seeded card —
  seeded conversation and face count, `@` autocomplete by keyboard,
  Ctrl+Enter post seen live in the other dialog with the mention
  highlighted, activity entry, face count up, edit reflected with its
  mark, confirmed delete reflected, demo left pristine.
