import fastifyBasicAuth from "@fastify/basic-auth";
import fastifyCors from "@fastify/cors";
import Fastify, { FastifyInstance } from "fastify";
import { Config } from "../config.js";
import { Storage } from "../storage.js";
import { StateHolder } from "../state.js";
import { Watcher } from "../watcher.js";
import { v1Routes } from "./v1.js";
import { adminRoutes } from "./admin.js";

export type BuildAppOpts = {
  config: Config;
  storage: Storage;
  stateHolder: StateHolder;
  watcher: Watcher;
};

export async function buildApp({
  config,
  storage,
  stateHolder,
  watcher,
}: BuildAppOpts): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: process.env.LOG_LEVEL ?? "info",
    },
    // Fastify's default stringifier is JSON.stringify, which is what we
    // want — all DTOs are already plain objects of strings/numbers.
  });

  await app.register(fastifyCors, {
    origin: [
      "https://cubeworlds.club",
      "http://localhost",
      "http://localhost:5173",
    ],
    methods: ["GET", "POST", "PUT", "DELETE"],
    allowedHeaders: ["Origin", "Content-Type", "Accept"],
  });

  await app.register(fastifyBasicAuth, {
    validate: async (username, password) => {
      if (
        username !== config.adminUsername ||
        password !== config.adminPassword
      ) {
        throw new Error("unauthorized");
      }
    },
    authenticate: { realm: "admin" },
  });

  // Public v1 routes — no auth.
  await app.register(async (instance) => {
    await instance.register(v1Routes, {
      storage,
      stateHolder,
      depth: config.depth,
    });
  });

  // Admin routes — require basic auth. We apply the hook to this
  // encapsulated instance only so the v1 routes above stay public.
  await app.register(async (instance) => {
    instance.addHook("onRequest", app.basicAuth);
    await instance.register(adminRoutes, {
      storage,
      stateHolder,
      watcher,
      depth: config.depth,
      dataDir: config.dataDir,
    });
  });

  return app;
}
