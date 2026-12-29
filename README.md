<p align="center">
  <img src="apps/web/public/icon.svg" width="76" height="76" alt="Flowboard logo">
</p>

<h1 align="center">Flowboard</h1>

<p align="center">
  <strong>Self-hosted, real-time Kanban for small teams.</strong><br>
  Your boards, your server, your data — no external service in between.
</p>

<p align="center">
  <a href="https://github.com/JEHH97/flowboard/actions/workflows/ci.yml"><img src="https://github.com/JEHH97/flowboard/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/JEHH97/flowboard/actions/workflows/docker-build.yml"><img src="https://github.com/JEHH97/flowboard/actions/workflows/docker-build.yml/badge.svg" alt="Docker build"></a>
  <a href="CHANGELOG.md"><img src="https://img.shields.io/badge/version-3.0.0-14684c.svg" alt="Version 3.0.0"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-green.svg" alt="License: MIT"></a>
</p>

<p align="center">
  <a href="#quickstart">Quickstart</a> ·
  <a href="#features">Features</a> ·
  <a href="#deployment">Deployment</a> ·
  <a href="docs/README.md">Documentation</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/board-dark.png">
  <img alt="Flowboard board with Backlog, Ready and In progress columns, live presence and card labels" src="docs/assets/board-light.png">
</picture>

Boards, columns and cards that update live for everyone looking at them,
with comments, checklists, an activity trail and per-board automations —
no process overhead, no setup ceremony.

| Own your data                                                                                            | Realtime without ceremony                                                                                         | Complete, not bloated                                                                                 |
| -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Runs on your server with Docker and PostgreSQL. Export everything as JSON, ZIP or CSV whenever you want. | Presence, sequenced live events and snapshot resync. One API instance needs no extra services; Redis is optional. | Views, search, templates, automations, API and webhooks — in one focused app, in English and Spanish. |

## Quickstart

Try it locally with Docker Compose — one command starts PostgreSQL,
applies migrations, seeds the demo workspace and starts web + API:

```sh
git clone https://github.com/JEHH97/flowboard.git
cd flowboard
docker compose up --build
```

Open [http://localhost:3001](http://localhost:3001) and choose
**Try the live demo** to land on your own private, disposable clone of
the seeded **Sprint 24 · Plataforma** board. Create, edit and delete
freely; signing out discards the sandbox and the next entry starts
pristine again.

> [!WARNING]
> The root `docker-compose.yml` is a **local development stack only**
> (known credentials, demo seed). Never deploy it to the internet.
> For a real instance, use the prebuilt GHCR images and the
> [Docker deployment guide](DEPLOY-DOCKER.md).

## Features

| Area                         | What you get                                                                                                                                                                                                                    |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Boards that flow**         | Drag cards and columns with mouse, touch (long-press) or keyboard; fractional ordering with optimistic-concurrency versions, so simultaneous moves conflict cleanly instead of losing updates.                                  |
| **Realtime collaboration**   | Presence avatars, sequenced board events applied incrementally, snapshot resync on gaps, reconnect with backoff.                                                                                                                |
| **Card conversations**       | Comments with @mentions, safe Markdown, editing and owner moderation; viewers can join the conversation without gaining edits. Mentions, assignments and due dates feed grouped notifications and a personal **My tasks** view. |
| **Checklists & activity**    | Multiple named checklists per card with live progress on the card face, and a transactional activity log per board and per card — nothing happens silently.                                                                     |
| **Templates & automations**  | Thirteen predefined board templates, save any board as a template, and per-board "when X, do Y" rules that run inside the triggering transaction and never chain into each other.                                               |
| **Roles & members**          | Owner / editor / viewer per board, checked by the API on every read, mutation and socket join; email-bound invites, live presence in the Share dialog and ownership transfer with acceptance.                                   |
| **Views & search**           | Board, Calendar, Table, Timeline and Swimlanes over the same snapshot, plus accent-insensitive global search scoped to your boards.                                                                                             |
| **Rich cards & portability** | Attachments, dependencies, custom fields, priority and start/due dates, soft WIP limits, versioned JSON/ZIP/CSV export and validated Flowboard or Trello import.                                                                |
| **API & webhooks**           | Public `/api/v1` REST API with scoped, revocable personal tokens and OpenAPI; owner-managed webhooks signed with HMAC. Optional operator SMTP for invitations, verification, password reset and digests.                        |
| **Mobile & PWA**             | The same features on the phone — swipe, bottom sheets, calendar agenda, 40–44 px touch targets — installable as a PWA that never caches `/api/` data.                                                                           |

The full behaviour of every feature is documented in
[docs/features.md](docs/features.md).

<p align="center">
  <img src="docs/assets/card-details.png" width="68%" alt="Flowboard card details dialog with checklists, comments and activity">
  <img src="docs/assets/board-mobile.png" width="24%" alt="Flowboard board on mobile">
</p>

## Local development

Prerequisites: Docker Compose. In the local stack only the web port is
reachable from your LAN (for phone testing); the API, PostgreSQL and
Redis bind to loopback only. The demo sandbox is capped at 10 boards
and 500 cards, cannot change identity or account settings, create API
tokens or webhooks, or invite members (the API answers `403`), and
file uploads are disabled while the seed mode is on. The security
model is documented in [SECURITY.md](SECURITY.md).

### Accounts and email

Flowboard itself owns accounts: user records, Argon2 password hashes,
sessions, boards and permissions live in the API and PostgreSQL. An
SMTP server never manages Flowboard accounts or passwords; when the
operator configures one, it is only the messenger that delivers
activation, verification, password-reset, invitation and digest
links. The default local demo (`RUN_SEED=true`) sends no mail at all,
so email verification and password reset are unavailable there.

### Try email verification locally with Mailpit

Mailpit is a fake local inbox for testing: it captures mail on your
machine instead of delivering it to the internet, and it does not
manage accounts. Start the local stack without the demo seed, with
Mailpit as the SMTP relay:

```sh
RUN_SEED=false \
SMTP_URL=smtp://mailpit:1025 \
SMTP_ALLOW_PLAINTEXT=true \
AUTH_EMAIL_MODE=required \
APP_PUBLIC_URL=http://localhost:3001 \
docker compose --profile mail up -d --build
```

Then:

1. Open [Flowboard](http://localhost:3001) and register a new email
   address. The account stays pending and no password is asked yet.
2. Open [Mailpit](http://localhost:8025), open the activation message
   and follow its link to create the password and activate the
   account.
3. Sign in, sign out, choose **Forgot your password?**, and use the
   reset message captured in Mailpit to choose a new password.

Plaintext SMTP is accepted here only because Mailpit is a trusted
local relay without credentials; never use
`SMTP_ALLOW_PLAINTEXT=true` with a real provider. To return to the
normal demo stack:

```sh
docker compose --profile mail stop mailpit
docker compose up -d --build api web
```

For a real deployment — choosing a mode, provider and DNS records,
the exact variables, verification checks and troubleshooting — see
[Email verification and password reset](DEPLOY-DOCKER.md#email-verification-and-password-reset).

### From your phone (LAN / Tailscale)

The local stack accepts browser origins on private, loopback and
Tailscale (`100.64.0.0/10`) addresses on the web port, and realtime
connects same-origin on that very port (the web tier proxies the
socket upgrade to the API), so the phone only ever needs port 3001
and no per-IP configuration:

- **Tailscale:** open `http://<tailscale-ip>:3001` (for example
  `http://100.x.y.z:3001`) from any device on the tailnet.
- **LAN:** open `http://<windows-lan-ip>:3001` (the IPv4 of your
  Ethernet/Wi-Fi adapter in `ipconfig`, e.g. `192.168.1.50`) from a
  phone on the same network. Do **not** use the WSL-internal
  `172.25.x.x` address — in WSL2 NAT mode it is only reachable from
  Windows itself.

If the page does not load from the phone, Windows Firewall is almost
certainly dropping the inbound connection (Docker/WSL only forwards
localhost by default). In an **administrator** PowerShell, allow the
web port on the **Private** profile only:

```powershell
New-NetFirewallRule -DisplayName "Flowboard local (3001)" -Direction Inbound -Protocol TCP -LocalPort 3001 -Action Allow -Profile Private
```

Also make sure the network is classified Private
(`Get-NetConnectionProfile`; if it says Public, fix that in Windows
Settings instead of widening the rule), and that the phone is on the
same Wi-Fi without AP/client isolation. The alternative is WSL2
mirrored networking (`networkingMode=mirrored` in `%USERPROFILE%\.wslconfig`,
then `wsl --shutdown`), which shares the Windows interfaces with WSL —
heavier change, and the firewall rule is still required.

This local mode is for your own network only: never port-forward
3001 from the router, and never set `ALLOW_LOCAL_ORIGINS=true`
on an internet deployment, where `WEB_ORIGIN` must stay the exact
public origin.

Stop and remove local services and data with `docker compose down -v`.

To prove cross-instance realtime locally (second API on :4001):

```sh
REDIS_URL=redis://redis:6379 docker compose --profile redis --profile scale up --build
```

## Architecture

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/system-architecture-dark.svg">
  <img alt="Flowboard system architecture: browser and PWA talk same-origin to the Next.js web tier, which proxies REST and WebSocket traffic to the Fastify API; PostgreSQL is the source of truth, uploads live on a volume, Redis is optional pub/sub between API instances, shared Zod contracts serve both tiers, and an optional SMTP relay only delivers email links." src="docs/assets/system-architecture-light.svg">
</picture>

- **Web:** Next.js App Router, React, TypeScript strict, Tailwind CSS,
  dnd-kit. Browser REST calls use the same-origin `/api/*` server proxy
  (`API_ORIGIN` read at request time), so auth cookies stay first-party;
  WebSockets use a runtime-config endpoint plus a single-use,
  board-bound ticket (60 s) issued through the authenticated proxy.
- **API:** Fastify REST + WebSockets, Zod validation shared with the
  browser, rate limiting, Argon2 password hashing, 15-minute access
  cookies bound to revocable, rotating refresh sessions (logout and
  rotation kill captured access tokens immediately). Cookies are
  `HttpOnly`/`SameSite=Lax` and `Secure` on HTTPS; the web app sends
  CSP and related security headers, with HSTS opt-in for HTTPS
  deployments. Board permissions are checked on every request, so
  ids from another board grant nothing.
- **Data:** PostgreSQL with checked-in SQL migrations applied
  transactionally under an advisory lock, checksum-verified.
- **Realtime:** per-board sequenced events, incremental client apply,
  snapshot resync on sequence gaps, presence with TTL.
- **Email (optional):** accounts, password hashes and sessions stay in
  Flowboard; an operator SMTP relay only delivers activation,
  verification, reset, invitation and digest mail queued by the API.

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
| Manage automations and card buttons  |  yes  |  yes   |   —    |
| Export board (JSON/ZIP/CSV)          |  yes  |  yes   |   —    |
| Invite members, delete board         |  yes  |   —    |   —    |
| Change roles, remove, revoke invites |  yes  |   —    |   —    |
| Manage webhooks, offer ownership     |  yes  |   —    |   —    |
| View member list, leave board        |   —   |  yes   |  yes   |
| Delete others' comments (moderation) |  yes  |   —    |   —    |

The API enforces this on every request; the UI only mirrors it.
Personal API tokens belong to the user, not the board, and still
respect board membership. Demo sessions are the exception that proves the rule: a sandbox owns
its cloned board and may delete it, yet identity, settings,
membership, invitations, tokens and webhooks stay read-only for it
(see [SECURITY.md](SECURITY.md#security-model)).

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
comments, checklists, archive, templates and automations both ways,
covers the mobile touch experience, and regenerates the screenshots
in `docs/assets/`.

## Deployment

- **Docker / GHCR (the demo host's route):** prebuilt
  `ghcr.io/jehh97/flowboard-api` and `ghcr.io/jehh97/flowboard-web`
  images. `latest` tracks the newest stable release for convenience,
  but deployments pin the exact release tag.
  Full guide: [DEPLOY-DOCKER.md](DEPLOY-DOCKER.md), including the
  [step-by-step email setup](DEPLOY-DOCKER.md#email-verification-and-password-reset).
  Release procedure
  and host checklist: [docs/RELEASE.md](docs/RELEASE.md).

Production refuses to start with missing, short (< 32 chars),
placeholder or identical signing secrets, binds its ports to
loopback by default behind an HTTPS reverse proxy, and keeps
PostgreSQL and attachments on named volumes. Back up the database
(`pg_dump`) and the uploads volume before upgrading: migrations are
one-way and are not reversible by pinning the previous image alone —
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

- [Features](docs/features.md) — behaviour of boards, views, search,
  comments, checklists, archive, templates, automations, mobile/PWA
  and the demo account.
- [Architecture](docs/architecture.md) — data, auth and security,
  realtime and why Redis is optional.
- [Member management](docs/member-management.md) — roles, invites,
  ownership transfer and their immediate effects.
- [Security policy](SECURITY.md) — the security model, its limits,
  and how to report a vulnerability.
- [Deployment](DEPLOY-DOCKER.md) and
  [release procedure](docs/RELEASE.md).
- [Changelog](CHANGELOG.md) and [contributing](CONTRIBUTING.md).

## License

MIT. See [LICENSE](LICENSE).
