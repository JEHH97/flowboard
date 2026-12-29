# Architecture

Flowboard is a TypeScript monorepo: a Next.js web app, a Fastify API,
and shared Zod contracts and domain rules in `packages/shared`.
PostgreSQL is the source of truth. The browser talks to the API
through a same-origin `/api/*` proxy so auth cookies stay first-party;
realtime uses WebSockets with a short-lived, single-use, board-bound
ticket issued through the authenticated proxy.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/system-architecture-dark.svg">
  <img alt="Flowboard system architecture: browser and PWA, Next.js web tier with same-origin proxies, Fastify API, PostgreSQL, uploads volume, optional Redis, shared Zod contracts and an optional SMTP relay that only delivers email links." src="assets/system-architecture-light.svg">
</picture>

## Code organization

The code is feature-sliced by domain, not grouped by file type. The web
app keeps domain UI under `apps/web/src/features/` (boards, cards,
columns, comments, checklists, activity, archive, automations, members,
notifications, auth, views, search, settings, templates and
portability), reusable
primitives in `shared/ui`, pure helpers in `shared/lib`, and only route
composition in `app/`. Dependencies point `app -> features -> shared`;
shared code never imports a feature. Cross-feature imports are
forbidden except through the target feature's public contract,
`features/<name>/index.ts`, which lists exactly what other features
and app routes may use; the board screen is the composition point,
but it composes contracts, not internals. Inside `features/boards`,
`board-app.tsx` is a thin orchestrator wiring the session state
(`state/`), realtime pipeline (`realtime/`), user actions
(`actions/`) and view (`components/board-view`, canvas and overlays)
hooks/components together.

The API keeps one module per domain under `apps/api/src/modules/`
(routes and service together when both exist; no empty repository
wrappers), while database, realtime, configuration, errors, logging,
HTTP helpers, metrics and mail live in `platform/`.
Platform code never imports a domain module. Cross-module imports are
forbidden except through the target module's service contract,
`modules/<name>/service.ts`; orchestration adapters (`api-public`,
`jobs`) follow the same rule, and composition roots
(`apps/api/src/*.ts`) wire modules together. Services own transactions
and board-sequence allocation.
The demo seed is split the same way: the canonical dataset lives in
`modules/demo/data/*` by domain and each refresh step in
`modules/demo/seed/*`, with `seed.ts` as the thin orchestrator.

`packages/shared` contains framework-free Zod contracts under
`contracts/` and pure domain rules under `domain/`. Tests stay
centralized under `tests/`, mirrored by api/web/shared and
unit/integration/e2e. `npm run check:boundaries` enforces the import
direction and the index/service contracts above, with no allowlist
beyond those contracts. Files aim for one responsibility and roughly under
400 lines; large composition/seed files are split only where a real
seam exists, never to satisfy a line-count dogma.

## Data and ordering

- Checked-in SQL migrations in `apps/api/migrations/` apply in order
  on API startup, each in its own transaction under an advisory lock,
  recorded in `schema_migrations` and checksum-verified. Migrations
  are append-only and one-way: rollback means restoring a database
  backup, not just pinning an older image.
- Card labels live in a `card_labels` join table with foreign keys;
  the API returns them as `labels: string[]`.
- Card and column ordering is fractional and computed on the server.
  Clients send placement (neighbour ids) plus the expected `version`;
  the server computes the order, rebalances when a gap is exhausted,
  and answers `409 CONFLICT` for a stale version instead of losing an
  update.
- Registration, board creation, invitation acceptance, card writes
  with labels, activity recording, automation effects and
  refresh-token rotation are transactional: they commit together or
  not at all.

## Auth and security

The operator-facing summary is [SECURITY.md](../SECURITY.md); this
section is how the controls are built.

- Passwords are hashed with Argon2, and login verifies a dummy hash
  for unknown emails so response time does not reveal whether an
  account exists. Access cookies live 15 minutes and are bound to
  revocable, rotating 30-day refresh sessions, so logout, rotation
  and password change kill captured access tokens immediately.
  Refresh rotation is a conditional update: a reused token can never
  win twice. Cookies are `HttpOnly` and `SameSite=Lax`, and `Secure`
  on HTTPS and on public production hosts; only a plain-HTTP
  local-network stack (development, or `ALLOW_LOCAL_ORIGINS=true`)
  drops `Secure`, because the browser would never store the cookie.
- Socket tickets are a separate token kind, live 60 seconds, are
  single-use and board-bound, and never work as access tokens.
- Board permissions (owner / editor / viewer) are checked by the API
  on every read, mutation and socket join, and nested resources are
  queried scoped to the board in the path, so an id borrowed from
  another board answers `404`/`403` instead of leaking data (the
  IDOR boundary). The UI only mirrors these checks. See
  [member management](member-management.md).
- The web app sends a Content Security Policy (`default-src 'self'`,
  `frame-ancestors 'none'`, `object-src 'none'`; `connect-src` also
  allows `ws:`/`wss:` because a local stack derives the realtime
  endpoint from the page host), `nosniff`, a restrictive
  `Referrer-Policy`, `X-Frame-Options: DENY` and a
  `Permissions-Policy` disabling camera/microphone/geolocation.
  HSTS is opt-in (`FLOWBOARD_ENABLE_HSTS=true` on the web service)
  so the plain-HTTP local stack never pins browsers to HTTPS on
  hosts without TLS. The API adds Helmet headers, rejects
  cookie-authenticated mutations from origins outside the exact
  `WEB_ORIGIN` allowlist (plus `Sec-Fetch-Site: cross-site`), and
  applies CORS from the same allowlist. LAN/Tailscale origins on the
  web port are accepted only in development or with
  `ALLOW_LOCAL_ORIGINS=true`.
- Demo sessions are ephemeral sandboxes (`modules/demo/sandbox.ts`):
  entering the demo clones the canonical board's stable rows into a
  throwaway user in one transaction (`users.demo_expires_at` is the
  effective expiry: 2 h idle, renewed by authenticated activity,
  8 h absolute cap); logout deletes the user and everything it owns,
  and
  the hourly retention job reaps abandoned sandboxes. The canonical
  account is never signed into and its board cannot be deleted.
  `requireNotDemoAccount` guards identity and persistent access
  (profile/password/preferences, API tokens, webhooks, invitations,
  membership changes) with `403 DEMO_READ_ONLY`, while sandbox
  content — boards included — is free. Demo addresses are reserved
  at registration and invitation time.
- Attachments are allowlisted by type, verified against their magic
  bytes, size- and quota-limited inside the board row lock, stored
  under a server-generated key on the uploads volume, and downloaded
  only by board members as `Content-Disposition: attachment` with
  `nosniff`. There is no antivirus or object storage.
- Webhook delivery resolves the host, rejects private/reserved
  addresses, and pins the connection to the validated DNS answer
  (TLS SNI and certificate verification still use the hostname), so
  DNS rebinding cannot redirect a delivery inward; redirects are
  never followed. Payloads are HMAC-SHA256 signed; the secret lives
  in the database, readable for signing.
- API tokens are stored hashed, scoped (`read`/`write`), capped at
  10 active per user, and accept a chosen expiry of at most 365
  days. Rate limits layer a global per-IP ceiling
  (`RATE_LIMIT_MAX`, 600/minute by default) over stricter credential,
  refresh, invitation, comment, board-creation and import limits.
  The HTTP and per-token counters are in memory, hence per API
  instance; comment and board-creation limits count in PostgreSQL.
- One error shape (`{ error, code, requestId }`), `x-request-id` on
  every response, structured logs with credential redaction.
  Production refuses to start with missing, short (< 32 chars),
  placeholder or identical signing secrets. `/health` is liveness;
  `/ready` reports database and realtime readiness. Shutdown on
  SIGTERM/SIGINT is graceful.
- Accounts are Flowboard's own: password hashes, sessions and token
  hashes live in PostgreSQL, and SMTP is only an outbound messenger
  for links. Auth email uses hashed, single-use, purpose-bound
  tokens and the encrypted `mail.send` job payload; the worker
  re-checks that a token is still live and bound to the recipient
  before sending. Links are built only from `APP_PUBLIC_URL`, carry
  the token in the fragment, and are consumed by an explicit POST so
  mail scanners cannot burn them. The flow diagram and the operator
  setup live in
  [DEPLOY-DOCKER.md](../DEPLOY-DOCKER.md#email-verification-and-password-reset).
- Honest limits: verification/reset need operator SMTP, no 2FA or
  SSO, no attachment scanning. See
  [SECURITY.md](../SECURITY.md#known-limits).

## Mobile and PWA

One responsive codebase serves desktop and phone with feature
parity: bottom-sheet menus, a sub-640 px calendar agenda, a sticky
first table column, coarse-pointer touch targets and safe-area
padding. The PWA manifest and icons make the app installable; the
service worker caches only the shell (start page, manifest, icons)
as a navigation fallback and never intercepts `/api/` traffic, so
authenticated data is never cached.

## Realtime

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/realtime-flow-dark.svg">
  <img alt="Realtime flow: a mutation commits in an API transaction that allocates its sequence, the event publishes after commit to the board room, clients apply incrementally, and a sequence gap heals through the replay log or a snapshot resync; presence is ephemeral." src="assets/realtime-flow-light.svg">
</picture>

Every board mutation is broadcast as a sequenced event. The sequence
is allocated inside the mutation transaction, so sequence order
matches commit order even across API instances. Clients apply events
incrementally, ignore duplicates and stale echoes, and resync from a
board snapshot when they detect a gap instead of guessing. Events
arriving during a drag or a resync are queued and applied in order;
items inside their undo window stay hidden so remote events cannot
resurrect them. Publishing happens after commit and never throws: a
fan-out failure leaves local delivery working, and other clients
detect the gap and resync from the short replay log or, when the log
no longer covers the gap, from a snapshot.

Presence is ephemeral and unsequenced: each socket carries a 45s TTL
refreshed by a 15s heartbeat, closing a tab removes presence
immediately, and presence is deduplicated per user across tabs and
instances.

Socket tickets live 60 seconds and are single-use, enforced in
PostgreSQL: the first instance to record the ticket wins and every
replay is rejected, with or without Redis.

### Why Redis is optional

PostgreSQL is the source of truth; Redis only carries live
notifications _between API instances_, like a radio channel between
offices. A single instance can notify every connected browser
itself, which is all a small deployment needs, so the default runs
with in-memory realtime and no Redis service at all. With more than
one API instance, a change announced by one instance must reach
browsers connected to another, and presence must be shared: that is
what Redis pub/sub provides. Making it mandatory would force every
deployment to run and maintain an extra service for no benefit until
it actually scales out.

| Mode                | When                                       | Behaviour                                                                                                                                       |
| ------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| In-memory (default) | `REDIS_URL` unset                          | Rooms and presence live in the API process. Correct for exactly one instance.                                                                   |
| Redis               | `REDIS_URL` set and reachable              | Board events and presence fan out over Redis pub/sub; presence lives in Redis with a TTL. Any number of API instances can serve the same board. |
| Degraded            | `REDIS_URL` set but unreachable at startup | Loud error log, then in-memory mode. Restart to retry Redis. With `REDIS_REQUIRED=true` startup fails instead.                                  |

`/ready` reports the realtime mode. An optional Redis being degraded
does not fail readiness, so a one-instance deployment stays in
rotation; a `REDIS_REQUIRED=true` deployment does fail readiness
while Redis is disconnected, so a load balancer drains it. Degraded
startup does not auto-upgrade when Redis returns; restart the API to
enter Redis mode.

To run two instances locally:

```sh
REDIS_URL=redis://redis:6379 docker compose --profile redis --profile scale up --build
```

Every instance must share `DATABASE_URL`, `JWT_SECRET`,
`REFRESH_TOKEN_SECRET` and `REDIS_URL`, behind a load balancer for
the API/WebSocket origin. Redis credentials, when needed, live in
`REDIS_URL` from your secret store; nothing is committed. The
Compose Redis profile is internal-only with no published port.

Board events and presence publish on per-board Redis channels
(`flowboard:board:<id>`, `flowboard:presence:<id>`). A short replay
log keeps the newest 1000 sequenced events per board;
`GET /boards/:id/events?afterSeq=N` returns them with a `complete`
flag, and clients fall back to a snapshot when the log no longer
covers their gap. Snapshots page cards per column (first 200, then
`GET /boards/:id/cards?columnId=…&afterOrder=…`), and comment/checklist
counts are scoped to the board being loaded.

Background work runs on a PostgreSQL job queue (`jobs` table,
`FOR UPDATE SKIP LOCKED`, exponential backoff, dedupe keys). Jobs are
enqueued in the same transaction as the event that needs them
(outbox), so Redis is never required for correctness. Retention is
configurable: `ACTIVITY_RETENTION_DAYS` (unset keeps everything),
`EVENT_LOG_RETENTION_HOURS` (default 24). `METRICS_ENABLED=true`
exposes Prometheus `/metrics` (request counts, rolling p95, sockets,
active jobs); there is no outbound telemetry. `scripts/backup.sh`,
`scripts/restore.sh` and `scripts/load-test.mjs` cover verified
backup/restore and load measurement against the stated targets.

## Demo seed

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/demo-sandbox-dark.svg">
  <img alt="Demo sandbox lifecycle: entering clones the canonical Sprint 24 board into a private sandbox with free content and locked identity; signing out deletes it whole, an abandoned sandbox expires after 2 hours idle or 8 hours at most, and the next entry starts pristine." src="assets/demo-sandbox-light.svg">
</picture>

The seeded Sprint 24 board belongs exclusively to the demo account.
It is never seeded into registered or other users' accounts, other
users cannot open the demo board, and reruns only refresh canonical
due dates and restore canonical rows. Visitor work never touches the
canonical board: it lives in the per-session sandbox clone and is
discarded with it. Each refresh also revokes the demo
account's API tokens, deletes webhooks and pending invitations on
demo boards, and revokes seeded accounts' refresh sessions after
re-syncing their passwords, so no persistent access survives a
refresh. With `RUN_SEED=true` the seed also refreshes every six
hours so relative due dates stay current; that same seed mode
disables file uploads instance-wide.
