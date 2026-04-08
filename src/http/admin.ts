import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import { Address } from "@ton/core";
import { Storage } from "../storage.js";
import { StateHolder } from "../state.js";
import { Watcher } from "../watcher.js";
import { NothingToRediscoverError, rediscover } from "../rediscover.js";

export type AdminDeps = {
  storage: Storage;
  stateHolder: StateHolder;
  watcher: Watcher;
  depth: number;
  dataDir: string;
};

/**
 * Admin routes under `/admin`. Basic auth is applied by the registering
 * code, so routes here assume the request is authorized.
 *
 * These endpoints stage new state on the watcher rather than flipping
 * the served state directly. The watcher commits once the on-chain
 * collection contract advertises the new root via `get_merkle_root`.
 */
export const adminRoutes: FastifyPluginAsync<AdminDeps> = async (
  app: FastifyInstance,
  deps,
) => {
  const { storage, stateHolder, watcher, depth, dataDir } = deps;

  app.get("/admin/rediscover", async (req, reply) => {
    try {
      // Read once so the version check and the passed state can't diverge.
      const current = stateHolder.get();
      const next = await rediscover(
        storage,
        depth,
        dataDir,
        current.version === 0 ? null : current,
      );
      watcher.pending = next;
      return reply.code(200).send("ok");
    } catch (err) {
      if (err instanceof NothingToRediscoverError) {
        req.log.error({ err }, "could not rediscover");
        return reply.code(406).send("nothing to rediscover");
      }
      req.log.error({ err }, "could not rediscover");
      return reply.code(500).send();
    }
  });

  app.get<{ Params: { addr: string } }>(
    "/admin/setaddr/:addr",
    async (req, reply) => {
      let parsed: Address;
      try {
        parsed = Address.parse(req.params.addr);
      } catch (err) {
        req.log.error({ err }, "could not parse address");
        return reply.code(400).send("bad request");
      }
      watcher.targetAddress = parsed;
      return reply.code(200).send("ok");
    },
  );
};
