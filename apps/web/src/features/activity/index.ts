/**
 * Public contract of this feature: the only entry point other
 * features (and app routes) may import. Everything else under this
 * folder is internal. Enforced by `npm run check:boundaries`.
 */
export {
  default as ActivityPanel,
  ActivityFeedBody,
  useActivityFeed,
} from "./components/activity-panel";
