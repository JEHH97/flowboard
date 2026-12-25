# Phase 2: scalable realtime

Realtime that works on one instance with zero extra services, and
scales to many API instances when Redis is provided. The hosted demo
runs a single instance, so Redis is **optional by design** and never
becomes a required service for that deployment.

## Modes

| Mode                | When                                       | Behaviour                                                                                                                                       |
| ------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| In-memory (default) | `REDIS_URL` unset                          | Rooms and presence live in the API process. Correct for exactly one instance.                                                                   |
| Redis               | `REDIS_URL` set and reachable              | Board events and presence fan out over Redis pub/sub; presence lives in Redis with a TTL. Any number of API instances can serve the same board. |
| Degraded            | `REDIS_URL` set but unreachable at startup | Loud error log, then in-memory mode. Restart to retry Redis. With `REDIS_REQUIRED=true` startup fails instead.                                  |

`/ready` reports the mode (`realtime: { mode, redis, instanceId }`).
An optional Redis being degraded or disconnected does **not** fail
readiness — the one-instance demo must not drop out of rotation
because an optional service is down. A `REDIS_REQUIRED=true`
deployment does fail readiness while Redis is disconnected, so a load
balancer drains it. `/health` stays plain liveness.

## Event contract v2

Defined in `packages/shared` (`boardEventSchema`), shared by API and
web, which deploy together. v1 clients are not a supported combination
against a v2 API.

- Every board mutation event carries `v: 2`, `boardId`, a per-board
  `seq`, `eventId`, `occurredAt` and `actorId`, plus a payload rich
  enough to apply incrementally (full card/column, full destination
  ordering for moves so server rebalances apply exactly, label name on
  label deletion, member record on invite acceptance).
- `seq` is allocated from `boards.realtime_seq` **inside the mutation
  transaction** (migration `0003_phase2_realtime.sql`). The board row
  lock serialises concurrent mutations across instances, so sequence
  order always matches commit order.
- Board snapshots (`GET /boards/:id`) include `realtimeSeq`. Clients
  apply the event with `seq = lastSeq + 1`, ignore duplicates/stale
  echoes, and resync from a snapshot on a gap instead of guessing.
- On socket join the server sends `sync.hello` with the current board
  sequence. Reconnects compare it with the snapshot sequence and only
  reload when events were actually missed — no blind reload storm.
- Events arriving during a drag or during a resync are queued and
  applied in sequence order afterwards; items inside their undo
  window stay hidden, so remote events cannot resurrect a locally
  deleted card/column. Stale entity versions never roll state back.
- Presence snapshots are ephemeral and deliberately unsequenced.

Publishing happens after the mutation commits and never throws: a
fan-out failure (for example Redis dropping mid-run) leaves local
delivery working, and clients on other instances detect the sequence
gap on the next event or reconnect and resync. No event log is kept;
the snapshot is the resync source.

## Presence with TTL

- Each socket is a presence connection with a 45s TTL, refreshed by a
  server heartbeat every 15s (WebSocket ping; dead sockets are
  dropped). Closing a tab removes presence immediately.
- In Redis mode presence is a hash + expiry sorted set per board,
  pruned atomically by a Lua script whenever a snapshot is read, and
  snapshots fan out over pub/sub. An instance that crashes without
  close events leaves entries that expire within the TTL; surviving
  instances prune and rebroadcast on their heartbeat.
- Presence is deduplicated per user across tabs and instances.

## Single-use socket tickets

Tickets stay short-lived (60s) JWTs with `kind: "socket"`, bound to
user and board, and still never work as access tokens. Single-use is
enforced in Postgres (`consumed_socket_tickets`): the first instance
to insert the ticket `jti` wins, every replay — same or another
instance, with or without Redis — is rejected. This keeps the
guarantee during a Redis outage, at the cost of one small insert per
socket connect; expired rows are cleaned opportunistically.

## Running it

Default (one instance, no Redis — the demo shape):

```sh
docker compose up --build
```

With Redis and a second API instance to prove cross-instance sync:

```sh
REDIS_URL=redis://redis:6379 docker compose --profile redis --profile scale up --build
```

The web app talks to the API on `:4000`; the second instance listens
on `:4001` with the same database, secrets and Redis. A socket opened
against either instance receives mutations made through the other,
and presence is shared. `GET :4000/ready` and `GET :4001/ready` both
report `realtime.mode: "redis"`.

Environment:

| Variable         | Meaning                                                                                                                                                                 |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `REDIS_URL`      | Optional. `redis://` or `rediss://` URL; credentials, if your Redis needs them, live in this URL from your secret store — nothing is committed. Unset = in-memory mode. |
| `REDIS_REQUIRED` | `true` fails startup/readiness without Redis, for deployments that must scale. Default `false` (degrade loudly).                                                        |

For the GHCR/Compose deployment, `deploy/docker-compose.prod.yml`
carries the same optional `redis` profile on the internal network
(no published port). Scaling beyond one API container additionally
needs a load balancer in front of the API/WebSocket origin; every
instance must share `DATABASE_URL`, `JWT_SECRET`,
`REFRESH_TOKEN_SECRET` and `REDIS_URL`.

## Verification

- Unit: sequence gate and incremental application (move ordering,
  undo-window hiding, stale versions, label deletion), Redis config
  validation, degraded/required startup, presence expiry.
- Integration with ephemeral Postgres + Redis: two real API instances
  fan out events and presence in both directions, tickets issued by
  one instance are consumed once on the other and replay is rejected,
  presence left by a crashed instance expires by TTL, and the
  no-Redis fallback keeps single-use tickets and snapshot sequencing.
- Playwright e2e with two browser contexts covers live sync, presence,
  undo without resurrection, keyboard drag and the pristine 22-card
  demo afterwards. The demo seed isolation (seed only for the demo
  account) remains covered by its integration tests; the seed bumps
  the demo board sequence so connected clients resync after a refresh.

## Limits

- One global Redis channel for board events and one for presence;
  every instance filters by board. Fine at showcase scale; shard by
  board if fan-out ever dominates.
- No event replay log: resync is a board snapshot. A client that
  misses events during a long outage reloads the board once.
- Degraded startup does not auto-upgrade when Redis returns; restart
  the API to enter Redis mode.
- Presence display names are capped at 100 characters, as before.
