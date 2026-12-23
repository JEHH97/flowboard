# Phase 0: backend stabilization

This phase hardens the API without visual changes. It is developed locally
first and only published as a GHCR version after manual approval, so the
hosted demo never receives half-finished work.

## What changed

- **Migrations**: `apps/api/src/db/migrate.ts` applies every unrecorded
  `apps/api/migrations/*.sql` file in order, each in its own transaction with
  a `schema_migrations` record and an advisory lock. Editing an applied
  migration is detected by checksum. A database created with only
  `0001_init.sql` is adopted and upgraded in place.
- **Labels**: card labels moved from a JSON array of names on `cards` to the
  `card_labels` join table with foreign keys. Existing JSON labels are
  backfilled (unknown names become board labels with a default color). API
  responses keep returning `labels: string[]`.
- **Ordering**: fractional `double precision` order stays, but clients no
  longer send a numeric order. Card/column creation appends on the server,
  and moves send placement plus the expected `version`:

  ```json
  PATCH /boards/:boardId/cards/:cardId/move
  { "columnId": "...", "version": 3, "afterCardId": "..." }
  ```

  `beforeCardId`/`afterCardId` (or the column equivalents) name the neighbor;
  omitting both appends at the end. The server computes the fractional
  order, rebalances when the gap is exhausted, and answers `409 CONFLICT`
  when `version` is stale. Cards and columns expose `version` in responses.

- **Transactions**: registration, board creation, invitation acceptance,
  card create/update with labels, and refresh-token rotation are atomic.
  Refresh rotation revokes the old session with a conditional update, so a
  reused token can never win twice.
- **Security/operations**: Helmet headers, origin checks on cookie
  mutations, stricter per-account rate limits on login/register, production
  fail-fast for missing/weak/placeholder secrets, one error shape
  (`{ error, code, requestId }`), `x-request-id` on every response,
  structured pino logs with credential redaction, `/health` for liveness and
  `/ready` for database readiness, and graceful shutdown on SIGTERM/SIGINT.
- **Structure**: `app.ts` only wires plugins and routes; handlers live in
  `apps/api/src/routes/*` and domain logic in `apps/api/src/services/*`.
  Loading a board is a single join query instead of one query per column.
- **Tooling**: husky, lint-staged, commitlint and drizzle-kit are installed
  and wired. The unused Redis client/dependency was removed; realtime stays
  in-memory until Phase 2 introduces optional Redis with this as fallback.

## Upgrade and rollback notes

- Back up the database before deploying a version that includes
  `0002_phase0_stabilization.sql`. The migration drops the legacy
  `cards.labels` JSON column after backfilling `card_labels`, so rolling
  back to a pre-Phase-0 API image requires restoring the database backup,
  not just pinning the old image tag.
- Production requires real `JWT_SECRET` and `REFRESH_TOKEN_SECRET` values
  (at least 32 characters, different from each other) plus `WEB_ORIGIN` and
  `DATABASE_URL`; the API refuses to start with placeholder secrets.
- Set `TRUST_PROXY=true` only when the API really sits behind a trusted
  reverse proxy that sets `X-Forwarded-For`.
