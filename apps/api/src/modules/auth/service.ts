/**
 * Service contract for the auth module: the only surface other
 * modules may import. `refreshCookie` reads the current refresh
 * cookie (first occurrence wins, so a legacy path=/ cookie cannot
 * shadow the scoped one).
 */
export { refreshCookie } from "./tokens.js";
