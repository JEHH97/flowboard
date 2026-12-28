import { buildApp } from "./app.js";
import { loadConfig } from "./platform/config.js";
import { closeDatabase } from "./platform/db/index.js";
import { startJobWorker } from "./platform/jobs.js";
import { jobHandlers, scheduleRecurringJobs } from "./modules/jobs/handlers.js";
import { seedDemoSprint } from "./modules/demo/seed.js";

const config = loadConfig();
const app = await buildApp({ config });

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info({ signal }, "Shutting down");
  const force = setTimeout(() => {
    app.log.error("Graceful shutdown timed out; forcing exit");
    process.exit(1);
  }, 10_000);
  force.unref();
  try {
    await app.close();
    await closeDatabase();
    process.exit(0);
  } catch (error) {
    app.log.error({ err: error }, "Shutdown failed");
    process.exit(1);
  }
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

await app.listen({ port: config.port, host: "0.0.0.0" });
await scheduleRecurringJobs().catch((error: unknown) =>
  app.log.error({ err: error }, "Could not schedule recurring jobs"),
);
startJobWorker(
  jobHandlers(config, (app as unknown as { realtime?: never }).realtime),
  app.log,
);

// Demo freshness without restarts: the seed's relative due dates
// (overdue / due today) used to age until the API restarted. When
// seeding is enabled, refresh the demo workspace every six hours;
// the seed is advisory-locked and only ever touches the demo
// account, preserving visitor edits and extra content.
if (process.env.RUN_SEED === "true") {
  const demoPassword = process.env.DEMO_PASSWORD;
  if (demoPassword) {
    const refresh = setInterval(
      () => {
        seedDemoSprint({ demoPassword }).catch((error: unknown) =>
          app.log.error({ err: error }, "Periodic demo seed refresh failed"),
        );
      },
      6 * 60 * 60 * 1000,
    );
    refresh.unref();
  } else {
    app.log.warn(
      "RUN_SEED=true without DEMO_PASSWORD: periodic demo refresh disabled",
    );
  }
}
