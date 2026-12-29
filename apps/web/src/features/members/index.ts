/**
 * Public contract of this feature: the only entry point other
 * features (and app routes) may import. Everything else under this
 * folder is internal. Enforced by `npm run check:boundaries`.
 */
export { default as ShareDialog } from "./components/share-dialog";
export { default as InviteAcceptance } from "./components/invite-acceptance";
