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
  <img alt="Flowboard deployment: pinned GHCR web and API images behind an HTTPS reverse proxy, the only public door; web and API containers bind loopback by default, PostgreSQL and uploads live on named volumes, Redis is an optional profile for scaling, and an optional operator SMTP relay receives outbound mail jobs from the API." src="docs/assets/deployment-light.svg">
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

| Variable                                            | Purpose                                                                                                                                                                                                            |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `FLOWBOARD_VERSION`                                 | Shared API/web image tag; defaults to `v2.1.0`.                                                                                                                                                                    |
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` | PostgreSQL account and database; database data persists in a named volume.                                                                                                                                         |
| `JWT_SECRET`, `REFRESH_TOKEN_SECRET`                | Independent API signing keys.                                                                                                                                                                                      |
| `WEB_ORIGIN`                                        | Exact public web origin including scheme, with no trailing slash; used for CORS and WebSocket origin checks.                                                                                                       |
| `API_ORIGIN`                                        | Container-internal API address used by the web server-side `/api/*` proxy; normally `http://api:4000`.                                                                                                             |
| `WS_PUBLIC_URL`                                     | Optional. Empty (default) = same-origin realtime through the web tier. Set only when the API is deliberately published on its own public host.                                                                     |
| `DEMO_PASSWORD`                                     | Seeded demo account password.                                                                                                                                                                                      |
| `RUN_SEED`                                          | `true` (default) runs the demo seed; set `false` to disable it.                                                                                                                                                    |
| `REDIS_URL`                                         | Optional multi-instance realtime. Empty (default) = in-memory, correct for one API instance. Set `redis://redis:6379` with the `redis` profile to scale.                                                           |
| `REDIS_REQUIRED`                                    | `true` fails startup/readiness without Redis; default `false` degrades to in-memory with a loud log.                                                                                                               |
| `BIND_ADDRESS`                                      | Host address for web and API ports; defaults to loopback `127.0.0.1` so the reverse proxy can publish them.                                                                                                        |
| `TRUST_PROXY`                                       | `true` only behind a trusted reverse proxy that appends `X-Forwarded-For`; the web tier then vouches the real client IP to the API for rate limits. Default `false`.                                               |
| `LOG_LEVEL`                                         | API log verbosity (`trace`…`fatal`); default `info`. Container logs rotate at 10 MB × 3 files.                                                                                                                     |
| `WEB_PORT`, `API_PORT`                              | Host ports published for web and the API/WebSocket upstream; default to `3000` and `4000`.                                                                                                                         |
| `FLOWBOARD_ENABLE_HSTS`                             | `true` on the web service sends HSTS. Enable only once the public origin is HTTPS for good; never on a plain-HTTP stack. Default off.                                                                              |
| `APP_PUBLIC_URL`                                    | Canonical public origin for links sent by email. Explicit HTTPS is required in production when auth email is enabled; otherwise it falls back to the first `WEB_ORIGIN` entry.                                     |
| `ATTACHMENTS_ENABLED`                               | `false` disables file uploads. Default `true`, but uploads are also disabled while `RUN_SEED=true`.                                                                                                                |
| `ATTACHMENT_MAX_BYTES`                              | Per-file upload limit; default 10485760 (10 MB).                                                                                                                                                                   |
| `ATTACHMENT_QUOTA_BYTES_PER_BOARD`                  | Per-board attachment quota; default 104857600 (100 MB).                                                                                                                                                            |
| `WEBHOOKS_ENABLED`                                  | `false` disables board webhooks instance-wide. Default `true`.                                                                                                                                                     |
| `METRICS_ENABLED`                                   | `true` exposes Prometheus `/metrics` on the API. Default `false`; there is no outbound telemetry.                                                                                                                  |
| `RATE_LIMIT_MAX`                                    | Global per-IP request ceiling per minute; default `600`. Counters are in memory, per API instance.                                                                                                                 |
| `SMTP_URL`, `MAIL_FROM`, `SMTP_CA_FILE`             | Optional outbound mail for invitations, verification, reset and the notification digest. Empty `SMTP_URL` = no email; credentials only travel over TLS. See [email setup](#email-verification-and-password-reset). |
| `AUTH_EMAIL_MODE`                                   | `auto` (default) enables verification/reset with SMTP outside demo mode; `required` fails startup if auth email is unusable; `off` disables verification/reset only.                                               |
| `SMTP_ALLOW_PLAINTEXT`                              | `true` only for a trusted local relay without credentials (for example Mailpit); never for a real provider. Default `false`.                                                                                       |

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

## Email verification and password reset

Flowboard owns the accounts. User records, Argon2 password hashes,
sessions, boards and permissions live in the Flowboard API and
PostgreSQL. SMTP does not create, store or authenticate Flowboard
accounts and never receives a user's Flowboard password: the relay is
only the messenger that delivers a single-use link proving the
recipient controls that inbox. Mailpit, used in the local quickstart,
is only a fake inbox that captures those messages on your machine.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/auth-email-flow-dark.svg">
  <img alt="Auth email flow: the user registers or asks for a reset in the web app; the Flowboard API owns the account and queues an encrypted mail job in PostgreSQL, where password and token hashes live; the optional SMTP relay only delivers the link to the user's inbox; opening it returns to the web app, which submits the token to the API with an explicit POST." src="docs/assets/auth-email-flow-light.svg">
</picture>

### 1. Choose a mode

| Setup                                                           | Result                                                                                                                                                                                                                                                                                                       |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| No SMTP (`SMTP_URL` empty)                                      | Flowboard works, but verification and password reset are unavailable and the UI says so. Invitation links are still returned to the board owner to share manually; no digest is sent. Email ownership is not proven, so the pre-verification trust model in [SECURITY.md](SECURITY.md#known-limits) applies. |
| `AUTH_EMAIL_MODE=auto` (default) with SMTP and `RUN_SEED=false` | Verification and reset turn on. In production the API also requires an explicit HTTPS `APP_PUBLIC_URL` and a valid non-localhost `MAIL_FROM`, and refuses to start without them.                                                                                                                             |
| `AUTH_EMAIL_MODE=required` with SMTP and `RUN_SEED=false`       | Recommended for real accounts and email invitations. Same behaviour as enabled `auto`, plus startup fails if demo mode is on or `SMTP_URL` is missing, instead of silently running without auth email.                                                                                                       |
| `AUTH_EMAIL_MODE=off` with SMTP                                 | SMTP can still send invitations and the digest to already-verified accounts, but verification and reset stay disabled.                                                                                                                                                                                       |
| Demo mode (`RUN_SEED=true`)                                     | All mail is suppressed and verification/reset are unavailable, even if SMTP variables are set. `AUTH_EMAIL_MODE=required` refuses to start in demo mode. For real verified accounts set `RUN_SEED=false`.                                                                                                    |

`required` validates configuration, not deliverability: it cannot
prove the relay is reachable, the credentials are accepted, or DNS
is correct. The test checklist below is part of the setup.

With auth email enabled, a new account stays pending — no session,
workspace or board — until the activation link sets its password.
Accounts that predate the feature keep signing in and keep their
boards, but must verify before accepting or sending invitations or
creating API tokens or webhooks. Demo and sandbox identities never
receive mail.

### 2. Prepare the domain, sender and relay

You need:

- a public HTTPS origin for Flowboard, for example
  `https://flowboard.example.com`, already working through the
  reverse proxy;
- a domain you control for the sender address, for example
  `no-reply@example.com` or a dedicated subdomain such as
  `no-reply@mail.example.com`;
- an SMTP provider or relay you operate, with its host, port,
  username and password (an app password or API key where the
  provider issues one). Flowboard sends outbound mail only; it does
  not read a mailbox, so no IMAP/POP account is involved.

Publish the DNS records your provider gives you for that sending
domain — the exact values come from the provider, never invent them:

- **SPF** authorizes the provider to send for the domain. Keep a
  single SPF TXT record and merge providers into it instead of
  publishing several.
- **DKIM** signs each message; publish the selector record
  (usually a CNAME or TXT) exactly as issued.
- **DMARC** at `_dmarc` ties SPF/DKIM to the visible `MAIL_FROM`
  domain. Start with a monitoring policy (`p=none` with a report
  address you read), then tighten to `quarantine` or `reject` once
  legitimate mail passes aligned SPF or DKIM.

Alignment is the point: the domain in `MAIL_FROM` must be the domain
(or a subdomain of it) that SPF and DKIM authenticate. A sender on a
domain you do not control, or `no-reply@localhost`, will fail
authentication or land in spam. If you run your own relay, its
reverse DNS (PTR) and bounce/complaint handling are also yours;
with a provider, use its dashboard for bounces and suppressions.

### 3. Configure `deploy/.env`

Set these values in `deploy/.env` (keep the file out of git and
readable only by the operator; `SMTP_URL` contains a secret):

```sh
RUN_SEED=false
WEB_ORIGIN=https://flowboard.example.com
APP_PUBLIC_URL=https://flowboard.example.com
AUTH_EMAIL_MODE=required
MAIL_FROM=Flowboard <no-reply@example.com>
# Pick ONE of the two SMTP_URL forms:
SMTP_URL=smtps://USERNAME:PASSWORD@smtp.example.com:465
# SMTP_URL=smtp://USERNAME:PASSWORD@smtp.example.com:587
SMTP_ALLOW_PLAINTEXT=false
SMTP_CA_FILE=
```

- `WEB_ORIGIN` and `APP_PUBLIC_URL` are normally the same exact
  public origin: scheme and host, no trailing slash, no path.
  `APP_PUBLIC_URL` is the only origin used to build links that leave
  the browser — never the request `Host` header — so emailed links
  are only as correct as this value.
- `smtps://` (usually port 465) is implicit TLS from the first byte.
  `smtp://` (usually port 587) must advertise STARTTLS and upgrades
  before anything sensitive is sent; if STARTTLS is missing, the
  send aborts. Do not swap the schemes between ports. Credentials
  are only ever sent over TLS, with certificate verification and a
  TLS 1.2 floor.
- URL-encode the username and password inside `SMTP_URL` when they
  contain reserved characters: `@` becomes `%40`, `:` becomes
  `%3A`, `/` becomes `%2F`, `#` becomes `%23`, `%` becomes `%25`.
  An unencoded `@` in the password is the classic cause of a relay
  rejecting otherwise correct credentials.
- `MAIL_FROM` must be a valid, non-localhost address on the domain
  authenticated in step 2.
- `SMTP_ALLOW_PLAINTEXT=true` is only for a trusted local relay
  without credentials, such as Mailpit in the local quickstart. It
  cannot be combined with SMTP credentials and must never point at
  a real provider or cross an untrusted network.
- `SMTP_CA_FILE` is only for a relay chaining to a private CA;
  public providers need nothing. Mount the PEM bundle (certificates
  only, never a private key) read-only into the API container and
  point the variable at the in-container path, for example with an
  override file `deploy/docker-compose.smtp-ca.yml`:

  ```yaml
  services:
    api:
      volumes:
        - ./smtp-ca.pem:/run/secrets/smtp-ca.pem:ro
  ```

  ```sh
  # deploy/.env: SMTP_CA_FILE=/run/secrets/smtp-ca.pem
  docker compose --env-file deploy/.env \
    -f deploy/docker-compose.prod.yml \
    -f deploy/docker-compose.smtp-ca.yml up -d --wait api
  ```

  An unreadable or invalid bundle fails startup rather than the
  first send.

### 4. Recreate the API and check the mode

Environment changes need the API container recreated (no rebuild):

```sh
docker compose --env-file deploy/.env -f deploy/docker-compose.prod.yml up -d --wait api
docker compose --env-file deploy/.env -f deploy/docker-compose.prod.yml ps
curl -fsS https://flowboard.example.com/api/health
curl -fsS https://flowboard.example.com/api/auth/capabilities
```

With auth email enabled, the last command answers exactly:

```json
{
  "authEmailEnabled": true,
  "emailVerification": "required",
  "passwordReset": true
}
```

`{"authEmailEnabled":false,"emailVerification":"unavailable","passwordReset":false}`
means the running API still sees demo mode, no `SMTP_URL`, or
`AUTH_EMAIL_MODE=off` — check `deploy/.env` and that the container
was recreated. Capabilities prove the configured mode only; they do
not prove a message can be delivered.

### 5. Test the whole flow

Use real inboxes you control, ideally on two different providers:

- [ ] Register a new address: the answer is a generic "check your
      email", the activation message arrives from `MAIL_FROM`, and
      the link opens `APP_PUBLIC_URL` (not `localhost` or an
      internal host). Creating the password there activates the
      account, its workspace and first board; sign in with it.
- [ ] Sign out and use **Forgot your password?**: the reset message
      arrives, the new password works, the old one does not, and
      other sessions are signed out. A "password changed" notice
      follows, without a link.
- [ ] Invite a second address to a board: the invitation arrives,
      and accepting it requires the invited, verified account.
- [ ] If the instance has accounts from before auth email: sign in
      with one, follow the verification banner (or Settings resend),
      and confirm invitations and API-token creation work only
      after verifying.
- [ ] Open the message headers (or the provider's test tool) and
      confirm SPF, DKIM and DMARC pass for the `MAIL_FROM` domain,
      and that the message is not in spam.

### How the links stay safe

- Tokens are 32 random bytes, purpose-bound (activation/verification
  versus reset), stored only as hashes in PostgreSQL, and single-use.
  Activation and verification links live 24 hours; reset links live
  60 minutes. Requesting a new link invalidates the previous one,
  with a 60-second resend cooldown and at most 5 messages per
  account, purpose and day.
- The token rides in the URL fragment (`#token=...`), so it is not
  sent to servers or written to access logs. Opening a link never
  consumes it — mail scanners cannot burn it — the page removes the
  fragment and submits the token only on the explicit form POST.
- The queued `mail.send` payload is encrypted, and the worker checks
  the token is still live, unconsumed and bound to that recipient
  before sending, so stale or replaced links are never mailed.
  Transient SMTP failures retry with backoff through the job queue.
- Registration, resend and forgot-password answers are generic, so
  they do not reveal whether an account exists. A reset marks the
  address verified, revokes every session and API token, and never
  signs the user in automatically. Flowboard never emails a
  password, and no legitimate message asks for one.

### Troubleshooting

| Symptom                                              | Check                                                                                                                                                                                                                                                                                                                               |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API refuses to start with `AUTH_EMAIL_MODE=required` | The log names the cause: demo mode still on (`RUN_SEED=true`), `SMTP_URL` empty, `APP_PUBLIC_URL` missing or not explicit HTTPS in production, or `MAIL_FROM` invalid/localhost. Fix `deploy/.env` and recreate the API.                                                                                                            |
| Capabilities say `unavailable`                       | The running container predates your edit, or it sees demo mode / empty `SMTP_URL` / `AUTH_EMAIL_MODE=off`. Recreate `api` as in step 4; editing the file alone changes nothing.                                                                                                                                                     |
| No message arrives                                   | Check spam first, then the provider dashboard for bounces/suppressions, then API logs for SMTP errors. Confirm outbound traffic to the relay port is allowed from the host, the credentials are URL-encoded, and `RUN_SEED=false`. A generic UI answer is expected even for unknown addresses, so test with an address you control. |
| Message arrives but lands in spam                    | SPF/DKIM/DMARC missing or not aligned with the `MAIL_FROM` domain, a brand-new sending domain, or provider reputation. Verify the headers pass, keep the sender domain consistent, and follow the provider's warm-up guidance.                                                                                                      |
| Link opens `localhost` or the wrong host             | `APP_PUBLIC_URL` is wrong or stale. Fix it, recreate the API, and request a fresh link — already-sent mail keeps the old origin. On a phone, a `localhost` link can never work; the public HTTPS origin must be reachable from the phone.                                                                                           |
| Link says expired or already used                    | Activation/verification links live 24 hours, reset links 60 minutes, each works once, and only the newest link for that purpose is live. Request a new one; if nothing arrives, wait out the 60-second cooldown (max 5 per account, purpose and day) and check spam before retrying.                                                |
| TLS, certificate or AUTH errors in the log           | Match scheme to port (`smtps://` 465 implicit TLS, `smtp://` 587 STARTTLS), confirm the relay hostname matches its certificate, and re-check URL-encoding of credentials. For a private CA, confirm the read-only mount and `SMTP_CA_FILE` path inside the container. Plaintext with credentials is refused by design.              |
| Invitations work but reset does not                  | That is `AUTH_EMAIL_MODE=off`, or SMTP configured while demo mode suppresses auth email. Set `required` (or `auto`) with `RUN_SEED=false` and recreate the API.                                                                                                                                                                     |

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
