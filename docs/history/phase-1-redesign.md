# Phase 1: graphic redesign and UX

A clean, elegant refactor of the board experience on top of the Phase 0
backend contract (server-side ordering with `version`, 409 on conflict,
label foreign keys). No realtime or product-feature changes: those are
Phases 2 and 3.

## Design system

- Semantic tokens in `apps/web/src/app/styles.css` (surface, ink, accent,
  states, shadows) mapped into Tailwind 4 with `@theme inline`. The calm
  green identity stays; dark mode is a token swap under `.dark`, not
  per-selector overrides. The hand-written stylesheet went from 864 to
  about 365 lines, mostly tokens and shared primitives (buttons, inputs,
  dialogs, chips, skeletons).
- Components split by responsibility under
  `apps/web/src/components/board/`: `chrome` (sidebar, top bar, heading,
  filters), `column`, `ghost-column`, `card-item`, `dialogs`,
  `auth-screen`, `toasts`, `avatar`, plus typed `api`/`types`.
  `board-app.tsx` only orchestrates state, realtime and drag & drop.
- No animation library was added. Motion is CSS keyframes plus dnd-kit
  layout transitions, which keeps the bundle unchanged and respects
  `prefers-reduced-motion` globally.

## Columns, the framed way

- A dashed **ghost column** with the exact width of a real column sits at
  the end of the board. Clicking it turns it into an inline composer
  (Enter confirms, Esc cancels); the new column animates in and the ghost
  frame slides right.
- Every column has its own header: accent dot, inline rename
  (double-click or menu), card counter and a `...` menu.
- Deleting a column asks in a proper dialog that states how many cards go
  with it, collapses with animation, and offers **Undo** in a toast. The
  server delete is delayed until the undo window closes, so undo is a
  perfect restore without new backend endpoints.
- Columns reorder by dragging their grip handle, using the Phase 0 move
  endpoint (`version` + before/after).

## Cards and drag & drop

- Full drag & drop: drop on empty columns, insert between cards with a
  live gap, `DragOverlay`, keyboard sensor, optimistic updates and a
  friendly refresh on `409` conflicts. Dragging pauses while filters are
  active so positions always match what you see.
- Inline card composer per column; richer cards (labels, description
  indicator, stable-color assignee avatar, due states: overdue / today /
  tomorrow), edit affordance on hover/focus, delete with undo.
- No `window.prompt` anywhere: board create/rename/delete and invites
  (with role selector) are proper dialogs.

## Session and board chrome

- Real session flow: `GET /auth/me` (new, tested) with one transparent
  refresh retry, login/register tabs, explicit **Try the live demo**
  button (no prefilled credentials), sign-out, skeletons while loading.
- Search and real filters (text, label, assignee, overdue), board stats
  in the heading, presence avatars with stable colors, real current
  date, empty states with actions, toasts for feedback.
- Mobile: board chips in the top bar, horizontal column snap, filters
  wrap; nothing essential hides behind the sidebar.

## Verification

- `npm run check` green with Postgres: 30/30 tests, including the
  `/auth/me` and demo sprint seed integration tests.
- Playwright e2e covers demo entry into the seeded sprint, label/assignee/
  overdue/search filters, ghost-column creation, inline card composer,
  second-client sync, card editing, column delete + undo, light/dark/mobile
  screenshots (`docs/assets/board-*.png`) and sign-out/re-entry.
- Docker images for api and web build; the compose stack runs healthy.

## Notes and limits

- The move contract is unchanged from Phase 0; api and web still deploy
  together as GHCR images.
- Column/card undo relies on delaying the server delete for a few
  seconds. Closing the tab inside that window simply keeps the item,
  which is the safe failure mode.
- Realtime still reloads the board on remote events; incremental events
  and optional Redis are Phase 2.

## Premium polish (logo, typography, controls)

- **Logo:** a dedicated mark (`components/board/logo.tsx`, reused as the
  Next app icon in `app/icon.svg`): three kanban lanes at different
  heights on a deep-green squircle, with a mint card dot in transit
  above the last lane. The wordmark is Sora bold, tightly tracked, with
  "board" in the accent green. Same geometry in sidebar, auth, invite
  and favicon, legible at 16px and identical in light/dark.
- **Typography:** Inter Variable for UI and Sora Variable for display
  (logo, headings, column titles, stats), self-hosted through
  Fontsource packages so builds and runtime need no network. Real
  weight contrast, tightened heading tracking, tracked eyebrows,
  tabular numerals for counters/stats, and a 15px base size with
  tuned line-height and letter-spacing across auth, chrome, columns,
  cards, dialogs and toasts.
- **Selects:** one reusable `Select` component for filters (All
  labels / Everyone), invite role and card assignee: native semantics,
  custom chrome, chevron optically centred on the shared 42px control
  height, symmetric padding, ellipsis instead of text running under
  the arrow, and hover/focus/disabled states in both themes.
- **Detail pass:** filter controls share one height and rhythm, the
  theme toggle moved to the top bar so the sidebar user block no
  longer truncates the name, and icon/baseline alignment was checked
  against enlarged light/dark captures.

## Demo sprint dataset

- The showcase seed (`apps/api/src/demo-seed.ts`) now builds **Sprint 24 ·
  Plataforma**: Backlog, Ready, In progress, In review, QA and Done, with 22
  engineering cards (features, bugs, design, backend, frontend, DevOps,
  security, docs), descriptions with acceptance criteria, nine colour labels
  (several cards carry two), and a seven-person team — the public demo owner
  plus six teammates (editors and one viewer stakeholder) so avatars, the
  Everyone filter and assignee pickers show real data. Teammates get random
  unknown passwords on every run; no new public credential exists.
- Due dates are relative to each seed run (3 overdue, 3 due today, 4 due
  tomorrow, the rest spread over the sprint; Done cards are dateless so they
  never count as overdue), which keeps stats, date chips and the overdue
  filter alive whenever the demo restarts.
- Sync is idempotent and scoped to the demo account's workspace. Canonical
  rows carry stable ids: the first run creates the board or adopts the legacy
  "Product Launch" demo board in place (no volume reset, no duplicate), later
  runs only refresh canonical due dates and restore deleted canonical
  columns/cards/labels/members. Visitor edits, extra cards/columns and other
  boards are preserved; real users' data is never touched. Deleting every
  seeded column is the deliberate reset switch.
- The dataset belongs **only to the demo account** (`demo@flowboard.dev`):
  registering a new account creates its own starter board with no sprint
  data, other users cannot list or open the demo board, and seeded teammates
  cannot be signed into. Seed integration tests cover legacy adoption,
  counts, label/assignee/date spread, idempotence, date refresh,
  visitor-work preservation and this account isolation explicitly. The Playwright flow asserts the six columns, live
  date states and label/assignee/overdue/search filters against the dataset,
  and the docs screenshots show the populated sprint.

## QA bug-hunt pass

An exploratory pass over the redesign (two realtime clients, viewer role,
mobile, long texts, console/network) found and fixed, with regression
coverage where viable:

- Deferred card/column deletions no longer resurrect when a realtime reload
  lands inside the undo window, Undo cannot outlive the delete, dismissing
  the toast or signing out flushes the deletion, and closing the tab flushes
  it with a keepalive request.
- Concurrent 401s share one refresh-token rotation; board loads are
  sequenced so out-of-order responses cannot swap the visible board;
  realtime reconnects with backoff and clears stale presence.
- Keyboard card dragging works again (Space pick up/drop, Enter opens);
  filters reset when switching boards; search folds accents and matches
  assignees/labels; due dates use the viewer's local calendar day end to end.
- Errors from composers and dialogs are surfaced instead of unhandled
  rejections, double submits are guarded, viewers no longer see board
  rename, accepting an invite never downgrades an existing membership, and
  invitees without an account can register from the invite link.
- Malformed ids in API paths answer 400 instead of 500, card updates accept
  an optimistic-concurrency version (409 on stale dialogs), labels can be
  deleted, and the global rate limit matches realtime traffic (credential
  endpoints keep their strict limit).
