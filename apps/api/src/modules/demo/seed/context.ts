import type { Executor } from "../../../platform/db/index.js";
import { DEMO_TEAM } from "../data/team.js";

/**
 * Shared state for one seed run, threaded through the per-domain
 * seed steps. Everything runs inside the caller's transaction, so
 * a failure anywhere rolls the whole refresh back.
 */
export interface SeedContext {
  tx: Executor;
  now: Date;
  demoUserId: string;
  /** Team key -> user id, for teammates that could be seeded. */
  teamIds: Map<string, string>;
  boardId: string;
}

/** "demo" is the public account; other keys are showcase teammates. */
export function resolveUser(ctx: SeedContext, key: string): string | null {
  return key === "demo" ? ctx.demoUserId : (ctx.teamIds.get(key) ?? null);
}

export function demoDisplayName(key: string): string | null {
  return key === "demo"
    ? "Flowboard Demo"
    : (DEMO_TEAM.find((member) => member.key === key)?.displayName ?? null);
}

export interface DemoSeedResult {
  boardId: string;
  /** True when this run created/adopted the board; false on refresh runs. */
  initialized: boolean;
  columns: number;
  cards: number;
  comments: number;
  checklistItems: number;
  archivedCards: number;
  archivedColumns: number;
  automations: number;
  labels: number;
  members: number;
}
