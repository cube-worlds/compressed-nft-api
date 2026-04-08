import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import { Address } from "@ton/core";
import { Storage, NotFoundError } from "../storage.js";
import { StateHolder } from "../state.js";
import {
  buildProofCell,
  toItemResponse,
  toItemsResponse,
  toStateResponse,
} from "./dto.js";

const ITEMS_LIMIT = 10000;

export type V1Deps = {
  storage: Storage;
  stateHolder: StateHolder;
  depth: number;
};

/**
 * Public read routes under `/v1`. Everything here is parity-critical:
 * wallets and marketplaces depend on exact URL paths, query semantics,
 * status codes, and response shapes.
 */
export const v1Routes: FastifyPluginAsync<V1Deps> = async (
  app: FastifyInstance,
  deps,
) => {
  const { storage, stateHolder, depth } = deps;

  app.get<{ Querystring: { from?: string; count?: string } }>(
    "/v1/items",
    {
      schema: {
        querystring: {
          type: "object",
          properties: {
            from: { type: "string" },
            count: { type: "string" },
          },
        },
      },
    },
    async (req, reply) => {
      // Parity with Go `c.Bind`: missing fields default to 0, malformed
      // fields return a 400.
      const from = parseOptionalBigInt(req.query.from);
      const countRaw = parseOptionalBigInt(req.query.count);
      if (from === null || countRaw === null) {
        req.log.error("bad items request");
        return reply
          .code(400)
          .send("bad request, should pass `from` and `count` values");
      }
      if (countRaw === 0n) {
        req.log.error("items request has count set to 0");
        return reply.code(400).send("bad request: count should be > 0");
      }
      const count =
        countRaw > BigInt(ITEMS_LIMIT) ? BigInt(ITEMS_LIMIT) : countRaw;

      const state = stateHolder.get();

      let effectiveCount = count;
      if (from > state.lastIndex) {
        effectiveCount = 0n;
      } else if (from + count > state.lastIndex + 1n) {
        effectiveCount = state.lastIndex + 1n - from;
      }

      try {
        const items = await storage.getItems(from, effectiveCount);
        return toItemsResponse(items, from, state);
      } catch (err) {
        req.log.error({ err }, "could not get items");
        return reply.code(500).send();
      }
    },
  );

  app.get<{ Params: { index: string } }>(
    "/v1/items/:index",
    async (req, reply) => {
      const index = parseOptionalBigInt(req.params.index);
      if (index === null) {
        req.log.error("bad item request");
        return reply.code(400).send("bad request");
      }
      const state = stateHolder.get();
      if (index > state.lastIndex) {
        req.log.error("item index too large");
        return reply.code(404).send("item index too large");
      }
      try {
        const item = await storage.getItem(index);
        const proofCell = await buildProofCell(
          storage,
          depth,
          index,
          state.version,
          item,
        );
        return toItemResponse(item, index, proofCell, state);
      } catch (err) {
        req.log.error({ err }, "could not get item");
        return reply.code(500).send();
      }
    },
  );

  app.get<{ Params: { address: string } }>(
    "/v1/address/:address",
    async (req, reply) => {
      let normalized: string;
      try {
        // Normalize so the stored form matches regardless of whether
        // the client sends a bounceable or non-bounceable encoding.
        normalized = Address.parse(req.params.address).toString();
      } catch (err) {
        req.log.error({ err }, "bad address request");
        return reply.code(400).send("bad request");
      }

      let index: bigint;
      try {
        index = await storage.getIndex(normalized);
      } catch (err) {
        if (err instanceof NotFoundError) {
          req.log.error({ err }, "unknown owner address");
          return reply.code(400).send("bad request");
        }
        req.log.error({ err }, "getIndex failed");
        return reply.code(500).send();
      }

      const state = stateHolder.get();
      if (index > state.lastIndex) {
        req.log.error("item index too large");
        return reply.code(404).send("item index too large");
      }

      try {
        const item = await storage.getItem(index);
        const proofCell = await buildProofCell(
          storage,
          depth,
          index,
          state.version,
          item,
        );
        return toItemResponse(item, index, proofCell, state);
      } catch (err) {
        req.log.error({ err }, "could not get item");
        return reply.code(500).send();
      }
    },
  );

  app.get("/v1/state", async () => {
    const state = stateHolder.get();
    return toStateResponse(depth, state);
  });
};

/**
 * Parses an optional decimal uint64 query/param field. Empty or missing
 * → `0n` (matches Go's zero-value behavior on `c.Bind`). Present but
 * malformed → `null` (caller should 400).
 */
function parseOptionalBigInt(v: string | undefined): bigint | null {
  if (v === undefined || v === "") return 0n;
  if (!/^[0-9]+$/.test(v)) return null;
  try {
    return BigInt(v);
  } catch {
    return null;
  }
}
