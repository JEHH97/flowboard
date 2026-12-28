# Flowboard

[![CI](https://github.com/JEHH97/flowboard/actions/workflows/ci.yml/badge.svg)](https://github.com/JEHH97/flowboard/actions/workflows/ci.yml)
[![Docker build](https://github.com/JEHH97/flowboard/actions/workflows/docker-build.yml/badge.svg)](https://github.com/JEHH97/flowboard/actions/workflows/docker-build.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Version](https://img.shields.io/badge/version-2.1.0-blue.svg)](CHANGELOG.md)

Flowboard is a real-time collaborative Kanban app for small teams: boards,
columns and cards that update live for everyone looking at them, with
comments, checklists, an activity trail and per-board automations — no
process overhead, no setup ceremony.

Repository: [github.com/JEHH97/flowboard](https://github.com/JEHH97/flowboard)
· License: [MIT](LICENSE)

![Flowboard board in light theme](docs/assets/board-light.png)

![Flowboard board in dark theme](docs/assets/board-dark.png)

## Features

- **Boards that flow** — drag cards and columns with mouse, touch
  (long-press) or keyboard (Space picks up, arrows move, Space drops);
  fractional ordering with optimistic-concurrency versions, so two people
  moving things at once get a clean conflict instead of a lost update.
- **Realtime collaboration** — sequenced board events applied
  incrementally, presence avatars, snapshot resync on gaps, reconnect
  with backoff. One API instance needs no extra services; Redis is
  optional and only fans events out across multiple API instances.
- **Card conversations** — comments with @mentions (highlighted in
  place), editing, owner moderation, cursor pagination and an anti-spam
  rate limit. Viewers can join the conversation without gaining edits.
- **Checklists** — one acceptance-criteria list per card, drag to
  reorder, live progress on the card face (`2/3`) in every open client.
- **Activity log** — every mutation recorded in the same transaction,
  readable per board and per card, paginated and live. Nothing happens
  silently: automation effects are explained in toasts and in the log.
- **Archive with trash** — archiving is the primary, reversible action
  for cards and columns, with undo toasts and a searchable trash to
  restore or permanently delete.
- **Board templates** — predefined starting points (Simple Kanban,
  Sprint, Bug triage, Product launch, Personal) with or without sample
  cards; a new account's first board starts from Simple Kanban.
- **Automations, both ways** — per-board "when X, do Y" rules: checklist
  completed/reopened, card moved into a column →
  move, assign, label or archive. Rules run on the server inside the
  triggering transaction, never chain into each other, and every effect
  is toasted and logged. The canonical pair (checklist done → In
  review, reopened → back to In progress) works in both directions.
- **Roles, invites and member management** — owner / editor / viewer
  per board, checked by the API on every read, mutation and socket
  join; email-bound invite links that never downgrade an existing
  membership. The Share dialog lists members with live presence and
  pending invitations; the owner changes roles, removes members and
  revokes invitations with immediate effect (open windows included),
  and members can leave. Viewers can view and comment. Details:
  [docs/member-management.md](docs/member-management.md).
- **Filters and search** — accent-insensitive text search plus label,
  assignee and overdue filters, with honest empty states.
- **Polished everywhere** — light/dark themes, responsive mobile layout,
  focus-trapped drawers, native dialogs, reduced-motion respect.

![Flowboard card details dialog](docs/assets/card-details.png)

![Flowboard board on mobile](docs/assets/board-mobile.png)

## Quickstart (local)

Prerequisites: Docker Compose. One command starts PostgreSQL, applies
migrations, seeds the demo workspace and starts web + API:

```sh
docker compose up --build
```

Open [http://localhost:3001](http://localhost:3001) and use **Try the
live demo** to land on the seeded **Sprint 24 · Plataforma** board
(22 active cards, six columns, labels, a seven-person team, comments,
checklists, archived Sprint 23 trash and four automation rules). The
demo account is `demo@flowboard.dev` / `flowboard-demo-password` — a
deliberately public showcase credential; replace `DEMO_PASSWORD` for
any shared environment. API health: [http://localhost:4000/health](http://localhost:4000/health),
readiness: [http://localhost:4000/ready](http://localhost:4000/ready).

The demo seed belongs **exclusively to the demo account**: it is never
seeded into registered or other users' accounts, other users cannot see
the demo board, and reruns only refresh canonical due dates and restore
deleted canonical rows — visitor edits and extra content are preserved.
While the API runs with `RUN_SEED=true` the seed also refreshes every
six hours, so overdue/due-today stats stay current without restarts.

### From your phone (LAN / Tailscale)

The local stack accepts browser origins on private, loopback and
Tailscale (`100.64.0.0/10`) addresses on the web port, and the browser
derives the realtime endpoint from the host it loaded
(`ws://<same-host>:4000`), so no per-IP configuration is needed:

- **Tailscale:** open `http://<tailscale-ip>:3001` (for example
  `http://100.64.1.2:3001`) from any device on the tailnet.
- **LAN:** open `http://<windows-lan-ip>:3001` (the IPv4 of your
  Ethernet/Wi-Fi adapter in `ipconfig`, e.g. `192.168.1.50`) from a
  phone on the same network. Do **not** use the WSL-internal
  `172.25.x.x` address — in WSL2 NAT mode it is only reachable from
  Windows itself.

If the page does not load from the phone, Windows Firewall is almost
certainly dropping the inbound connection (Docker/WSL only forwards
localhost by default). In an **administrator** PowerShell, allow the
two ports on the **Private** profile only:

```powershell
New-NetFirewallRule -DisplayName "Flowboard local (3001,4000)" -Direction Inbound -Protocol TCP -LocalPort 3001,4000 -Action Allow -Profile Private
```

Also make sure the network is classified Private
(`Get-NetConnectionProfile`; if it says Public, fix that in Windows
Settings instead of widening the rule), and that the phone is on the
same Wi-Fi without AP/client isolation. The alternative is WSL2
mirrored networking (`networkingMode=mirrored` in `%USERPROFILE%\.wslconfig`,
then `wsl --shutdown`), which shares the Windows interfaces with WSL —
heavier change, and the firewall rule is still required.

This local mode is for your own network only: never port-forward
3001/4000 from the router, and never set `ALLOW_LOCAL_ORIGINS=true`
on an internet deployment, where `WEB_ORIGIN` must stay the exact
public origin.

Stop and remove local services and data with `docker compose down -v`.

To prove cross-instance realtime locally (second API on :4001):

```sh
REDIS_URL=redis://redis:6379 docker compose --profile redis --profile scale up --build
```

## Architecture

```mermaid
flowchart LR
  Member[Team member] -->|HTTPS + HttpOnly cookies| Web[Next.js App Router]
  Web -->|same-origin /api proxy| API[Fastify API]
  Web -->|WebSocket + single-use ticket| API
  API --> Shared[Shared Zod contracts]
  Web --> Shared
  API --> ORM[Drizzle ORM]
  ORM --> DB[(PostgreSQL)]
  API --> Auth[Argon2 + rotating refresh sessions]
  API --> Rooms[Board rooms + presence]
  API -.->|optional pub/sub| Redis[(Redis)]
```

- **Web:** Next.js App Router, React, TypeScript strict, Tailwind CSS,
  dnd-kit. Browser REST calls use the same-origin `/api/*` server proxy
  (`API_ORIGIN` read at request time), so auth cookies stay first-party;
  WebSockets use a runtime-config endpoint plus a single-use,
  board-bound ticket (60 s) issued through the authenticated proxy.
- **API:** Fastify REST + WebSockets, Zod validation shared with the
  browser, rate limiting, Argon2 password hashing, 15-minute access
  cookies bound to revocable, rotating refresh sessions (logout and
  rotation kill captured access tokens immediately).
- **Data:** PostgreSQL with checked-in SQL migrations applied
  transactionally under an advisory lock, checksum-verified.
- **Realtime:** per-board sequenced events, incremental client apply,
  snapshot resync on sequence gaps, presence with TTL.

### Why Redis is optional

PostgreSQL is the source of truth; Redis only carries live
notifications _between API instances_. A single instance can notify
every connected browser itself, which is all the hosted demo needs —
so the default deployment runs with in-memory realtime and no Redis
service at all. Set `REDIS_URL` (and start the `redis` Compose
profile) only when running more than one API instance, so a change
announced by one instance reaches browsers connected to another and
presence is shared. `REDIS_REQUIRED=true` makes a scaled deployment
fail fast instead of silently degrading. Details:
[docs/architecture.md](docs/architecture.md#why-redis-is-optional).

### Roles and permissions

| Action                               | Owner | Editor | Viewer |
| ------------------------------------ | :---: | :----: | :----: |
| Read board, activity, comments       |  yes  |  yes   |  yes   |
| Comment and mention                  |  yes  |  yes   |  yes   |
| Create/edit/move cards and columns   |  yes  |  yes   |   —    |
| Checklists, archive/restore          |  yes  |  yes   |   —    |
| Manage automations                   |  yes  |  yes   |   —    |
| Invite members, delete board         |  yes  |   —    |   —    |
| Change roles, remove, revoke invites |  yes  |   —    |   —    |
| View member list, leave board        |   —   |  yes   |  yes   |
| Delete others' comments (moderation) |  yes  |   —    |   —    |

The API enforces this on every request; the UI only mirrors it.

## Tests and checks

```sh
npm ci
npm run check        # scan, format, lint, typecheck, tests, builds
npm run test:unit    # unit groups only, no services needed
npm run e2e          # Playwright; needs the compose stack running
```

`check` includes the Postgres-backed integration suite when
`DATABASE_URL` is set (CI supplies its own Postgres and Redis service
containers). All tests are centralised under [`tests/`](tests/README.md)
(`api/unit`, `api/integration`, `web/unit`, `web/e2e`, `shared/unit`),
out of the runtime code and out of the production images. The Playwright
flow signs in with two browser contexts, proves realtime sync, drag,
comments, checklists, archive, templates and automations both ways, and
regenerates the screenshots in `docs/assets/`.

## Deployment

- **Docker / GHCR (the demo host's route):** prebuilt
  `ghcr.io/jehh97/flowboard-api` and `ghcr.io/jehh97/flowboard-web`
  images. `latest` tracks the newest stable release for convenience,
  but deployments pin the exact release tag.
  Full guide: [DEPLOY-DOCKER.md](DEPLOY-DOCKER.md). Release procedure
  and host checklist: [docs/RELEASE.md](docs/RELEASE.md).

Production refuses to start with missing, short (< 32 chars),
placeholder or identical signing secrets. Back up the database before
upgrading: migrations are one-way (one drops the legacy
`cards.labels` JSON column) and are not reversible by pinning the
previous image alone —
rollback means restoring the backup. See
[DEPLOY-DOCKER.md](DEPLOY-DOCKER.md#backup-upgrade-and-rollback).

## Repository map

```text
apps/api         Fastify service, schema, migrations, demo seed
apps/web         Next.js app
packages/shared  Shared Zod contracts and pure domain rules
tests            All tests, centralised by area (see tests/README.md)
docs             Feature, architecture and release documentation
deploy           Production Compose stack and environment template
```

## Documentation

- [Features](docs/features.md) — behaviour of boards, comments,
  checklists, archive, templates and automations.
- [Architecture](docs/architecture.md) — data, auth, realtime and
  why Redis is optional.
- [Member management](docs/member-management.md) — roles, invites and
  their immediate effects.
- [Deployment](DEPLOY-DOCKER.md) and
  [release procedure](docs/RELEASE.md).
- [Changelog](CHANGELOG.md) and [contributing](CONTRIBUTING.md).

## License

MIT. See [LICENSE](LICENSE).
