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

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/deployment-dark.svg">
  <img alt="Flowboard deployment: pinned GHCR web and API images behind an HTTPS reverse proxy, the only public door; web and API containers bind loopback by default, PostgreSQL and uploads live on named volumes, and Redis is an optional profile for scaling." src="docs/assets/deployment-light.svg">
</picture>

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
`REFRESH_TOKEN_SECRET`, and a separate one for `POSTGRES_PASSWORD`. The two
signing secrets must differ and be at least 32 characters; the API refuses to
start otherwise. Hex output
is URL-safe for the generated PostgreSQL connection string. Replace
`DEMO_PASSWORD` with a strong value for a shared deployment. `RUN_SEED=true` is
the default and creates/synchronizes the demo user and the Sprint 24 ·
Plataforma sample board at API startup; set `RUN_SEED=false` to skip demo
seeding. While the seed mode is on, the shared demo account's settings are
read-only in the UI and rejected with `403` by the API, and file uploads are
disabled instance-wide; a private deployment that wants attachments sets
`RUN_SEED=false`. The seed adopts an existing legacy demo board ("Product Launch") in
place on first run — no volume reset needed — and on later runs only refreshes
the canonical cards' relative due dates and restores deleted canonical
columns/cards/labels/members. Visitors never edit the canonical board:
each demo session works in its own ephemeral sandbox clone, discarded on
sign-out or expiry, and other boards and real users' data are never touched,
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

| Variable                                            | Purpose                                                                                                                                                                        |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `FLOWBOARD_VERSION`                                 | Shared API/web image tag; defaults to `v2.1.0`.                                                                                                                                |
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` | PostgreSQL account and database; database data persists in a named volume.                                                                                                     |
| `JWT_SECRET`, `REFRESH_TOKEN_SECRET`                | Independent API signing keys.                                                                                                                                                  |
| `WEB_ORIGIN`                                        | Exact public web origin including scheme, with no trailing slash; used for CORS and WebSocket origin checks.                                                                   |
| `API_ORIGIN`                                        | Container-internal API address used by the web server-side `/api/*` proxy; normally `http://api:4000`.                                                                         |
| `WS_PUBLIC_URL`                                     | Optional. Empty (default) = same-origin realtime through the web tier. Set only when the API is deliberately published on its own public host.                                 |
| `DEMO_PASSWORD`                                     | Seeded demo account password.                                                                                                                                                  |
| `RUN_SEED`                                          | `true` (default) runs the demo seed; set `false` to disable it.                                                                                                                |
| `REDIS_URL`                                         | Optional multi-instance realtime. Empty (default) = in-memory, correct for one API instance. Set `redis://redis:6379` with the `redis` profile to scale.                       |
| `REDIS_REQUIRED`                                    | `true` fails startup/readiness without Redis; default `false` degrades to in-memory with a loud log.                                                                           |
| `BIND_ADDRESS`                                      | Host address for web and API ports; defaults to loopback `127.0.0.1` so the reverse proxy can publish them.                                                                    |
| `TRUST_PROXY`                                       | `true` only behind a trusted reverse proxy that appends `X-Forwarded-For`; the web tier then vouches the real client IP to the API for rate limits. Default `false`.           |
| `LOG_LEVEL`                                         | API log verbosity (`trace`…`fatal`); default `info`. Container logs rotate at 10 MB × 3 files.                                                                                 |
| `WEB_PORT`, `API_PORT`                              | Host ports published for web and the API/WebSocket upstream; default to `3000` and `4000`.                                                                                     |
| `FLOWBOARD_ENABLE_HSTS`                             | `true` on the web service sends HSTS. Enable only once the public origin is HTTPS for good; never on a plain-HTTP stack. Default off.                                          |
| `APP_PUBLIC_URL`                                    | Canonical public origin for links sent by email. Explicit HTTPS is required in production when auth email is enabled; otherwise it falls back to the first `WEB_ORIGIN` entry. |
| `ATTACHMENTS_ENABLED`                               | `false` disables file uploads. Default `true`, but uploads are also disabled while `RUN_SEED=true`.                                                                            |
| `ATTACHMENT_MAX_BYTES`                              | Per-file upload limit; default 10485760 (10 MB).                                                                                                                               |
| `ATTACHMENT_QUOTA_BYTES_PER_BOARD`                  | Per-board attachment quota; default 104857600 (100 MB).                                                                                                                        |
| `WEBHOOKS_ENABLED`                                  | `false` disables board webhooks instance-wide. Default `true`.                                                                                                                 |
| `METRICS_ENABLED`                                   | `true` exposes Prometheus `/metrics` on the API. Default `false`; there is no outbound telemetry.                                                                              |
| `RATE_LIMIT_MAX`                                    | Global per-IP request ceiling per minute; default `600`. Counters are in memory, per API instance.                                                                             |
| `SMTP_URL`, `MAIL_FROM`, `SMTP_CA_FILE`             | Optional outbound mail for invitations, verification, reset and the notification digest. Empty `SMTP_URL` = no email; credentials only travel over TLS.                        |
| `AUTH_EMAIL_MODE`                                   | `auto` (default) enables verification/reset with SMTP outside demo mode; `required` fails startup if auth email is unusable; `off` disables verification/reset only.           |

`DATABASE_URL` is composed for the API from the `POSTGRES_*` settings. It is not
necessary to configure it separately. The `web` image reads `API_ORIGIN` and
`WS_PUBLIC_URL` at runtime; neither requires rebuilding the image. `API_ORIGIN`
must be the internal Compose service address, not the public browser URL.

## Domains, TLS, and WebSockets

The Compose stack publishes only the web and API ports on `127.0.0.1` by
default; PostgreSQL is private on the internal `flowboard` network and has no
published port. Web and API also join a private bridge for host-port forwarding.
Put a TLS reverse proxy in front of the web container only.
Configure `WEB_ORIGIN` to the exact browser origin, such as
`https://flowboard.example.com`, and leave `WS_PUBLIC_URL` empty:
realtime upgrades travel same-origin through the web tier, so the
API needs no public host of its own. The API requires the
WebSocket `Origin` to match `WEB_ORIGIN` exactly. REST calls and
auth cookies travel through the web container's same-origin
`/api/*` proxy, so the browser's auth cookies remain first-party.
The API port is bound to loopback, so only a local reverse proxy
can reach it by default. Set `BIND_ADDRESS` only if a different
host binding is deliberately required, and never publish the API
port to untrusted networks: the API trusts client-IP headers
from private/loopback peers (the web tier) by design.

Example Caddy configuration:

```caddyfile
flowboard.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

Terminate TLS at the proxy and keep the Compose ports on loopback:
browsers only ever talk HTTPS/WSS to the proxy, auth cookies stay
`Secure` and first-party through the web container's `/api/*` proxy,
and `TRUST_PROXY=true` is set only when that proxy is trusted to
append the real client IP to `X-Forwarded-For` (the web tier
reads only the entry the proxy appended and vouches it to the
API; client-supplied forwarding headers are overwritten). Once HTTPS is permanent, set
`FLOWBOARD_ENABLE_HSTS=true` so the web app also sends HSTS.

Caddy automatically handles WebSocket upgrades. With nginx, route
the web host to port 3000 and forward the upgrade headers, for
example:

```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

Leave `WS_PUBLIC_URL` empty in the normal deployment: the browser
opens the realtime socket same-origin and the web tier proxies the
upgrade to `API_ORIGIN`, so no second public host or port is needed
and a phone on the LAN only needs the web port
(`http://<lan-or-tailscale-ip>:3001`, with `ALLOW_LOCAL_ORIGINS=true`
in the bundled local compose; never set that on an internet
deployment). Set `WS_PUBLIC_URL` only when the API is deliberately
published on its own public host; behind TLS use `https://` there
(the runtime client will connect using `wss://`).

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
- Data: PostgreSQL lives in the persistent `flowboard-postgres` volume and
  attachments in `flowboard-uploads`. Back up both before removing volumes or
  changing database versions; a database dump alone does not contain file
  bytes.

Check the running services and endpoints:

```sh
docker compose --env-file deploy/.env -f deploy/docker-compose.prod.yml ps
curl -fsS https://flowboard.example.com/api/health
curl -fsS https://flowboard.example.com/api/runtime-config
```

The runtime-config response contains only the optional public
WebSocket API address (empty for same-origin realtime), not
credentials. Sign in with the configured demo account, load the seeded board,
and confirm that the live indicator connects. A successful `/api/health`
request verifies the same-origin API proxy and the API behind
it.

## Backup, upgrade, and rollback

Migrations run automatically on API startup and are one-way: one
migration drops the legacy `cards.labels` JSON column, so **pinning the
previous image tag is not a rollback** — the old code would run against a
schema it does not understand. Always back up before upgrading:

```sh
docker compose --env-file deploy/.env -f deploy/docker-compose.prod.yml \
  exec -T postgres pg_dump -U flowboard -d flowboard -Fc \
  > flowboard-backup-$(date +%F-%H%M).dump
# Attachments are files, not rows: archive the uploads volume too.
docker compose --env-file deploy/.env -f deploy/docker-compose.prod.yml \
  exec -T api tar czf - -C /data uploads \
  > flowboard-uploads-$(date +%F-%H%M).tar.gz
```

Treat both files as sensitive: the dump contains password hashes,
session records and webhook signing secrets. `scripts/backup.sh`
and `scripts/restore.sh` wrap `pg_dump`/`pg_restore` with a
verification pass for hosts that reach PostgreSQL directly.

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

Data created after the backup is lost in a restore; restore the
uploads archive into the `flowboard-uploads` volume alongside the
database. Container logs are
available with `docker compose ... logs -f web api` and rotate automatically
(10 MB, 3 files per service).

The root `docker-compose.yml` is not this stack: it is the local
development stack with known credentials, the demo seed and
only the web port LAN-reachable (API, PostgreSQL and Redis on
loopback only; realtime is proxied same-origin by the web tier).
Never expose it to the internet, and never set
`ALLOW_LOCAL_ORIGINS=true` on an internet deployment.
