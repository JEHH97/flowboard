import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { and, eq } from "drizzle-orm";
import { buildApp } from "@api/app";
import { db } from "@api/platform/db/index";
import { boardEventLog, jobs } from "@api/platform/db/schema";
import { enqueueJob, runDueJobs } from "@api/platform/jobs";
import { runBoardReplay } from "@web/shared/lib/board-replay";
import {
  applyBoardEvent,
  type BoardEventState,
} from "@web/shared/lib/realtime-events";
const suite = process.env.DATABASE_URL ? describe : describe.skip;
suite("platform: jobs, replay, pagination", () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await buildApp();
  });
  afterAll(async () => app.close());
  it("runs jobs with retry bookkeeping", async () => {
    let calls = 0;
    // A pending job of a type this worker has no handler for must
    // not be claimed (or burn attempts) ahead of runnable jobs.
    const unknown = await enqueueJob(
      db,
      "test.unknown",
      { n: 0 },
      { dedupeKey: `test-unknown-${crypto.randomUUID()}` },
    );
    // Unique type per run: a reused test database may still hold
    // pending jobs from earlier runs, and they must not count here.
    const jobType = `test.ok-${crypto.randomUUID()}`;
    await enqueueJob(
      db,
      jobType,
      { n: 1 },
      { dedupeKey: `test-${crypto.randomUUID()}` },
    );
    const processed = await runDueJobs({
      [jobType]: async () => {
        calls += 1;
      },
    });
    expect(processed).toBeGreaterThanOrEqual(1);
    expect(calls).toBe(1);
    const [unknownAfter] = await db
      .select({ status: jobs.status, attempts: jobs.attempts })
      .from(jobs)
      .where(eq(jobs.id, unknown!.id));
    expect(unknownAfter).toEqual({ status: "pending", attempts: 0 });
  });
  it("replays events and pages cards", async () => {
    const register = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: {
        email: `plat-${crypto.randomUUID()}@flowboard.dev`,
        password: "platform-password",
        displayName: "Plat User",
      },
    });
    const cookie = String(register.headers["set-cookie"]).split(
      ";",
    )[0] as string;
    const board = await app.inject({
      method: "POST",
      url: "/boards",
      headers: { cookie },
      payload: {
        name: "Platform",
        templateId: "simple-kanban",
        includeSampleCards: true,
      },
    });
    const boardId = board.json().id as string;
    const loaded = await app.inject({
      method: "GET",
      url: `/boards/${boardId}`,
      headers: { cookie },
    });
    expect(loaded.json().columns[0].totalCards).toBeGreaterThanOrEqual(0);
    const columnId = loaded.json().columns[0].id as string;
    await app.inject({
      method: "POST",
      url: `/boards/${boardId}/cards`,
      headers: { cookie },
      payload: { columnId, title: "Replay me" },
    });
    // Replay contract: pages after a snapshot anchor carry an
    // unbroken seq chain, hasMore reports another page, and
    // complete is only true when the page reaches realtimeSeq
    // with no gap and nothing left over. The log insert is
    // best-effort async, so poll until both events land.
    const anchor = loaded.json().realtimeSeq as number;
    const fetchEvents = async (query: string, as = cookie) =>
      app.inject({
        method: "GET",
        url: `/boards/${boardId}/events?${query}`,
        headers: { cookie: as },
      });
    const waitForEvents = async (count: number) => {
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const page = (await fetchEvents(`afterSeq=${anchor}`)).json();
        if (page.events.length >= count) return page;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error(`event log never reached ${count} events`);
    };
    const replay = await waitForEvents(2);
    expect(replay.events.map((event: { seq: number }) => event.seq)).toEqual([
      anchor + 1,
      anchor + 2,
    ]);
    expect(replay.hasMore).toBe(false);
    expect(replay.complete).toBe(true);
    expect(replay.realtimeSeq).toBe(anchor + 2);
    const firstPage = (await fetchEvents(`afterSeq=${anchor}&limit=1`)).json();
    expect(firstPage.events).toHaveLength(1);
    expect(firstPage.hasMore).toBe(true);
    expect(firstPage.complete).toBe(false);
    const caughtUp = (
      await fetchEvents(`afterSeq=${replay.realtimeSeq}`)
    ).json();
    expect(caughtUp.events).toEqual([]);
    expect(caughtUp.hasMore).toBe(false);
    expect(caughtUp.complete).toBe(true);
    // Seq 1 (board creation) is never logged, so replaying from 0
    // has a gap at the head and must not claim completeness.
    const fromZero = (await fetchEvents("afterSeq=0")).json();
    expect(fromZero.events.length).toBeGreaterThanOrEqual(1);
    expect(fromZero.complete).toBe(false);
    // A missing middle event (pruned log / missed insert) breaks
    // the chain even though the page starts consecutively and
    // reaches realtimeSeq: complete must be false so the client
    // falls back to a snapshot instead of applying across the gap.
    await app.inject({
      method: "POST",
      url: `/boards/${boardId}/cards`,
      headers: { cookie },
      payload: { columnId, title: "Replay me too" },
    });
    await waitForEvents(4);
    await db
      .delete(boardEventLog)
      .where(
        and(
          eq(boardEventLog.boardId, boardId),
          eq(boardEventLog.seq, anchor + 2),
        ),
      );
    const gapped = (await fetchEvents(`afterSeq=${anchor}`)).json();
    expect(gapped.events.map((event: { seq: number }) => event.seq)).toEqual([
      anchor + 1,
      anchor + 3,
      anchor + 4,
    ]);
    expect(gapped.hasMore).toBe(false);
    expect(gapped.complete).toBe(false);
    // Replay is member-only: a revoked/never-member client gets
    // 403 and exits the board instead of falling back forever.
    const outsider = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: {
        email: `plat-out-${crypto.randomUUID()}@flowboard.dev`,
        password: "platform-password",
        displayName: "Plat Outsider",
      },
    });
    const outsiderCookie = String(outsider.headers["set-cookie"]).split(
      ";",
    )[0] as string;
    const denied = await fetchEvents(`afterSeq=${anchor}`, outsiderCookie);
    expect(denied.statusCode).toBe(403);
    const page = await app.inject({
      method: "GET",
      url: `/boards/${boardId}/cards?columnId=${columnId}&limit=1`,
      headers: { cookie },
    });
    expect(page.json().items).toHaveLength(1);
  });
  it("client replay loop applies a real gap and falls back when the log is insufficient", async () => {
    const register = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: {
        email: `replay-${crypto.randomUUID()}@flowboard.dev`,
        password: "correct horse battery staple",
        displayName: "Replay User",
      },
    });
    const cookie = String(register.headers["set-cookie"]).split(
      ";",
    )[0] as string;
    const board = await app.inject({
      method: "POST",
      url: "/boards",
      headers: { cookie },
      payload: { name: "Replay", templateId: "simple-kanban" },
    });
    const boardId = board.json().id as string;
    const snapshot = (
      await app.inject({
        method: "GET",
        url: `/boards/${boardId}`,
        headers: { cookie },
      })
    ).json();
    const columnId = snapshot.columns[0].id as string;
    const anchor = snapshot.realtimeSeq as number;

    // Two mutations while the "client" is away: each writes a
    // mutation event plus its activity.created successor.
    for (const title of ["Missed one", "Missed two"])
      await app.inject({
        method: "POST",
        url: `/boards/${boardId}/cards`,
        headers: { cookie },
        payload: { columnId, title },
      });
    const fetchPage = async (afterSeq: number) => {
      const page = await app.inject({
        method: "GET",
        url: `/boards/${boardId}/events?afterSeq=${afterSeq}&limit=1`,
        headers: { cookie },
      });
      return page.json();
    };
    // The log insert is best-effort async; wait for the full chain.
    let target = anchor;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const page = await app.inject({
        method: "GET",
        url: `/boards/${boardId}/events?afterSeq=${anchor}`,
        headers: { cookie },
      });
      target = page.json().realtimeSeq as number;
      if (page.json().complete && target >= anchor + 4) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(target).toBeGreaterThanOrEqual(anchor + 4);

    // Gap -> replay (one event per page) -> applied to the snapshot
    // state through the real client reducer.
    let state: BoardEventState = {
      board: snapshot,
      labels: [],
      members: [],
      boards: [],
      automations: [],
    };
    let lastSeq: { boardId: string; seq: number } | null = {
      boardId,
      seq: anchor,
    };
    const applied: number[] = [];
    const replay = await runBoardReplay({
      boardId,
      fromSeq: anchor,
      getTargetSeq: () => target,
      fetchPage,
      dispatch: (event) => {
        state = applyBoardEvent(state, event);
        lastSeq = { boardId, seq: event.seq };
        applied.push(event.seq);
        return { terminal: false, rich: event.type === "rich.updated" };
      },
      isCurrent: () => true,
      isDragging: () => false,
      getAnchor: () => lastSeq,
      isAccessLost: () => false,
    });
    expect(replay.outcome).toBe("done");
    expect(replay.cursor).toBe(target);
    expect(applied).toEqual(
      Array.from({ length: target - anchor }, (_, i) => anchor + 1 + i),
    );
    const titles = state.board!.columns.flatMap((column) =>
      column.cards.map((card) => card.title),
    );
    expect(titles).toContain("Missed one");
    expect(titles).toContain("Missed two");

    // Insufficient replay: delete the first missed event from the
    // log, then replay from the previous anchor. The loop must
    // refuse to apply across the hole and ask for a snapshot.
    await app.inject({
      method: "POST",
      url: `/boards/${boardId}/cards`,
      headers: { cookie },
      payload: { columnId, title: "Missed three" },
    });
    let nextTarget = target;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const page = await app.inject({
        method: "GET",
        url: `/boards/${boardId}/events?afterSeq=${target}`,
        headers: { cookie },
      });
      nextTarget = page.json().realtimeSeq as number;
      if (page.json().complete && nextTarget >= target + 2) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await db
      .delete(boardEventLog)
      .where(
        and(
          eq(boardEventLog.boardId, boardId),
          eq(boardEventLog.seq, target + 1),
        ),
      );
    const appliedAfterGap: number[] = [];
    const insufficient = await runBoardReplay({
      boardId,
      fromSeq: target,
      getTargetSeq: () => nextTarget,
      fetchPage,
      dispatch: (event) => {
        appliedAfterGap.push(event.seq);
        return { terminal: false, rich: false };
      },
      isCurrent: () => true,
      isDragging: () => false,
      getAnchor: () => ({ boardId, seq: target }),
      isAccessLost: () => false,
    });
    expect(insufficient.outcome).toBe("fallback");
    expect(appliedAfterGap).toEqual([]);
  });
});
