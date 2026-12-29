# Changelog

All notable changes to Flowboard are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions
follow [Semantic Versioning](https://semver.org/). The release
procedure lives in [docs/RELEASE.md](docs/RELEASE.md).

## [3.0.0] - 2026-12-29

### Added

- **Email verification and password reset:** with operator SMTP,
  pending account activation from an emailed link, verified-email
  gates for invitations and persistent access, generic
  registration/forgot responses, single-use hashed tokens, reset
  with full session/API-token revocation, and honest unavailable
  states on instances without email.
- **Collaboration loop:** grouped in-app notifications for mentions,
  assignments, participating-card comments and due dates; My tasks
  across boards; safe Markdown in descriptions and comments; soft
  column WIP limits; card priority and start date; ownership transfer
  with acceptance and a demo guard; onboarding checklist; command
  palette (Ctrl/⌘ K or the Board menu); English/Spanish interface.
- **Views and search:** calendar month/week with drag-to-reschedule,
  sortable table with inline editing, lightweight Timeline and
  assignee Swimlanes, Activity/snapshot analytics, and
  membership-scoped global search backed by PostgreSQL trigram
  indexes with cursor pagination. Search opens with suggestions —
  assigned to me, overdue, recent cards and labels in use.
- **Templates:** thirteen predefined templates, save-board-as-template
  with preview choices and no people/comments, card and checklist
  templates, versioned template JSON export/import, and multiline
  checklist paste.
- **Rich cards:** file attachments on a local volume (allowlisted,
  type-verified, size/quota limits, disableable, off while the demo
  seed mode is on), card dependencies with cycle detection and
  blocker badges, simple custom fields integrated into
  table/filters/templates/export, and multiple named checklists per
  card.
- **Portability:** versioned board JSON, ZIP (with attachment files)
  and CSV export for editors and owners, validated Flowboard and
  Trello JSON import with quotas, and safe http(s) link attachments
  on cards.
- **API and integrations:** public `/api/v1` with personal revocable
  scoped tokens (capped, rate-limited, optional expiry up to 365
  days) and OpenAPI; owner-managed signed HMAC webhooks with SSRF
  protection and job retries; optional operator SMTP for invitation,
  verification, reset and notification-digest mail (the demo never
  sends mail);
  due-soon/overdue automation triggers; card action buttons.
- **Platform:** paginated board snapshot with board-scoped counts,
  short event replay log, per-board Redis channels, PostgreSQL job
  queue with outbox enqueue and retries, configurable Activity/event
  retention, optional Prometheus `/metrics`, backup/restore scripts
  and a load-test script with honest target reporting.

### Changed

- **Navigation:** a minimal topbar and one Board menu grouped by
  intent (View, Collaborate, Automate, Data). Language lives in the
  user menu. On desktop the wheel scrolls the column under the
  cursor, Shift+wheel moves the board sideways, and dragging the
  board background pans it.
- **Mobile and PWA:** feature parity on the phone — horizontal and
  vertical swipe, bottom-sheet menus, a calendar agenda below
  640 px, a sticky first table column, 40–44 px touch targets and
  safe-area padding. Flowboard installs as a PWA whose service
  worker caches only the shell, never `/api/` data.
- **Demo sandboxes:** each demo session is an ephemeral private
  clone of the canonical Sprint board on the device that asked for
  it. Content is fully editable and deletable inside the sandbox
  (boards included); signing out discards it, abandoned sandboxes
  expire after 2 hours without activity (8 hours at most), and
  identity/settings/tokens/webhooks/
  invitations stay read-only with `403` in the API.
- **GHCR `latest` tracks the newest stable release.** Only a stable
  `vX.Y.Z` tag moves `latest` (pre-releases and manual branch runs
  never do), and a manual `retag_latest_from` dispatch can point
  `latest` at an already-published release without rebuilding it.
  Deployments still pin the exact release tag; `latest` is a
  convenience pointer, not a deployment target.

### Security

- Web security headers (CSP, `nosniff`, frame denial, restrictive
  referrer and permissions policies) with HSTS opt-in via
  `FLOWBOARD_ENABLE_HSTS` for HTTPS deployments; exact-origin
  CSRF/CORS checks, with LAN/Tailscale origins only in development
  or behind `ALLOW_LOCAL_ORIGINS`.
- Attachment type allowlist with magic-byte verification and
  attachment downloads; CSV formula-injection guard; webhook SSRF
  defence pinned to the validated DNS answer; API-token caps and
  bounded expiry. The model and its limits are documented in
  [SECURITY.md](SECURITY.md).
- Hardening pass after a fresh audit: rate limits key on the real
  client behind the web tier (client-supplied forwarding headers
  are overwritten, direct spoofing is ignored); live sockets are
  revalidated on heartbeat and capped per user/board, so revoked
  sessions and removed members stop receiving events; webhooks,
  automations and card buttons stop when their creator leaves,
  is removed, is demoted or hands ownership over; permanent
  card/column deletion removes attachment files and an orphan
  sweep runs in retention; imports validate automations with the
  real schema (unknown actions are dropped, `enabled` is
  respected) and restore comments/links by created id; the demo
  gate is real (`DEMO_MODE=false` refuses demo entry), demo
  accounts stay capped even with the flag off, and the
  `flowboard.dev` domain is reserved so nobody can register a
  demo/showcase identity; API tokens expire in 90 days by
  default and die on password change; refresh-token reuse
  revokes the session family; logout requires a real
  credential; webhook signatures cover `timestamp.body` with a
  delivery id; exports and listings are bounded with clear
  errors; `WS_PUBLIC_URL` is optional again (same-origin
  realtime by default).

## [2.1.0] - 2026-12-25

### Added

- **Member management:** the Share dialog is now a member panel —
  members with live presence, pending invitations with expiry, owner
  role changes (editor ↔ viewer), member removal, invitation
  revocation and self-service leaving, all effective immediately in
  the API and in open windows (sequenced `member.*` /
  `invitation.revoked` events, socket eviction on removal). Removed
  members' cards are unassigned and automations assigning to them
  switch off with a reason; comments and history survive. The owner
  cannot be removed, demoted or leave; ownership transfer is
  documented out of scope. Viewer copy now reads "can view and
  comment". Migration `0010` only widens the
  activity-log check constraints. See
  [docs/member-management.md](docs/member-management.md).

## [2.0.0] - 2026-12-25

Everything below landed after `v1.0.1` across Phases 0–4.

### Added

- **Activity log (3a):** every board mutation recorded in the same
  transaction, per-board and per-card timelines, cursor pagination,
  live updates in open panels.
- **Card comments with mentions (3b):** all roles can comment, @mention
  highlighting, author-only edits, owner moderation, anti-spam rate
  limit; cursor pagination added in Phase 4.
- **Checklists (3c):** one list per card, drag reorder, live `done/total`
  progress on the card face.
- **Archive with trash (3d):** reversible archive for cards and columns
  with undo toasts and a searchable trash (restore / delete for good).
- **Board templates (3e):** predefined templates with optional sample
  cards; new accounts start from Simple Kanban.
- **Automations (3f):** per-board "when X, do Y" rules executed
  server-side inside the triggering transaction, in both directions
  (complete → move, reopen → move back), with explained effects.
- **Scalable realtime (Phase 2):** sequenced incremental events,
  presence, snapshot resync, single-use socket tickets; optional Redis
  pub/sub for multi-instance deployments.
- **Demo showcase:** Sprint 24 board (22 active cards), archived
  Sprint 23 trash, canonical comments/checklists/automations, seeded
  only into the demo account and refreshed every six hours.

### Changed

- **Redesign (Phase 1):** design-token system, light/dark themes,
  responsive mobile layout, component split, premium board UX.
- **Backend stabilization (Phase 0):** transactional checksum-verified
  migrations, labels as a join table (legacy `cards.labels` JSON
  dropped), server-side fractional ordering with optimistic-concurrency
  versions, production secret fail-fast.
- **Sessions (Phase 4):** access tokens are bound to their refresh
  session, so logout and rotation revoke captured access tokens
  immediately; an expired session returns the client to sign-in.
- **Touch drag (Phase 4):** long-press to drag on touch, swipes scroll.
- **Focus management (Phase 4):** drawers trap Tab and restore focus.

### Security

- Dependency and image hardening (Phase 4): `npm audit` from 6 findings
  (1 critical) to 0, base images pinned by digest, GitHub Actions
  pinned by SHA, Trivy gate on published images, no floating `latest`
  tag, production log rotation, `TRUST_PROXY`/`LOG_LEVEL` passthrough.

## [1.0.1]

- Patch release of the original single-board Kanban (pre-Phase 0).

## [1.0.0]

- Initial release: boards, columns, cards, labels, invites, realtime
  board sync, Docker/GHCR deployment.
