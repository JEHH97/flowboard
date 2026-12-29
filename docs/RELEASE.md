# Release procedure and host checklist

This is the written procedure for cutting a Flowboard release and for
the demo host upgrading to it. Nothing here runs automatically: the
maintainer decides the version, tags, and only then do images publish.

## Choosing the version

Versions follow Semantic Versioning. Bump the major version when a
release carries a breaking surface, for example:

- one-way database migrations, where rollback requires restoring a
  backup rather than pinning the previous image;
- an API contract change that older clients cannot consume;
- access tokens or sessions being invalidated by a security change.

Minor releases add features compatibly; patch releases fix defects.
The current release is recorded in [CHANGELOG.md](../CHANGELOG.md).

## Cutting the release (maintainer)

1. Merge the release branch into `main` (squash) with CI and the Docker
   build check green. Confirm `npm audit` reports 0 vulnerabilities.
2. Bump the version in all four `package.json` files (root, `apps/api`,
   `apps/web`, `packages/shared`) plus the `@flowboard/shared`
   dependency pins in `apps/api` and `apps/web`, and refresh
   `package-lock.json` (`npm install --package-lock-only`). This bump
   happens **only** at release time, never during feature work.
3. Move the `Unreleased` section of [CHANGELOG.md](../CHANGELOG.md)
   under the new version heading with the release date.
4. Update the `FLOWBOARD_VERSION` default in
   `deploy/docker-compose.prod.yml` and `deploy/.env.example` to the
   new tag, so a fresh checkout deploys the current release.
5. Commit as `chore(release): vX.Y.Z`, push `main`, wait for CI green.
6. Tag and push the tag — this is what publishes images:

   ```sh
   git tag -a vX.Y.Z -m "Flowboard vX.Y.Z"
   git push origin vX.Y.Z
   ```

   The publish workflow builds both images, blocks on fixable CRITICAL
   Trivy findings (vulnerabilities or secrets), and pushes
   `ghcr.io/jehh97/flowboard-api:vX.Y.Z`,
   `ghcr.io/jehh97/flowboard-web:vX.Y.Z` plus `sha-<short-commit>`
   tags, and moves `latest` to the new release: `latest` always tracks
   the newest stable release for convenience, while hosts still pin the
   exact tag below. Publishing uses
   the workflow's built-in `GITHUB_TOKEN` (`packages: write`); no
   registry secrets are stored anywhere.

7. Verify both packages show the new tag on GHCR and that `latest`
   resolves to the same digest, then hand the host the checklist below
   with the exact tag. (To point `latest` at an already-published
   release without rebuilding, run this workflow manually with
   `retag_latest_from` set to that release tag, or push a branch named
   `retag-latest/vX.Y.Z` and delete it once the run is green.)

## Host upgrade checklist (demo host)

Run from the deployment directory with the production Compose file.
Replace `vX.Y.Z` with the exact tag from the maintainer — never pull a
floating tag.

- [ ] **Back up the database first** (migrations are one-way):

  ```sh
  docker compose --env-file deploy/.env -f deploy/docker-compose.prod.yml \
    exec -T postgres pg_dump -U flowboard -d flowboard -Fc \
    > flowboard-backup-$(date +%F-%H%M).dump
  ls -lh flowboard-backup-*.dump   # non-trivial size, keep it off-host too
  docker compose --env-file deploy/.env -f deploy/docker-compose.prod.yml \
    exec -T api tar czf - -C /data uploads \
    > flowboard-uploads-$(date +%F-%H%M).tar.gz   # attachment files
  ```

- [ ] **Verify secrets** in `deploy/.env`: `JWT_SECRET` and
      `REFRESH_TOKEN_SECRET` are different, each at least 32 chars of
      real randomness (`openssl rand -hex 32`), `POSTGRES_PASSWORD`
      is its own value, `DEMO_PASSWORD` is the intended public demo
      password, `WEB_ORIGIN` matches the public domain and `WS_PUBLIC_URL` is
      empty (same-origin realtime) unless the API is deliberately
      published on its own host,
      `TRUST_PROXY=true` only behind the trusted reverse proxy. The
      API refuses to start on placeholder secrets — that is a feature.
- [ ] **Pin and pull the exact tag:**

  ```sh
  # deploy/.env: FLOWBOARD_VERSION=vX.Y.Z
  docker compose --env-file deploy/.env -f deploy/docker-compose.prod.yml pull api web
  docker compose --env-file deploy/.env -f deploy/docker-compose.prod.yml build postgres
  ```

- [ ] **Start and wait for health** (migrations and the demo seed run
      on API startup; the seed only touches the demo account):

  ```sh
  docker compose --env-file deploy/.env -f deploy/docker-compose.prod.yml up -d --wait
  docker compose --env-file deploy/.env -f deploy/docker-compose.prod.yml ps
  ```

- [ ] **Verify post-deploy:** `curl -fsS https://<api-domain>/health`
      and `/ready` (reports the realtime mode), open the web app, use
      **Try the live demo**, confirm the Sprint 24 board loads with
      live presence, move a card in one browser and watch it move in
      another, open Activity and Automations once, and confirm demo
      account settings render read-only. If
      `FLOWBOARD_ENABLE_HSTS=true`, confirm the
      `Strict-Transport-Security` header on the web origin.
- [ ] **Keep the backup** until the new version has run cleanly for a
      few days.

### Rollback

Pinning the previous image tag is **not** a rollback on its own: the
new schema may not match the old code (migrations are one-way; one
dropped the legacy `cards.labels` column). To roll back:

1. Stop the stack: `docker compose ... down` (keep the volume).
2. Restore the pre-upgrade dump into a fresh database/volume:

   ```sh
   docker compose --env-file deploy/.env -f deploy/docker-compose.prod.yml up -d postgres
   docker compose --env-file deploy/.env -f deploy/docker-compose.prod.yml \
     exec -T postgres pg_restore -U flowboard -d flowboard --clean --if-exists \
     < flowboard-backup-YYYY-MM-DD-HHMM.dump
   ```

3. Set `FLOWBOARD_VERSION` back to the previous tag, `pull api web`,
   `up -d --wait`, and repeat the post-deploy verification.

Anything visitors created after the backup is lost in a restore —
another reason the backup step is not optional.
