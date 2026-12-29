import { DEMO_EMAIL } from "../../../platform/demo-account.js";

export { DEMO_EMAIL };
export const DEMO_BOARD_NAME = "Sprint 24 · Plataforma";
export const DEMO_WORKSPACE_NAME = "Platform Team";
export const LEGACY_DEMO_BOARD_NAME = "Product Launch";

/**
 * Stable ids are the seed's identity. They let every startup recognise the
 * canonical sprint rows without relying on titles (which a visitor may edit)
 * and without ever adopting rows that belong to a real user's board.
 */
export const stableId = (suffix: number) =>
  `f10b0a00-0b00-4000-a000-${suffix.toString().padStart(12, "0")}`;
