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
  rotate on use, and are revocable server-side. Presenting an
  already-rotated refresh token is treated as theft and revokes
  every session of the account. Logout requires a valid access
  or refresh credential — an anonymous call changes nothing.
  Access tokens are bound to their refresh session, so logout,
  rotation and password change kill captured access tokens
  immediately instead of at expiry. Passwords need at least 10
  characters at registration and at change; Argon2 work runs
  through a bounded semaphore so credential floods queue briefly
  and then get `429` instead of exhausting the process. Live
  realtime sockets carry their session and are revalidated on
  every heartbeat (session alive, still a member, sandbox not
  expired) and capped per user and per board, so revocation
  closes them within seconds. Cookies are `HttpOnly` and `SameSite=Lax`, and `Secure`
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
  immediately. Sandboxes are capped at 10 boards and 500 cards —
  the card cap is enforced on creation, template application and
  import alike — and creation is rate-limited per client IP,
  shared with demo login. Demo entry is gated by demo mode:
  with `DEMO_MODE=false` (and no seed run) both the demo-session
  endpoint and demo login refuse with `503`, even if a canonical
  account exists. Demo and showcase identities stay restricted
  by address even if the flag is off (no attachments, capped
  templates, no digest mail). The whole `flowboard.dev` domain
  is reserved: demo, sandbox and showcase addresses cannot be
  registered or invited, the canonical board cannot be deleted,
  and no registered account can open the canonical board or any
  sandbox.
- **Email verification and password reset.** Accounts, password
  hashes and sessions live in Flowboard's API and PostgreSQL; SMTP
  is only the messenger that delivers links and never holds
  accounts or passwords. With operator SMTP
  configured outside demo mode (`AUTH_EMAIL_MODE=auto`, or `required`
  to fail startup when mail is unusable), new accounts stay pending
  with no session or workspace until the emailed activation link sets
  their password. Existing unverified accounts keep their boards but
  must verify before accepting invitations or creating invitations,
  API tokens or webhooks. Verification and reset tokens are
  single-use, purpose-bound and stored hashed; links carry the token
  in the URL fragment and opening a link never consumes it. Reset
  marks the address verified and revokes every session and API token.
  Registration, resend and forgot-password answers are generic so
  they do not enumerate accounts. Without SMTP, or with
  `AUTH_EMAIL_MODE=off`, verification and reset are unavailable and
  the interface says so; invitation acceptance then keeps the
  pre-verification trust model described under Known limits.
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
  (`RUN_SEED=true`), for demo accounts regardless of the flag,
  and can be turned off with `ATTACHMENTS_ENABLED=false`.
  Downloads also carry `Content-Security-Policy: default-src
'none'; sandbox`. Permanently deleting a card, column or board
  removes its attachment files, and the retention job sweeps
  orphaned files older than a day from the uploads directory.
- **Import and export.** Board export (JSON, ZIP, CSV) requires
  editor or owner; CSV cells are guarded against spreadsheet
  formula injection. Exports are bounded (10,000 active cards /
  50,000 comments for JSON and CSV, 500 files / 100 MB for ZIP)
  and refuse with a clear `413` instead of streaming unbounded
  data; listings (templates, archived items, My tasks) are
  capped the same way. Import validates size and counts, runs
  transactionally, is rate-limited per user, validates imported
  automations with the real schema (unknown actions are dropped,
  never reinterpreted, and `enabled` is respected), and restores
  comments, dates and links against the cards it actually
  created.
- **Webhooks.** Only the board owner manages webhooks. Deliveries
  carry `x-flowboard-timestamp` and a unique
  `x-flowboard-delivery` id, and are signed with HMAC-SHA256
  over `<timestamp>.<raw body>`
  (`x-flowboard-signature: sha256=...`); receivers should reject
  timestamps older than five minutes and deduplicate on the
  delivery id. Deliveries go only to public HTTPS addresses,
  pin the connection to the validated DNS answer so rebinding
  cannot redirect it to a private address, never follow
  redirects, and retry through the job queue. URL validation
  answers one generic error for every rejection, so it cannot
  be used as a DNS oracle. Leaving a board, being removed, or
  handing ownership over disables the departing person's
  webhooks; automations and card buttons likewise stop when
  their creator stops being an editor. The signing secret is
  stored in the database (it must be readable to sign), so
  database access implies webhook-secret access; protect
  backups accordingly.
- **API tokens.** Personal tokens for `/api/v1` carry `read` and/or
  `write` scopes, are shown once, stored hashed, revocable, capped
  at 10 active tokens per user, and rate-limited per token. An
  expiry is chosen at creation — 90 days by default, up to 365 —
  and changing the account password revokes every token. Tokens
  created before the default existed keep their stored expiry
  (possibly none) until revoked or the password changes.
- **Rate limits and the client-IP trust chain.** A global
  per-client ceiling (600 requests/minute by default,
  `RATE_LIMIT_MAX`) plus stricter limits on credential
  endpoints, refresh, demo entry, invitation acceptance,
  invitations per sender, comments, board creation and imports.
  Browsers only ever talk to the web tier, which overwrites any
  client-supplied forwarding headers with the real socket
  address and vouches it to the API in an internal header. The
  API honours that header only from a private/loopback peer
  (the web tier by construction), and honours
  `X-Forwarded-For` only with `TRUST_PROXY=true` and only the
  entry its trusted proxy appended — a direct caller spoofing
  either header is bucketed by its own address. Behind a
  production reverse proxy, set `TRUST_PROXY=true` so the web
  tier reads the entry that proxy appended; never publish the
  API port to untrusted networks, because private peers are
  trusted to vouch. Generous structural caps (columns, labels,
  links, dependencies, card buttons, members per board) bound
  amplification. The HTTP and per-token limiters keep counters
  in memory, so limits are per API instance; the
  database-backed limits (comments, board creation) are shared.
- **Production configuration.** The API refuses to start with
  missing, short (under 32 characters), placeholder or identical
  `JWT_SECRET` / `REFRESH_TOKEN_SECRET` values. Production runs
  behind an HTTPS reverse proxy with the Compose ports bound to
  loopback by default; see [DEPLOY-DOCKER.md](DEPLOY-DOCKER.md).

## Known limits

These are deliberate product decisions, recorded with their
severity so operators can judge them; each needs an explicit
product decision before it changes.

- **Instances without email keep the pre-verification trust model
  (medium when invitations are used).** Without SMTP, or with
  `AUTH_EMAIL_MODE=off`, email ownership is not verified and there
  is no password reset. Invitation links are bound to the invited
  email and expire in seven days, but an attacker who registers an
  address they do not own first can accept invitations later sent
  to that address (pre-hijacking). Configure SMTP with
  `AUTH_EMAIL_MODE=required` for instances that invite by email
  (step by step in
  [DEPLOY-DOCKER.md](DEPLOY-DOCKER.md#email-verification-and-password-reset)),
  or confirm acceptance out of band.
- **No two-factor authentication or SSO/OIDC (medium).** There
  is also no instance-admin console.
- **CSP still allows inline styles/scripts where the framework
  needs them (low).** A nonce-based policy would require
  per-request dynamic rendering of every page; the current
  policy still denies framing, plugins and foreign origins.
- **Webhook secrets are readable in the database (low).**
  Encrypting them at rest needs a key-management decision;
  today database or backup access implies webhook-secret
  access (see above).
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
