# Phase 4: release and demo hardening

The last phase before the release tag: no new product surface, just
making what exists safe to ship and honest about what remains. All of
it landed on one local branch (`phase-4/release-hardening`) in
separate, reviewable commits; the tag, version bump and image
publication stay manual decisions (see [RELEASE.md](../RELEASE.md)).

## Vulnerabilities and dependencies

GitHub reported 5 Dependabot alerts on `main` (1 critical, 2 high,
1 moderate, 1 low). Local evidence at the start of the phase
(`npm audit`, Node 24): **6 findings — 1 critical, 4 moderate, 1 low**
(2 of them reachable from production dependencies). After the phase:
**0 vulnerabilities**, production and development alike.

- Updated within semver ranges: Next 16.5.3, React 19.3.1, Fastify
  5.12.10, `@fastify/*` patches, lucide-react 1.96, Playwright 1.66.1,
  TypeScript-ESLint, pg, tsx, Prettier; argon2 0.43 → 0.45 (hash/verify
  verified, existing hashes keep working).
- The critical `cross-spawn` and low `minimatch` findings cleared via
  those updates. `eslint-config-next` left the web **runtime**
  dependencies (it is lint tooling) and the unused root copy was
  dropped, so production images no longer carry it.
- The 4 moderate findings were one dev-only chain
  (drizzle-kit → @esbuild-kit → esbuild ≤ 0.24.2, GHSA-67mh-4wv8-2f99).
  npm's only offered fix was a breaking downgrade to drizzle-kit
  0.18.1; instead an npm `overrides` entry pins that nested esbuild to
  the patched 0.25.12 drizzle-kit already ships. `drizzle-kit check`
  and `generate` verified working with the override.
- Deliberately **not** taken (majors, for a future phase, none of them
  security-driven): ESLint 10, Vitest 5, TypeScript 7,
  `@fastify/rate-limit` 11, Fontsource 6, `@types/node` 26.
- Base images pinned by **digest** (tag kept for readability):
  `node:24.24.0-alpine3.24`, `postgres:17.12-alpine3.24`,
  `redis:7.4.5-alpine` (was the floating `redis:7-alpine`).
  Dependabot now watches `apps/api`, `apps/web` and `deploy/`.
- GitHub Actions stay pinned by full SHA; bumped checkout v6.1.0,
  setup-node v6.5.0, Trivy v0.36.0 (SHAs taken from the Dependabot
  branches). The publish workflow no longer emits a floating `latest`
  tag (`flavor: latest=false`), matching the deployment docs.

## Production Compose

- Images pinned through `FLOWBOARD_VERSION` with a safe default (the
  last published release); no floating tags in production.
- Healthchecks on every service; memory/PID limits, read-only root
  filesystems, dropped capabilities, no-new-privileges (already
  present) plus **log rotation** (`json-file`, 10 MB × 3) so a
  long-lived demo cannot fill the host disk.
- `TRUST_PROXY` and `LOG_LEVEL` were read by the code but never passed
  through the production Compose file — fixed, with `.env.example`
  entries. Both example files were reconciled against every variable
  the code actually reads, in both directions.

## QA tour: bugs found and fixed

A full pass over auth/session, realtime with two clients, drag
(keyboard/mouse/touch), filters/search, comments/mentions,
checklist + automation both ways, archive/trash, templates, activity,
mobile/dark, empty and error states. The known residuals were fixed
rather than documented away:

1. **Session expiry mid-work** left a dead board failing every action.
   The client now returns to sign-in with an explanation when the
   refresh token cannot heal a 401 (network failures never sign out).
2. **Captured access token valid 15 min after logout.** Access tokens
   now carry their refresh-session id and every authenticated request
   verifies the session is alive; logout and rotation revoke access
   immediately. Regression test included.
3. **Drawer focus trap incomplete** (activity; same bug in archived
   items and automations): Tab escaped into the board behind an
   `aria-modal` drawer. A shared trap cycles focus inside and restores
   it to the opener.
4. **Mobile drag fought touch-scroll** (`touch-none` + distance
   sensor). Mouse keeps distance activation; touch drags on a
   long-press and swipes scroll.
5. **Comments had no pagination** — a long conversation fetched and
   rendered everything. Now cursor-paginated (newest 50, load
   earlier, exact total), mirroring activity. Regression test included.
6. **Seed dates only refreshed on restart.** With `RUN_SEED=true` the
   demo seed now also refreshes every six hours (advisory-locked,
   demo-account-only, visitor content preserved).

## Honest residuals

- **Access-token session check costs one indexed DB lookup per
  authenticated request.** Accepted: every board request already hits
  the database for membership, and immediate revocation is worth it.
- **Comment count in an open dialog** relies on the fetched page total
  plus realtime event counts; a comment created by a teammate while
  the dialog is open updates the card face via the realtime count, and
  the dialog list merges the live comment in.
- **No notifications for mentions** (by Phase 3b decision), no comment
  threads/reactions/attachments, one checklist per card — product
  scope, not defects.
- **Major dependency upgrades** listed above are deferred; none carry
  known vulnerabilities at the pinned versions.
- **Redis has no password** in the Compose profile; it is internal-only
  with no published port. Documented in DEPLOY-DOCKER for anyone
  exposing it further.
- **The demo board is shared and public by design**; the seed restores
  canonical content on its refresh cycle, which can resurrect a
  canonical card a visitor archived/deleted within six hours. That is
  the showcase staying pristine, and visitor-created content is never
  touched.

## Branch protection proposal (not applied)

For the maintainer to review and apply in GitHub settings — nothing
here was changed programmatically:

- Protect `main`: require a pull request before merging, require
  status checks **CI** (`check`) and **Docker build check** to pass,
  require branches to be up to date before merging.
- Allow **squash merging only** (disable merge commits and rebase
  merging); auto-delete head branches after merge.
- Block force pushes and branch deletion on `main`.
- Require conversation resolution before merging; approvals optional
  for a solo maintainer (0 required, but PRs still gate on checks).
- Optionally protect `v*` tags so only the maintainer can create the
  release tags that publish GHCR images.
