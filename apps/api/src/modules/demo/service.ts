/**
 * Demo module contract for other modules: ephemeral sandbox
 * lifecycle. Canonical seeding stays in ./seed (composition root
 * and tests only).
 */
export {
  canonicalDemoBoardExists,
  createDemoSandbox,
  deleteDemoSandbox,
  purgeExpiredDemoSandboxes,
  type DemoSandbox,
} from "./sandbox.js";
export { seedDemoSprint } from "./seed.js";
