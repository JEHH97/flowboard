/**
 * Public contract of this feature: the only entry point other
 * features (and app routes) may import. Everything else under this
 * folder is internal. Enforced by `npm run check:boundaries`.
 */
export {
  default as CollaborationPanel,
  CommandPalette,
  OnboardingCard,
  type CollaborationTab,
} from "./components/collaboration-panel";
