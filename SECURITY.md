# Security Policy

## Supported versions

Only the latest stable release receives security fixes.

## Reporting a vulnerability

Please do not open a public issue for security problems. Use GitHub's
private vulnerability reporting for this repository
(**Security -> Report a vulnerability**) so the report stays private
until a fix is published.

Include what you found, how to reproduce it, and the impact you
believe it has. You should get an acknowledgement within a few days.

## Security model

These are the controls the product applies today; they reduce risk,
they do not make any deployment invulnerable.

- **Accounts and sessions.** Passwords are hashed with Argon2.
  Access cookies live 15 minutes; refresh sessions live 30 days,
  rotate on use, and are revocable server-side. Access tokens are
  bound to their refresh session, so logout, rotation and password
  change kill captured access tokens immediately instead of at
  expiry. Cookies are `HttpOnly` and `SameSite=Lax`, and `Secure`
  on HTTPS (and on public hosts in production); only a plain-HTTP
  local-network stack drops `Secure`, because the browser would
  otherwise never store the cookie.
- **Board isolation.** Owner / editor / viewer permissions are
  checked by the API on every board read, mutation and socket join,
  and nested resources (cards, comments, attachments, links) are
  scoped to the board in the path. Knowing an id from another board
  grants nothing: non-members get `403`, unknown nested resources
  `404`. The UI only mirrors these checks.
- **Ephemeral demo sandboxes.** The canonical demo account
  (`demo@flowboard.dev`) owns the seeded Sprint board and is never
  signed into: **Try the live demo** (or the published demo
  credential) mints a throwaway user with a transactional clone of
  the canonical board. Content inside the sandbox is free — create,
  edit and delete boards (including the clone), cards, comments,
  columns, labels and templates, and export it — while identity and
  persistent access stay blocked with `403`: profile, password,
  preferences, API tokens, webhooks, invitations, membership changes
  and ownership transfer. Signing out deletes the sandbox whole
  (boards, activity, notifications, jobs, attachment files, sessions);
  abandoned sandboxes expire after 2 hours without activity
  (8 hours at most) and are reaped by the
  hourly retention job, and expired sessions stop authenticating
  immediately. Sandboxes are capped at 10 boards and 500 cards and
  creation is rate-limited per IP. The demo email and sandbox
  addresses are reserved and cannot be registered or invited, the
  canonical board cannot be deleted, and no registered account can
  open the canonical board or any sandbox.
- **Browser protections.** The web app sends a Content Security
  Policy (`default-src 'self'`, no framing, no plugins),
  `X-Content-Type-Options: nosniff`, a restrictive
  `Referrer-Policy`, `X-Frame-Options: DENY` and a
  `Permissions-Policy` disabling camera, microphone and geolocation.
  HSTS is opt-in with `FLOWBOARD_ENABLE_HSTS=true` on the web
  service and belongs only on HTTPS deployments. Cookie-authenticated
  mutations reject origins outside the exact `WEB_ORIGIN` allowlist
  (and `Sec-Fetch-Site: cross-site`); CORS uses the same allowlist.
  LAN/Tailscale origins are accepted only in development or with
  `ALLOW_LOCAL_ORIGINS=true`, which must never be set on an internet
  deployment.
- **Attachments.** Uploads require editor or owner, accept only an
  allowlist of types (PNG/JPEG/GIF/WebP images, PDF, plain
  text/CSV/Markdown, ZIP and Office documents), verify the file
  bytes match the declared type, and enforce a per-file size limit
  and a per-board quota (10 MB and 100 MB by default). Downloads
  require board membership and are served as
  `Content-Disposition: attachment` with `nosniff`. Files live on a
  local volume; there is no antivirus scanning and no object
  storage, so operators own scanning and backing up that volume.
  Uploads are disabled while the demo seed mode is on
  (`RUN_SEED=true`) and can be turned off with
  `ATTACHMENTS_ENABLED=false`.
- **Import and export.** Board export (JSON, ZIP, CSV) requires
  editor or owner; CSV cells are guarded against spreadsheet
  formula injection. Import validates size and counts, runs
  transactionally, and is rate-limited per user.
- **Webhooks.** Only the board owner manages webhooks. Deliveries
  are signed with HMAC-SHA256 (`x-flowboard-signature: sha256=...`),
  go only to public HTTPS addresses, pin the connection to the
  validated DNS answer so rebinding cannot redirect it to a private
  address, never follow redirects, and retry through the job queue.
  The signing secret is stored in the database (it must be readable
  to sign), so database access implies webhook-secret access;
  protect backups accordingly.
- **API tokens.** Personal tokens for `/api/v1` carry `read` and/or
  `write` scopes, are shown once, stored hashed, revocable, capped
  at 10 active tokens per user, and rate-limited per token. An
  expiry of up to 365 days can be chosen at creation; a token
  created without one does not expire until revoked.
- **Rate limits.** A global per-IP ceiling (600 requests/minute by
  default, `RATE_LIMIT_MAX`) plus stricter limits on credential
  endpoints, refresh, invitations, comments, board creation and
  imports. The HTTP and per-token limiters keep counters in memory,
  so limits are per API instance; the database-backed limits
  (comments, board creation) are shared.
- **Production configuration.** The API refuses to start with
  missing, short (under 32 characters), placeholder or identical
  `JWT_SECRET` / `REFRESH_TOKEN_SECRET` values. Production runs
  behind an HTTPS reverse proxy with the Compose ports bound to
  loopback by default; see [DEPLOY-DOCKER.md](DEPLOY-DOCKER.md).

## Known limits

- Registration does not verify email ownership, and there is no
  password-reset flow; invitation links are bound to the invited
  email and expire in seven days.
- There is no two-factor authentication, SSO/OIDC or instance-admin
  console.
- Attachments are not virus-scanned, and rate-limit counters are
  not shared across API instances (see above).

## Scope notes

- Demo sandboxes are intentionally disposable; actions taken inside
  your own sandbox are not, by themselves, a vulnerability. Escaping
  a sandbox into the canonical board or another account, changing
  demo identity or settings, or creating persistent access (tokens,
  webhooks, invitations) as a demo session is.
- Findings that require an already-compromised host, database or
  reverse proxy are out of scope, as are reports against the local
  development Compose stack with its known credentials.
- Production deployments must use distinct signing secrets of at
  least 32 characters; the API refuses to start otherwise.
