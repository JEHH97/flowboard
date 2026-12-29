# Contributing

Thanks for looking at Flowboard. It is a small, deliberately focused
codebase; contributions that keep it that way are welcome.

## Setup

Prerequisites: Node.js 24 and Docker Compose.

```sh
npm ci
docker compose up --build   # web :3001, API :4000, demo seeded
```

Sign in with **Try the live demo** (`demo@flowboard.dev` /
`flowboard-demo-password`, local only), or register a fresh account —
its first board starts from the Simple Kanban template. The local
Compose stack is development-only (known credentials, demo seed,
LAN-reachable web/API ports); the demo account's settings are
read-only by design, so use a registered account to exercise
settings, tokens, webhooks and exports.

## Before you push

```sh
npm run check        # scan, format, lint, typecheck, tests, builds
npm run test:unit    # fast unit groups, no services needed
npm run e2e          # Playwright, needs the compose stack running
```

The integration suite needs `DATABASE_URL` (the compose database works:
`postgres://flowboard:flowboard@localhost:5433/flowboard`) and skips
itself without one; CI supplies Postgres and Redis.

## Conventions

- **Tests are centralised** under `tests/` by area (`api/unit`,
  `api/integration`, `web/unit`, `web/e2e`, `shared/unit`) — never
  inside `apps/*/src` or `packages/*/src`. New behaviour gets a test;
  bug fixes get a regression test. See [tests/README.md](tests/README.md).
- **Shared contracts first:** request/response shapes live as Zod
  schemas in `packages/shared`; the API and the browser use the same
  contract. Pure domain rules (authorization, ordering, automations)
  live in `packages/shared/src/domain` with unit tests.
- **Migrations are append-only:** add a new numbered SQL file in
  `apps/api/migrations/`; never edit an applied one (checksums are
  verified at startup).
- **The demo seed is demo-account-only.** It must never seed into, or
  modify, other users' data, and reruns must preserve visitor content.
  The demo account's settings stay read-only (`403` in the API, not
  just disabled UI), and each reseed revokes its tokens, webhooks and
  pending invitations.
- **Nothing happens silently:** mutations that affect other people
  (automations, archive, membership) are recorded in the activity log
  and surfaced in the UI.
- **Commits** follow Conventional Commits (`feat(comments): …`,
  `fix(auth): …`); commitlint and lint-staged run from the git hooks.
- **Pull requests** target `main`, keep one concern per PR, and must
  pass CI (check suite) and the Docker build check. Merges are squash.

## Documentation

- **Authorization lives in the API.** Every board route checks the
  caller's role and scopes nested resources to the board in the path;
  the UI only mirrors it. Security-relevant changes update
  [SECURITY.md](SECURITY.md) in the same change.

User-facing changes update the README feature list and
[CHANGELOG.md](CHANGELOG.md) (`Unreleased`). Behaviour and design
decisions belong in the product documentation under `docs/`
(features, architecture, member management), written in the present
tense — the product as it is, with no history or phase log — and
linked from [docs/README.md](docs/README.md).
