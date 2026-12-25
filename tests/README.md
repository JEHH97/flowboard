# Tests

All tests live here, centralised and out of the runtime code. Nothing
under `apps/*/src` or `packages/*/src` is a test, and the production
Docker images exclude this folder entirely (`.dockerignore`).

```text
tests/
  api/
    unit/         Fast, no services (config, realtime hub modes/presence)
    integration/  Real API instances against Postgres (and Redis when
                  REDIS_TEST_URL is set): auth, boards, seed isolation,
                  migrations, Phase 0 contracts, cross-instance realtime
  web/
    unit/         Pure client logic (runtime config, realtime events)
    e2e/          Playwright, two browser contexts against the compose
                  stack on http://localhost:3001
  shared/
    unit/         Domain rules (authorization, card dates, ordering)
```

Imports use aliases instead of fragile relative paths: `@api/*` →
`apps/api/src/*`, `@web/*` → `apps/web/src/*`, `@shared/*` →
`packages/shared/src/*` (configured in `vitest.config.ts` and
`tests/tsconfig.json`).

## Running

```sh
npm run test              # everything Vitest knows (unit + integration)
npm run test:unit         # unit groups only, no services needed
npm run test:integration  # API integration; needs DATABASE_URL
npm run e2e               # Playwright; needs the compose stack running
npm run check             # scan, format, lint, typecheck, tests, builds
```

Integration suites skip themselves when `DATABASE_URL` is unset, and
the Redis cross-instance suite also needs `REDIS_TEST_URL`. CI supplies
Postgres; locally the compose database or an ephemeral container works.
