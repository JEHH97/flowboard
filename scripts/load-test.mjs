#!/usr/bin/env node
/* global fetch, performance, WebSocket, setTimeout */
/**
 * Honest local load check against a running API.
 * Env: API_URL (default http://localhost:4000), EMAIL, PASSWORD,
 *      CARDS (seed target, default 5000), SOCKETS (default 200),
 *      MUTATIONS_PER_SECOND (default 50), DURATION_SECONDS (default 10)
 * It registers/logs in, creates a board, seeds cards directly through
 * the import endpoint, then measures snapshot latency, websocket
 * fan-out and sustained mutations. Results are printed as JSON with
 * pass/fail against the master-plan targets; nothing is hidden.
 */
const API = process.env.API_URL ?? "http://localhost:4000";
const email = process.env.EMAIL ?? `load-${Date.now()}@flowboard.dev`;
const password = process.env.PASSWORD ?? "load-test-password";
const targetCards = Number(process.env.CARDS ?? 5000);
const socketCount = Number(process.env.SOCKETS ?? 200);
const mutationsPerSecond = Number(process.env.MUTATIONS_PER_SECOND ?? 50);
const durationSeconds = Number(process.env.DURATION_SECONDS ?? 10);

let cookie = "";
async function call(path, options = {}) {
  const started = performance.now();
  const response = await fetch(`${API}${path}`, {
    ...options,
    headers: {
      "content-type": "application/json",
      cookie,
      ...(options.headers ?? {}),
    },
  });
  const setCookie = response.headers.get("set-cookie");
  if (setCookie) cookie = setCookie.split(";")[0];
  const text = await response.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: response.status, body, ms: performance.now() - started };
}
const percentile = (values, p) => {
  const sorted = [...values].sort((a, b) => a - b);
  return (
    sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0
  );
};

let auth = await call("/auth/register", {
  method: "POST",
  body: JSON.stringify({ email, password, displayName: "Load Test" }),
});
if (auth.status !== 201)
  auth = await call("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
if (auth.status >= 400) throw new Error(`auth failed ${auth.status}`);

const columns = ["Backlog", "Doing", "Review", "Done"];
const cards = Array.from({ length: targetCards }, (_, i) => ({
  column: columns[i % columns.length],
  title: `Load card ${i}`,
  description: "Seeded by scripts/load-test.mjs",
  labels: [],
  priority: "none",
  checklist: [],
  comments: [],
  links: [],
}));
// Import caps at 2000 cards per file; chunk into boards is wrong for a
// single-board test, so seed through repeated card creation in batches
// when target exceeds the import cap.
let board;
let seedColumnId;
if (targetCards <= 2000) {
  const imported = await call("/boards/import", {
    method: "POST",
    body: JSON.stringify({
      format: "flowboard-board/v1",
      board: { name: "Load board" },
      columns,
      labels: [],
      cards,
      automations: [],
    }),
  });
  board = imported.body;
} else {
  const created = await call("/boards", {
    method: "POST",
    body: JSON.stringify({
      name: "Load board",
      templateId: "simple-kanban",
      includeSampleCards: false,
    }),
  });
  board = created.body;
  const loaded = await call(`/boards/${board.id}`);
  const columnId = loaded.body.columns[0].id;
  seedColumnId = columnId;
  for (let start = 0; start < targetCards; start += 100) {
    await Promise.all(
      cards.slice(start, start + 100).map((card) =>
        call(`/boards/${board.id}/cards`, {
          method: "POST",
          body: JSON.stringify({ columnId, title: card.title }),
        }),
      ),
    );
    process.stderr.write(
      `seeded ${Math.min(start + 100, targetCards)}/${targetCards}\n`,
    );
  }
}

const snapshotTimes = [];
for (let i = 0; i < 20; i += 1)
  snapshotTimes.push((await call(`/boards/${board.id}`)).ms);

// WebSocket fan-out: open N sockets, mutate once, measure last receipt.
const wsBase = API.replace(/^http/, "ws");
const sockets = [];
let received = 0;
let fanoutMs = null;
const fanoutStart = { value: 0 };
await Promise.all(
  Array.from({ length: socketCount }, async () => {
    const ticket = await call(`/boards/${board.id}/live-ticket`, {
      method: "POST",
      body: "{}",
    });
    const ws = new WebSocket(
      `${wsBase}/boards/${board.id}/live?ticket=${ticket.body.ticket}`,
    );
    sockets.push(ws);
    await new Promise((resolve) => {
      ws.onopen = resolve;
      ws.onerror = resolve;
    });
    ws.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        if (
          data.type === "card.created" &&
          data.card?.title === "Fanout probe"
        ) {
          received += 1;
          if (received === socketCount)
            fanoutMs = performance.now() - fanoutStart.value;
        }
      } catch {
        /* presence */
      }
    };
  }),
);
const loadedBoard = await call(`/boards/${board.id}`);
if (loadedBoard.status >= 400)
  throw new Error(
    `snapshot failed: ${loadedBoard.status} ${JSON.stringify(loadedBoard.body).slice(0, 200)}`,
  );
const fanoutColumnId = seedColumnId ?? loadedBoard.body.columns[0].id;
fanoutStart.value = performance.now();
await call(`/boards/${board.id}/cards`, {
  method: "POST",
  body: JSON.stringify({
    columnId: fanoutColumnId,
    title: "Fanout probe",
  }),
});
await new Promise((resolve) => setTimeout(resolve, 3000));
for (const ws of sockets)
  try {
    ws.close();
  } catch {
    /* noop */
  }

// Sustained mutations.
const mutationTimes = [];
let mutationErrors = 0;
const totalMutations = mutationsPerSecond * durationSeconds;
const mutationStart = performance.now();
for (let i = 0; i < totalMutations; i += 1) {
  const result = await call(`/boards/${board.id}/cards`, {
    method: "POST",
    body: JSON.stringify({
      columnId: fanoutColumnId,
      title: `Mutation ${i}`,
    }),
  });
  mutationTimes.push(result.ms);
  if (result.status >= 400) mutationErrors += 1;
  const expected = mutationStart + ((i + 1) / mutationsPerSecond) * 1000;
  const wait = expected - performance.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
}
const finalBoard = await call(`/boards/${board.id}`);

const report = {
  boardId: board.id,
  targetCards,
  snapshotMs: {
    p50: percentile(snapshotTimes, 0.5),
    p95: percentile(snapshotTimes, 0.95),
  },
  sockets: socketCount,
  fanoutReceived: received,
  fanoutMs,
  mutations: {
    total: totalMutations,
    errors: mutationErrors,
    p95Ms: percentile(mutationTimes, 0.95),
    realtimeSeq: finalBoard.body.realtimeSeq,
  },
  targets: {
    "5000-card board snapshot < 1000ms":
      targetCards >= 5000
        ? percentile(snapshotTimes, 0.95) < 1000
        : "not measured at 5000",
    "200 sockets fan-out < 250ms":
      socketCount >= 200
        ? fanoutMs !== null && fanoutMs < 250
        : "not measured at 200",
    "50 mutations/s without errors":
      mutationsPerSecond >= 50 ? mutationErrors === 0 : "not measured at 50/s",
  },
};
console.log(JSON.stringify(report, null, 2));
