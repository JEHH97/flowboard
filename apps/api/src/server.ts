import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { closeDatabase } from "./db/index.js";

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
