import Fastify from "fastify";
import { loadConfig } from "../config.js";
import { Storage } from "../storage.js";
import { StateHolder, emptyState } from "../state.js";
import { TonCenterClient } from "../toncenter.js";
import { Watcher } from "../watcher.js";
import { buildApp } from "../http/app.js";

async function main() {
  const config = loadConfig();

  const storage = await Storage.connect(config.mongoUri, config.mongoDb);
  await storage.ensureIndexes();

  const hydrated = await storage.getCurrentState();
  const stateHolder = new StateHolder(hydrated ?? emptyState());

  const toncenter = new TonCenterClient(config.toncenterUri);

  // Build a throwaway Fastify instance just to get a configured pino
  // logger the watcher can use before the real app is built. The real
  // app reuses the same log level via its own Fastify config.
  const loggerHost = Fastify({ logger: { level: process.env.LOG_LEVEL ?? "info" } });
  const watcher = new Watcher(storage, stateHolder, toncenter, loggerHost.log);
  if (hydrated?.address) watcher.targetAddress = hydrated.address;

  const app = await buildApp({ config, storage, stateHolder, watcher });

  const abortCtrl = new AbortController();
  const watcherPromise = watcher.start(abortCtrl.signal);

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, "shutting down");
    abortCtrl.abort();
    try {
      await app.close();
    } finally {
      await watcherPromise;
      await loggerHost.close();
      await storage.close();
      process.exit(0);
    }
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  await app.listen({ host: "0.0.0.0", port: config.port });
  app.log.info({ port: config.port }, "server listening");
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
