# Flowboard

Flowboard is a real-time collaborative Kanban app built to help small teams keep project work visible without adding process overhead. It is an open-source recruiter showcase focused on practical product engineering: secure sessions, role-aware APIs, persistent ordering, database migrations, realtime updates, and a polished responsive board.

Repository: [github.com/JEHH97/flowboard](https://github.com/JEHH97/flowboard)

## Architecture

```mermaid
flowchart LR
  Member[Team member] -->|HTTPS + cookie| Web[Next.js App Router]
  Web -->|REST + WebSocket| API[Fastify API]
  API --> Shared[Shared Zod contracts]
  Web --> Shared
  API --> ORM[Drizzle ORM]
  ORM --> DB[(PostgreSQL / Neon)]
  API --> Auth[Argon2 + JWT sessions]
  API --> Rooms[Board rooms + presence]
  API -.->|optional pub/sub| Redis[(Redis)]
```

## Stack

- **Web:** Next.js App Router, React, TypeScript strict mode, Tailwind CSS, dnd-kit.
- **API:** Fastify, REST, WebSockets, Zod validation, rate limiting, Argon2, JWT cookies.
- **Data:** PostgreSQL, Drizzle ORM, checked-in SQL migration, refresh-token rotation.
- **Quality:** npm workspaces, ESLint, TypeScript project checks, Vitest with V8 coverage, Playwright.

## Technical decisions

- Board roles are checked by the API on every board read, mutation, invitation, and socket join; role checks are also isolated as pure domain logic.
- Fractional numeric order lets a card move without rewriting every sibling position. A rebalance helper is available when a gap is exhausted.
- Short-lived access cookies and hashed, revocable refresh sessions keep tokens out of browser storage. Cookies are HttpOnly and production cookies require TLS.
- In a hosted deployment, browser REST calls use the same-origin `/api/*` server proxy. Its target is read from `API_ORIGIN` at request time, and the API's HttpOnly cookies stay first-party on the web origin. WebSockets connect to the configured public API origin using a runtime-config endpoint and a single-use ticket issued through the authenticated REST proxy; the ticket is bound to the user and board and expires after 60 seconds.
- REST requests and realtime messages share the same board identifier. The server verifies membership before attaching a socket to a room and broadcasts mutations to peers. Realtime events are sequenced per board and applied incrementally by clients, with snapshot resync on sequence gaps; presence has a TTL and socket tickets are single-use across instances. Redis is optional: without `REDIS_URL` realtime is in-memory for the single-instance deployment, with it events and presence fan out across API instances. See [docs/phase-2-realtime.md](docs/phase-2-realtime.md).
- The showcase seed upserts the demo account on every run, including synchronizing its password to `DEMO_PASSWORD`, and maintains the **Sprint 24 · Plataforma** demo board: six process columns (Backlog → Done), 22 realistic engineering cards, nine labels and a seven-person team, with due dates relative to the seed run so overdue/due-today stats always look current. The public demo password is deliberately `flowboard-demo-password`; anyone can sign in and change cards, so the hosted board is shared and may be modified by visitors. On later runs the seed only refreshes canonical due dates and restores deleted canonical rows — visitor edits and extra cards/columns are preserved, and no other user's data is touched. Teammate accounts use random, unknown passwords and cannot be signed into. **The demo seed belongs exclusively to the demo account** (`demo@flowboard.dev`): it is never seeded into newly registered or other users' accounts, and other users cannot see or open the demo board unless they sign in as the demo account.
- Zod schemas live in a shared workspace, so browser and server use the same request contract.

## Local run

Prerequisites: Docker Compose and Node.js 24 or newer. Copy `.env.example` to `.env` only if you want to customize the local defaults. One command starts PostgreSQL, applies migrations, seeds the demo workspace, and starts the web and API services:

```sh
docker compose up --build
```

Open [http://localhost:3001](http://localhost:3001) and use **Try the live demo** to land on the seeded sprint board. The demo account is `demo@flowboard.dev` with password `flowboard-demo-password` (local showcase credential only; replace it for any shared environment). The API health check is at [http://localhost:4000/health](http://localhost:4000/health) and database readiness at [http://localhost:4000/ready](http://localhost:4000/ready). See [docs/phase-0-backend.md](docs/phase-0-backend.md) for the backend stabilization notes (migrations, server-side ordering, transactions) and [docs/phase-2-realtime.md](docs/phase-2-realtime.md) for scalable realtime. To prove cross-instance sync locally: `REDIS_URL=redis://redis:6379 docker compose --profile redis --profile scale up --build` (second API on :4001).

Stop and remove local services and database data with `docker compose down -v`.

## Tests and checks

```sh
scripts/in-dev npm ci
scripts/in-dev npm run check
```

`check` runs the restricted-content scan, lint, typecheck, unit and database integration tests with domain coverage thresholds, then production builds. All tests are centralised under [`tests/`](tests/README.md) (`api/unit`, `api/integration`, `web/unit`, `web/e2e`, `shared/unit`), out of the runtime code and out of the production images; `npm run test:unit` and `npm run test:integration` run each group. To exercise browser flows while the Compose stack is running:

```sh
scripts/in-dev npx playwright install chromium
scripts/in-dev npm run e2e
```

With Compose running, copy `.env.example` to `.env`, then load it before `scripts/in-dev npm run check` to include the Postgres-backed integration suite:

```sh
cp .env.example .env
set -a && . ./.env && set +a
scripts/in-dev npm run check
```

CI supplies its own Postgres service container. The E2E flow signs in in two browser contexts, creates a card, checks that the other client receives the update, and saves light/dark board screenshots in `docs/`.

## Screenshots

![Flowboard board in light theme](docs/board-light.png)

![Flowboard board in dark theme](docs/board-dark.png)

![Flowboard card details drawer](docs/card-details.png)

![Flowboard board on mobile](docs/board-mobile.png)

## Demo

Demo: _coming soon_. The project is configured for a Vercel web deployment, a Render API service, and a Neon PostgreSQL database; see [DEPLOY.md](DEPLOY.md). Once deployed, the public login is `demo@flowboard.dev` / `flowboard-demo-password`; visitors share and can change the seeded sprint board, whose relative due dates are refreshed whenever the API restarts with the seed enabled.

For deployment from prebuilt GHCR images with Docker Compose, see [DEPLOY-DOCKER.md](DEPLOY-DOCKER.md). Images use runtime environment variables and contain no deployment secrets.

Render's free web service sleeps after 15 minutes without activity and may take about 50 seconds to start on the next visit.

## Repository map

```text
apps/api       Fastify service, schema, migration, seed and API tests
apps/web       Next.js app and browser tests
packages/shared Shared validation contracts and domain rules
docs           Captured board screenshots
```

## License

MIT. See [LICENSE](LICENSE).
