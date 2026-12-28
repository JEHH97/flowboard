# Docker deployment

Flowboard publishes two prebuilt images to GitHub Container Registry (GHCR):

- `ghcr.io/jehh97/flowboard-api`
- `ghcr.io/jehh97/flowboard-web`

The API and web images are built for `linux/amd64`. A release tag such as
`v2.1.0` publishes
the version tag and `sha-<short-commit>`, and moves `latest` to that
release: `latest` always tracks the newest stable release, while
pre-releases and manual branch runs (which publish only the commit tag)
never move it. The workflow scans each local
image for vulnerabilities and secrets before publishing: fixable CRITICAL
findings block release, and HIGH findings are reported. Pin both services to the
same release with `FLOWBOARD_VERSION` (default `v2.1.0`) for reproducible
upgrades. No secrets are included in image layers, build
arguments, or the published image configuration; credentials are supplied only
when the containers start.

PostgreSQL is built locally from the pinned `postgres:17.12-alpine3.24` base
(digest-pinned, like the Node and Redis images).
The small derivative applies available Alpine security patches and omits the
unused `gosu` binary (the service runs as the `postgres` UID).

## Start with Compose

Install Docker Engine and the Compose plugin. Copy the example environment file
and edit every placeholder before starting the stack. Run the commands below from
the repository root; `deploy/.env` is the only environment file and is passed
explicitly with `--env-file` (the Compose file does not read a root `.env`):

```sh
cp deploy/.env.example deploy/.env
openssl rand -hex 32 # use separate output for JWT_SECRET and REFRESH_TOKEN_SECRET
openssl rand -hex 32 # suitable for POSTGRES_PASSWORD as well
docker compose --env-file deploy/.env -f deploy/docker-compose.prod.yml pull api web
docker compose --env-file deploy/.env -f deploy/docker-compose.prod.yml build postgres
docker compose --env-file deploy/.env -f deploy/docker-compose.prod.yml up -d --wait
```

Use the first generated random value for `JWT_SECRET`, a different one for
`REFRESH_TOKEN_SECRET`, and a separate one for `POSTGRES_PASSWORD`. Hex output
is URL-safe for the generated PostgreSQL connection string. Replace
`DEMO_PASSWORD` with a strong value for a shared deployment. `RUN_SEED=true` is
the default and creates/synchronizes the demo user and the Sprint 24 ·
Plataforma sample board at API startup; set `RUN_SEED=false` to skip demo
seeding. The seed adopts an existing legacy demo board ("Product Launch") in
place on first run — no volume reset needed — and on later runs only refreshes
the canonical cards' relative due dates and restores deleted canonical
columns/cards/labels/members. Visitor edits and extra cards or columns on the
demo board are preserved, other boards and real users' data are never touched,
and the seeded teammates have random unknown passwords (they exist only as
assignees). **The demo seed is available only to the Flowboard demo account**
(`demo@flowboard.dev`): it is never seeded into newly registered or other
users' accounts, and other users cannot see or open the demo board. Deleting every seeded column resets the dataset on the next start. While the
API runs with `RUN_SEED=true`, the seed also refreshes every six hours so
relative due dates stay current without restarts. Database migrations
still run on startup in either case. The API refuses to start in production with missing, short, placeholder, or identical `JWT_SECRET`/`REFRESH_TOKEN_SECRET` values. Back up the database before deploying a new version: one-way migrations such as the label migration are not reversible by pinning the previous image tag alone.

If the GHCR packages are private, authenticate before pulling. Create a GitHub
PAT with `read:packages` access and enter it interactively (do not put it in a
shell command or checked-in file):

```sh
docker login ghcr.io -u YOUR_GITHUB_USERNAME
docker compose --env-file deploy/.env -f deploy/docker-compose.prod.yml pull api web
```

`deploy/.env.example` lists all supported settings:

| Variable                                            | Purpose                                                                                                                                                  |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FLOWBOARD_VERSION`                                 | Shared API/web image tag; defaults to `v2.1.0`.                                                                                                          |
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` | PostgreSQL account and database; database data persists in a named volume.                                                                               |
| `JWT_SECRET`, `REFRESH_TOKEN_SECRET`                | Independent API signing keys.                                                                                                                            |
| `WEB_ORIGIN`                                        | Exact public web origin including scheme, with no trailing slash; used for CORS and WebSocket origin checks.                                             |
| `API_ORIGIN`                                        | Container-internal API address used by the web server-side `/api/*` proxy; normally `http://api:4000`.                                                   |
| `WS_PUBLIC_URL`                                     | Public API origin reachable by browsers for WebSockets, e.g. `https://api.example.com`; the browser upgrades HTTPS to WSS automatically.                 |
| `DEMO_PASSWORD`                                     | Seeded demo account password.                                                                                                                            |
| `RUN_SEED`                                          | `true` (default) runs the demo seed; set `false` to disable it.                                                                                          |
| `REDIS_URL`                                         | Optional multi-instance realtime. Empty (default) = in-memory, correct for one API instance. Set `redis://redis:6379` with the `redis` profile to scale. |
| `REDIS_REQUIRED`                                    | `true` fails startup/readiness without Redis; default `false` degrades to in-memory with a loud log.                                                     |
| `BIND_ADDRESS`                                      | Host address for web and API ports; defaults to loopback `127.0.0.1` so the reverse proxy can publish them.                                              |
| `TRUST_PROXY`                                       | `true` only behind a trusted reverse proxy, so rate limiting keys on the real client IP. Default `false`.                                                |
| `LOG_LEVEL`                                         | API log verbosity (`trace`…`fatal`); default `info`. Container logs rotate at 10 MB × 3 files.                                                           |
| `WEB_PORT`, `API_PORT`                              | Host ports published for web and the API/WebSocket upstream; default to `3000` and `4000`.                                                               |

`DATABASE_URL` is composed for the API from the `POSTGRES_*` settings. It is not
necessary to configure it separately. The `web` image reads `API_ORIGIN` and
`WS_PUBLIC_URL` at runtime; neither requires rebuilding the image. `API_ORIGIN`
must be the internal Compose service address, not the public browser URL.

## Domains, TLS, and WebSockets

The Compose stack publishes only the web and API ports on `127.0.0.1` by
default; PostgreSQL is private on the internal `flowboard` network and has no
published port. Web and API also join a private bridge for host-port forwarding.
Put a TLS reverse proxy in front of the web and API
containers. Configure `WEB_ORIGIN` to the exact browser origin, such as
`https://flowboard.example.com`, and set `WS_PUBLIC_URL` to the externally
reachable API origin. The API requires the WebSocket `Origin` to match
`WEB_ORIGIN` exactly. REST calls and auth cookies travel through the web
container's same-origin `/api/*` proxy, so the browser's auth cookies remain
first-party. The API port is bound to loopback for the WebSocket connection, so
only a local reverse proxy can reach it by default. Set `BIND_ADDRESS` only if a
different host binding is deliberately required.

Example Caddy configuration when both services are reachable on localhost:

```caddyfile
flowboard.example.com {
    reverse_proxy 127.0.0.1:3000
}

api.example.com {
    reverse_proxy 127.0.0.1:4000
}
```

Caddy automatically handles WebSocket upgrades. With nginx, route the API host
to port 4000 and forward the upgrade headers, for example:

```nginx
location / {
    proxy_pass http://127.0.0.1:4000;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

For a local HTTP-only test, leave `WS_PUBLIC_URL` empty: the browser
derives `ws://<page-host>:4000`, and with `ALLOW_LOCAL_ORIGINS=true`
(the bundled local compose sets it) LAN/Tailscale origins on the web
port are accepted, so a phone can open `http://<lan-or-tailscale-ip>:3001`.
Never set `ALLOW_LOCAL_ORIGINS` on an internet deployment. In
production behind TLS, use `https://` in `WS_PUBLIC_URL` (the runtime client
will connect using `wss://`).

## Optional Redis and scaling the API

The default deployment runs one API instance with in-memory realtime
and needs no Redis: a single instance can notify every connected
browser itself, which is all the functional, collaborative demo
needs. Redis becomes necessary only when scaling to more than one API
instance, because otherwise a change announced by one instance never
reaches browsers connected to another, and presence would be split
per instance. PostgreSQL remains the source of truth either way;
Redis only carries the live notifications between instances. To run
more than one API instance, start the optional Redis profile and
point every instance at it:

```sh
# deploy/.env: REDIS_URL=redis://redis:6379
docker compose --env-file deploy/.env -f deploy/docker-compose.prod.yml --profile redis up -d --wait
```

Redis stays on the internal network with no published port and no
password; if your Redis is reachable beyond that network, put
credentials in `REDIS_URL` from your secret store. Every API instance
must share `DATABASE_URL`, `JWT_SECRET`, `REFRESH_TOKEN_SECRET` and
`REDIS_URL`, and a load balancer must front the API/WebSocket origin.
See [docs/architecture.md](docs/architecture.md#why-redis-is-optional).

## Ports, health, and startup

- Web: container port `3000`, published on loopback as `WEB_PORT`; its health check requests
  `/api/runtime-config`.
- API: container port `4000`, published on loopback as `API_PORT`; liveness is `/health` and database readiness is `/ready` (used by the Compose health check). `/ready` also reports the realtime mode (`memory`/`redis`); an optional Redis being down does not fail readiness, so the one-instance demo stays in rotation.
- PostgreSQL: container port `5432`, never published to the host by this file.
- All containers run read-only with dropped Linux capabilities and
  no-new-privileges; writable temporary paths use bounded tmpfs mounts. Memory
  and PID limits are set per service.
- Startup ordering: Compose waits for PostgreSQL health, then the API applies
  migrations and (unless disabled) seeds data before it becomes healthy; the
  web service starts after the API health check passes.
- Data: PostgreSQL lives in the persistent `flowboard-postgres` volume. Back it
  up before removing volumes or changing database versions.

Check the running services and endpoints:

```sh
docker compose --env-file deploy/.env -f deploy/docker-compose.prod.yml ps
curl -fsS https://flowboard.example.com/api/health
curl -fsS https://api.example.com/health
curl -fsS https://flowboard.example.com/api/runtime-config
```

The runtime-config response contains only the public WebSocket API address, not
credentials. Sign in with the configured demo account, load the seeded board,
and confirm that the live indicator connects. A successful `/api/health`
request verifies the same-origin API proxy and the API health request verifies
the API service itself.

## Backup, upgrade, and rollback

Migrations run automatically on API startup and are one-way: one
migration drops the legacy `cards.labels` JSON column, so **pinning the
previous image tag is not a rollback** — the old code would run against a
schema it does not understand. Always back up before upgrading:

```sh
docker compose --env-file deploy/.env -f deploy/docker-compose.prod.yml \
  exec -T postgres pg_dump -U flowboard -d flowboard -Fc \
  > flowboard-backup-$(date +%F-%H%M).dump
```

To upgrade, set `FLOWBOARD_VERSION` to the exact published tag (never a
floating tag), then `pull api web`, `build postgres` and `up -d --wait`.
Verify `/health`, `/ready`, the demo sign-in and live presence afterwards;
the full host checklist is in [docs/RELEASE.md](docs/RELEASE.md).

To roll back, restore the pre-upgrade backup and only then pin the previous
tag:

```sh
docker compose --env-file deploy/.env -f deploy/docker-compose.prod.yml down
docker compose --env-file deploy/.env -f deploy/docker-compose.prod.yml up -d postgres
docker compose --env-file deploy/.env -f deploy/docker-compose.prod.yml \
  exec -T postgres pg_restore -U flowboard -d flowboard --clean --if-exists \
  < flowboard-backup-YYYY-MM-DD-HHMM.dump
# deploy/.env: FLOWBOARD_VERSION=<previous tag>
docker compose --env-file deploy/.env -f deploy/docker-compose.prod.yml pull api web
docker compose --env-file deploy/.env -f deploy/docker-compose.prod.yml up -d --wait
```

Data created after the backup is lost in a restore. Container logs are
available with `docker compose ... logs -f web api` and rotate automatically
(10 MB, 3 files per service).
