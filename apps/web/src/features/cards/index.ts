/**
 * Public contract of this feature: the only entry point other
 * features (and app routes) may import. Everything else under this
 * folder is internal. Enforced by `npm run check:boundaries`.
 */
export { default as CardDetailsDialog } from "./components/card-details-dialog";
export { default as CardItem, CardFace } from "./components/card-item";
