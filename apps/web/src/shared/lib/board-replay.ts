import { boardEventSchema, type SequencedBoardEvent } from "@flowboard/shared";

/**
 * Reconnect replay loop, extracted from the board orchestrator so the
 * gap -> replay -> applied cycle (and its snapshot fallback) is unit
 * testable without a browser. The caller owns single-flight state,
 * the resync flag and what each outcome means for the UI; this loop
 * only pages the bounded event log and validates the chain.
 *
 * Replay is an optimisation over the snapshot resync, never a
 * replacement for it: it pages from the last applied seq up to the
 * sync.hello seq, validating the schema, board and an unbroken seq
 * chain for every event, and applies through the same dispatch as
 * live events. Any gap, invalid page or fetch error is "fallback"
 * (snapshot resync); a 403 is "access-lost"; a superseded replay
 * (board switch, a newer replay, a snapshot re-anchor, a terminal
 * event) aborts silently without touching the new owner's state.
 */
export type ReplayOutcome = "done" | "fallback" | "access-lost" | "superseded";

export interface ReplayDispatchResult {
  terminal: boolean;
  rich: boolean;
}

export interface BoardReplayOptions {
  boardId: string;
  fromSeq: number;
  /** Current target seq; a second sync.hello may extend it mid-run. */
  getTargetSeq: () => number;
  fetchPage: (afterSeq: number) => Promise<unknown>;
  dispatch: (event: SequencedBoardEvent) => ReplayDispatchResult;
  /** False once a newer replay or a board switch superseded this run. */
  isCurrent: () => boolean;
  isDragging: () => boolean;
  /** The snapshot/event anchor the caller currently trusts. */
  getAnchor: () => { boardId: string; seq: number } | null;
  isAccessLost: (error: unknown) => boolean;
}

export interface BoardReplayResult {
  outcome: ReplayOutcome;
  /** A rich.updated was replayed: reload once at the end. */
  richUpdated: boolean;
  /** Last seq the loop applied (or the anchor it started from). */
  cursor: number;
}

export async function runBoardReplay(
  options: BoardReplayOptions,
): Promise<BoardReplayResult> {
  const { boardId } = options;
  let cursor = options.fromSeq;
  let richUpdated = false;
  const result = (outcome: ReplayOutcome): BoardReplayResult => ({
    outcome,
    richUpdated,
    cursor,
  });
  try {
    while (cursor < options.getTargetSeq()) {
      const page = (await options.fetchPage(cursor)) as {
        events: unknown;
        hasMore?: unknown;
      } | null;
      if (!options.isCurrent()) return result("superseded");
      // Never swap the board under a drag that started while
      // the page was in flight; the snapshot queues behind it.
      if (options.isDragging()) throw new Error("Replay interrupted by drag");
      const anchor = options.getAnchor();
      if (anchor?.boardId !== boardId || anchor.seq !== cursor) {
        // A snapshot (or board switch) re-anchored meanwhile.
        // If it already covers the hello seq we are done;
        // otherwise its owner drives the resync, not us.
        return result(
          anchor?.boardId === boardId && anchor.seq >= options.getTargetSeq()
            ? "done"
            : "superseded",
        );
      }
      if (!page || !Array.isArray(page.events))
        throw new Error("Invalid replay page");
      let advanced = false;
      for (const raw of page.events) {
        if (cursor >= options.getTargetSeq()) break;
        const parsed = boardEventSchema.safeParse(raw);
        if (
          !parsed.success ||
          parsed.data.boardId !== boardId ||
          parsed.data.type === "presence.snapshot" ||
          parsed.data.type === "sync.hello" ||
          parsed.data.seq !== cursor + 1
        )
          throw new Error("Replay sequence gap");
        const dispatched = options.dispatch(parsed.data);
        richUpdated = richUpdated || dispatched.rich;
        if (dispatched.terminal) return result("superseded");
        cursor = parsed.data.seq;
        advanced = true;
      }
      if (cursor >= options.getTargetSeq()) break;
      // No progress, or the log ends before the hello seq
      // (pruned / best-effort insert missed): snapshot.
      if (!advanced || page.hasMore === false)
        throw new Error("Replay log incomplete");
    }
    return result("done");
  } catch (error) {
    if (!options.isCurrent()) return result("superseded");
    return result(options.isAccessLost(error) ? "access-lost" : "fallback");
  }
}
