# Changelog

All notable changes to Flowboard are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions
follow [Semantic Versioning](https://semver.org/). The release
procedure lives in [docs/RELEASE.md](docs/RELEASE.md).

## [Unreleased]

### Added

- **Rich cards and PWA:** secure file attachments on a local volume
  (auth-served, type/size/quota limits, disableable, off in demo),
  card dependencies with cycle detection and blocker badges,
  lightweight Timeline and assignee Swimlanes, simple custom fields
  integrated into table/filters/templates/export, multiple named
  checklists per card, installable PWA shell, and lightweight
  Activity/snapshot analytics. Workspaces/OIDC/instance admin remain
  conditional on real demand.
- **API and integrations:** public `/api/v1` with personal revocable
  scoped tokens, per-token rate limits and OpenAPI; signed HMAC
  webhooks with SSRF protection and job retries; optional operator
  SMTP for invitation mail and notification digest (off in demo);
  due-soon/overdue automation triggers; card action buttons.
- **Platform:** paginated board snapshot with board-scoped counts,
  short event replay log, per-board Redis channels, PostgreSQL job
  queue with outbox enqueue and retries, configurable Activity/event
  retention, optional Prometheus `/metrics`, backup/restore scripts
  and a load-test script with honest target reporting.
- **Portability:** versioned board JSON and CSV export, validated
  Flowboard and Trello JSON import with quotas, and safe http(s) link
  attachments on cards.
- **Views and search:** calendar month/week with drag-to-reschedule,
  sortable table with inline editing, and membership-scoped global
  search backed by PostgreSQL trigram indexes with cursor pagination.
- **Templates:** eight new predefined templates (thirteen total),
  save-board-as-template with preview choices and no people/comments,
  card and checklist templates, versioned template JSON export/import,
  and multiline checklist paste.
- **Collaboration loop:** grouped in-app notifications for mentions,
  assignments, participating-card comments and due dates; My tasks
  across boards; safe Markdown in descriptions and comments; soft
  column WIP limits; card priority and start date; ownership transfer
  with acceptance and a demo guard; onboarding checklist; command
  palette; English/Spanish interface.

### Changed

- **Repository presentation cleanup.** README badges and corrected
  feature claims, screenshots in `docs/assets/`, the stale
  Vercel/Render deployment route removed (GHCR + Compose is the
  supported route), and `SECURITY.md`, issue/PR templates,
  `CODEOWNERS`, `.gitattributes` and `.editorconfig` added.
- **Documentation presents the project as it is.** The build-history
  notes are gone; the knowledge that still describes the
  product (features, automations and their round-trip rules,
  architecture, realtime and why Redis is optional, permissions,
  archive, templates, comments, checklists, activity) now lives in
  `docs/features.md` and `docs/architecture.md`, written in the
  present tense.

### Changed

- **GHCR `latest` now tracks the newest stable release.** The publish
  workflow uses `flavor: latest=auto`, so only a stable `vX.Y.Z` tag
  moves `latest` (pre-releases and manual branch runs never do), and a
  manual `retag_latest_from` dispatch can point `latest` at an
  already-published release without rebuilding it. Deployments still
  pin the exact release tag; `latest` is a convenience pointer, not a
  deployment target.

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
