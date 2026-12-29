# Documentation diagrams

Five diagrams, each in light and dark variants under
[`../assets/`](../assets/), embedded with `<picture>` so GitHub follows
the reader's colour scheme:

| Diagram             | Source JSON                | Used in                                    |
| ------------------- | -------------------------- | ------------------------------------------ |
| System architecture | `system-architecture.json` | `README.md`, `docs/architecture.md`        |
| Realtime flow       | `realtime-flow.json`       | `docs/architecture.md`                     |
| Demo sandbox cycle  | `demo-sandbox.json`        | `docs/features.md`, `docs/architecture.md` |
| Deployment          | `deployment.json`          | `DEPLOY-DOCKER.md`                         |
| Auth email flow     | `auth-email-flow.json`     | `DEPLOY-DOCKER.md`                         |

The JSON sources are [Archify](https://github.com/tt-a1i/archify)
(Apache-2.0) diagram definitions in its editorial preset: monospace
type, icon chips, and connector labels centred on their lines. Only
labels that teach something are kept — the obvious ones (HTTPS, SQL,
files) are omitted so the arrows stay readable. To regenerate the
ten SVGs, clone Archify at the pinned commit and run the script
beside this file (Node.js and Chrome or Chromium required):

```sh
mkdir /tmp/archify && cd /tmp/archify && git init -q
git remote add origin https://github.com/tt-a1i/archify
git fetch --depth 1 origin 4e9bcf344738873b4ae4601aee8be5a47262ddfa
git checkout -q FETCH_HEAD && cd -
ARCHIFY_DIR=/tmp/archify/archify node docs/diagrams/generate.mjs
```

`generate.mjs` renders each source with Archify, exports light and
dark SVGs, then adapts them to Flowboard: colours are remapped to the
design tokens in `apps/web/src/app/styles.css` (deep green and mint in
both themes; Archify has no colour configuration, so the mapping lives
in the script), and the embedded JetBrains Mono subsets are trimmed to
latin and latin-ext to keep each file near 115 KB. The interactive
HTML export is deliberately not committed: GitHub does not render it
inline, and the SVG pair covers readers in both themes.

Edit the JSON source, regenerate, and check every label against the
code before committing: a diagram is a claim, held to the same
standard as the prose around it.
