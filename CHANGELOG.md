# Changelog

All notable changes to Flowboard are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions
follow [Semantic Versioning](https://semver.org/). The release
procedure lives in [docs/RELEASE.md](docs/RELEASE.md).

## [Unreleased]

Everything below landed after `v1.0.1` across Phases 0–4 and ships in
the next release (proposed `v2.0.0`, see
[docs/RELEASE.md](docs/RELEASE.md#choosing-the-version)).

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
