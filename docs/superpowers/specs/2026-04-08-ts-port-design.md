# TypeScript Port of Compressed NFT API — Design

**Date:** 2026-04-08
**Status:** Draft — pending user review
**Scope:** Full in-place replacement of the Go service with a Node.js + TypeScript + MongoDB implementation.

## Background

TON "compressed NFTs" are a scheme for putting huge NFT collections on-chain cheaply. Instead of one smart contract per item, the entire collection is represented by a single contract that stores only the **Merkle root** of a binary tree whose leaves are item data (owner address + index). Wallets and marketplaces retrieve item data off-chain and verify it against the on-chain root by checking a Merkle proof.

This service is the off-chain "augmenting" layer that backs a single collection. Its job is narrow:

1. **Serve items with proofs** (the 99% read path). `GET /v1/items/:index` and `GET /v1/address/:address` return item data plus a `proof_cell` — a TON cell containing the Merkle path from leaf to root. Clients verify this cell against the root stored on-chain.
2. **Publish the current root** via `GET /v1/state` so clients know which root to verify against.
3. **Support rare, operator-driven rotations** when owners are added. The flow is: `ctl add owners.txt` → `/admin/rediscover` → `ctl genupd` → operator signs an on-chain transaction → background watcher sees the new root on-chain → served state flips.

The read path is the whole product. The admin path runs during maintenance windows, is manual, and is already tolerant of retries. The spec below is written with that asymmetry in mind — minimal ceremony, concrete implementations, no speculative abstraction for the rare path.

## Goals

- Port the entire Go service (HTTP API, background watcher, `ctl` CLI, migrations) to TypeScript.
- Preserve byte-level parity with the Go service for every externally observable output: HTTP JSON responses, `proof_cell` BOCs, `updates/*.json` files, and `ctl genupd` deeplinks.
- Replace PostgreSQL with MongoDB. Simple ops: standalone Mongo, no replica set, no transactions.
- Consolidate persistent state into Mongo. The Go version splits storage — `items`/`nodes` in Postgres, current state pointer in `DATA_DIR/state.json`. The TS port folds that state into a Mongo singleton collection.
- Replace the Go code in place. Clean slate: operators wipe state and re-run the setup flow.

## Non-goals

- Data migration from existing Postgres deployments.
- Preserving existing `DATA_DIR` contents across cutover.
- New features, new endpoints, unrelated refactoring.
- Running Go and TypeScript side-by-side.

## Stack

- **Runtime:** Node.js 20+
- **HTTP:** Fastify + `@fastify/cors` + `@fastify/basic-auth`
- **Database:** MongoDB via the official `mongodb` driver (standalone)
- **TON primitives:** `@ton/core`, `@ton/crypto`
- **CLI:** `commander`
- **Config:** `zod` + `dotenv`
- **Logging:** `pino` (Fastify default)
- **Testing:** `vitest`
- **Build:** `tsc`; dev loop via `tsx`
- **Container:** `node:20-alpine`, multi-stage Dockerfile

## Project layout

After deletion of all Go files, `migrations/*.sql`, `go.mod`, `go.sum`:

```
compressed-nft-api/
├── src/
│   ├── bin/
│   │   ├── server.ts     # entrypoint: Fastify + watcher
│   │   └── ctl.ts        # entrypoint: commander CLI
│   ├── http/
│   │   ├── app.ts        # buildApp(deps) → FastifyInstance
│   │   ├── v1.ts         # read routes
│   │   └── admin.ts      # admin routes (basic auth)
│   ├── storage.ts        # single Storage class wrapping MongoDB
│   ├── state.ts          # StateHolder + FullState type
│   ├── hash.ts           # pure: Nodes(l, r), ZeroNodes, Node type
│   ├── rediscover.ts     # rediscovery logic (ported from Go handler.go)
│   ├── watcher.ts        # background loop polling TON Center
│   ├── updates.ts        # writes DATA_DIR/upd/*.json + genupd cell builder
│   ├── toncenter.ts      # fetch-based TON Center client
│   ├── config.ts         # zod-validated env loader
│   └── types.ts          # shared types + response DTO shapes
├── test/
│   ├── unit/
│   └── parity/           # golden fixtures captured from Go service
├── apidata/              # runtime data dir; contents gitignored
├── Dockerfile
├── docker-compose.yml
├── package.json          # bin: { server, ctl }
├── tsconfig.json
├── .env.example
└── README.md
```

One file per concept. No provider-interface layer (there is exactly one backend). No dedicated `providers/` or `updates/` subfolders (each of those was one or two files).

## Runtime composition (`src/bin/server.ts`)

Straightforward:

1. Load config (zod). Connect `MongoClient`. Call `storage.ensureIndexes()`.
2. Hydrate a `StateHolder` from `storage.getCurrentState()`.
3. Construct the `Watcher` (plain class with two mutable fields: `pending` and `targetAddress`). If the hydrated state has an address, set `watcher.targetAddress` immediately. Start its loop.
4. Build the Fastify app with `{ storage, stateHolder, watcher, config }` passed to handlers. Register CORS and scoped basic auth for `/admin`. Listen on `PORT`.
5. On `SIGINT`/`SIGTERM`: abort the watcher, close Fastify, close Mongo.

No `EventBus`, no `EventEmitter`. Admin handlers mutate the watcher's fields directly — single process, single event loop, no concurrency hazard.

## MongoDB schema

Database name from `MONGO_DB` (default `cnft`). Three collections.

**`items`**
```ts
{ _id: number, owner: string }
```
- `_id` is the item index (same sequence Go used for `items.id`).
- Unique index on `owner` (enables `/v1/address/:address` reverse lookup).

**`nodes`**
```ts
{ _id: { index: Long, version: number }, hash: Binary }  // hash = 32 bytes
```
- Compound `_id` mirrors Postgres `PRIMARY KEY (index, version)`.
- `index` stored as BSON `Long` (matches Go `uint64`); TS code uses `bigint`.

**`state`**
```ts
{ _id: "current",
  lastIndex: number,
  version: number,
  rootHash: Binary,
  address: string | null }
```
- Single document keyed by `_id: "current"`. The state flip is a single-document `updateOne`.

**Indexes:** `items.owner` unique. `_id` indexes are implicit. Nothing else.

## `Storage` (`src/storage.ts`)

One class, constructor takes a `Db`. Methods the rest of the app actually calls:

```ts
class Storage {
  ensureIndexes(): Promise<void>;

  // items
  itemCount(): Promise<number>;
  getItem(index: number): Promise<Item>;
  getItems(from: number, count: number): Promise<Item[]>;
  getIndex(owner: string): Promise<number>;           // throws NotFoundError
  addOwners(addresses: string[]): Promise<void>;      // used by `ctl add`

  // nodes
  getNode(index: bigint, version: number): Promise<Node | null>;  // null == missing
  setNode(index: bigint, version: number, node: Node): Promise<void>;

  // state
  getCurrentState(): Promise<State | null>;
  setCurrentState(s: State): Promise<void>;
}
```

`getNode` returns `null` for missing nodes instead of throwing. The rediscovery code uses `node ?? ZeroNodes[d]` — smaller and clearer than the Go `if err == ErrNodeNotExist` pattern.

## HTTP routes

| Method | Path                       | Auth   |
| ------ | -------------------------- | ------ |
| GET    | `/v1/items?from=&count=`   | —      |
| GET    | `/v1/items/:index`         | —      |
| GET    | `/v1/address/:address`     | —      |
| GET    | `/v1/state`                | —      |
| GET    | `/admin/rediscover`        | basic  |
| GET    | `/admin/setaddr/:addr`     | basic  |

CORS: same three allowed origins, methods, and headers as the Go config. `ITEMS_LIMIT = 10000` preserved; query params validated via Fastify JSON Schema.

### Response shapes (byte-level parity)

**`GET /v1/items`**
```json
{ "items": [{ "index": "0", "owner": "UQ..." }],
  "last_index": "42",
  "root": { "hash": "<base64>" } }
```
- `last_index` and `items[].index` are **strings** (Go uses `strconv.FormatUint`).
- `root` serializes as `{ "hash": "<base64>" }` because Go's default encoding for `[32]byte` is base64.

**`GET /v1/items/:index`** and **`GET /v1/address/:address`**
```json
{ "item": { "index": "3", "owner": "UQ..." },
  "root": { "hash": "<base64>" },
  "proof_cell": "<BOC base64>" }
```
- `proof_cell` is `Cell.toBoc().toString("base64")` on a cell with two refs: `itemCell` and the Merkle path tree built root-ward from `depth` sibling hashes.
- **Parity-critical.** This is what clients verify against the on-chain root.

**`GET /v1/state`**
```json
{ "depth": 20,
  "capacity": "1048576",
  "last_index": "42",
  "root": { "hash": "<base64>" },
  "address": { "address": "EQ..." } }
```
- `capacity` and `last_index` are strings; `depth` is a number.
- `address` is wrapped in an object (matches Go's custom `myaddress.Address` marshaling).

**`GET /admin/rediscover`** → `"ok"` (200) | `"nothing to rediscover"` (406) | empty 500.

**`GET /admin/setaddr/:addr`** → `"ok"` (200) | `"bad request"` (400). Validates via `Address.parse` from `@ton/core`, then sets `watcher.targetAddress = parsed`.

### DTO mappers

All four JSON shapes are produced by explicit mapper functions (`toItemsResponse`, `toItemResponse`, `toStateResponse`). These are the parity surface — tested against Go-captured fixtures.

### Logging

`pino` child logger per request. Message strings match Go (`"bad items request"`, `"could not get items"`, etc.) so existing log-grep muscle memory works.

## State lifecycle & watcher

```
(boot) storage.getCurrentState() → StateHolder.current
  ↓
[serving v=N]
  /admin/rediscover       writes new nodes at v=N+1, sets watcher.pending
  /admin/setaddr/<addr>   sets watcher.targetAddress
  ↓
[watcher tick every 2s]   when pending && targetAddress, call TON Center
  on-chain root == pending.root:
    storage.setCurrentState(pending.state)
    stateHolder.set(pending)
    log "commited state" (sic — preserves Go typo for log-grep parity)
    pending = null
  ↓
[serving v=N+1]
```

**Invariant:** `/admin/rediscover` never flips the current state. The flip is owned by the watcher, after on-chain confirmation. That's why no Mongo transactions are needed — a mid-rediscover crash leaves unreferenced higher-version `nodes` docs, which are harmless; operator re-runs rediscover.

### `Watcher` (`src/watcher.ts`)

- Plain class. Two mutable fields: `pending: FullState | null` and `targetAddress: Address | null`.
- `start(signal: AbortSignal)` runs a loop that ticks every **2 seconds** (verbatim from Go `updates/watcher.go`).
- Per tick: if both fields set, call `toncenter.getMerkleRoot(targetAddress)`. If equal to `pending.root.hash`, commit (store, swap `StateHolder`, log `"commited state"` with `version`, clear `pending`).
- Errors per tick are logged and swallowed; loop continues. Matches Go.
- `SIGINT`/`SIGTERM` abort the controller; loop exits on next tick.

### `toncenter.ts`

Thin `fetch` wrapper, no SDK. `getMerkleRoot(addr)`:
`POST {TONCENTER_URI}runGetMethod` with body
```json
{ "address": "<addr>", "method": "get_merkle_root", "stack": [] }
```
Parses `result.stack[0][1]` as a numeric string (decimal or `0x…`), converts to a 32-byte big-endian buffer. Identical to Go's `getMerkleRoot`.

### `StateHolder` concurrency

Single writer (watcher), many readers (HTTP handlers). No locking — JS is single-threaded per event loop and state updates are whole-reference swaps of a private field. Class documents this so future `worker_threads` attempts don't silently break it.

## Rediscovery (`src/rediscover.ts`)

Line-by-line port of the Go `discoverFirst` / `rediscoverFromState` functions. Pure algorithm over `Storage` — no HTTP, no watcher coupling. Invoked from `/admin/rediscover` and, indirectly, from nothing else. Writes `nodes` at the new version, writes the update JSON via `updates.ts`, and returns the new `FullState` for the handler to publish via `watcher.pending = ...`.

The helper functions `getNodesToUpdate` and `getNodesToProvide` (pure bit-twiddling) port directly and are tested as unit fixtures.

## Updates (`src/updates.ts`)

Two responsibilities, one file:

1. **Write `DATA_DIR/upd/<version>.json`** — byte-level parity with Go's `updates.Create` / `updates.Update`:

```json
// v=1 (create)
{ "type": "create", "root": "<hex>", "depth": 20, "last_index": 0 }

// v>1 (update)
{ "type": "update",
  "root": "<hex>",
  "updates": { "<bit-depth>": { "index": <node-idx>, "node": { "hash": "<base64>" } } },
  "hashes":  { "<node-idx>": { "hash": "<base64>" } },
  "new_last_index": <n> }
```
- `root` is hex; `node.hash` is base64; map keys are stringified integers (Go int-keyed map JSON encoding).

2. **Build the `genupd` TON cell** — reads one of the above JSON files and emits the BOC payload the operator signs. Parity-critical alongside `proof_cell`.

## `ctl` CLI (`src/bin/ctl.ts`)

`commander`-based. `package.json` `"bin": { "ctl": "dist/bin/ctl.js" }`.

```
ctl migrate
ctl add <owners-file>
ctl genupd <update-file> <collection-owner> <collection-meta> <item-meta-prefix> \
           <royalty-base> <royalty-factor> <royalty-recipient> <api-uri>
ctl genupd <update-file> <collection-address>
```

- **`migrate`** — calls `storage.ensureIndexes()`, exits. Idempotent.
- **`add <owners-file>`** — reads newline-delimited addresses, validates each via `Address.parse`, assigns sequential indices starting from `(max(_id) in items) + 1`, bulk-inserts. Duplicate-owner → non-zero exit with offending line number.
- **`genupd`** — reads `DATA_DIR/upd/<n>.json`, builds the TON cell via `updates.ts`, prints `ton://transfer/...?bin=...` deeplink. Parity-critical.

Exit codes match Go.

## Hash / cell parity

`src/hash.ts` is a pure module porting Go's `hash/hash.go`:

```ts
export type Node = { hash: Uint8Array };   // 32 bytes
export function Nodes(l: Node, r: Node): Node;
export const ZeroNodes: readonly Node[];
```

`@ton/core` and `tonutils-go` are independent implementations of the TON cell spec. They agree on hashes *by construction* — but only if fed the same cell layout. Subtle differences in ref-vs-slice or bit alignment produce silent divergence. Fixture testing is the only reliable check.

### Parity test harness (runs before Go deletion)

1. Capture fixtures from the running Go service into `test/parity/fixtures/`:
   - `ZeroNodes[0..30]` — 31 × 32-byte hex strings
   - `Nodes(a, b)` outputs for edge-case inputs
   - Full `proof_cell` BOCs for items 0, 1, mid, last
   - Full `updates/1.json` (create) and `updates/2.json` (update)
   - `ctl genupd` deeplink output for both variants
2. Vitest tests in `test/parity/` assert byte-equality.
3. **Go is not deleted until all fixtures pass.** This is the migration gate.

## Config (`src/config.ts`)

Zod schema over `process.env` + `.env` (via `dotenv`). Fails fast on boot with readable errors. Env names preserved, one swap:

```
MONGO_URI           # was POSTGRES_URI
MONGO_DB=cnft       # new; defaults to cnft
PORT
ADMIN_USERNAME
ADMIN_PASSWORD
DEPTH
DATA_DIR
TONCENTER_URI
```

## Docker

Multi-stage on `node:20-alpine`:

```dockerfile
FROM node:20-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci
COPY src ./src
RUN npm run build

FROM node:20-alpine
RUN apk add --no-cache ca-certificates
WORKDIR /app
COPY --from=build /app/dist ./dist
COPY --from=build /app/node_modules ./node_modules
COPY package.json ./
ENV NODE_ENV=production
CMD ["node", "dist/bin/server.js"]
```

`docker-compose.yml`: `postgres` → `mongo:7` (single node). Volume, env var, and healthcheck updated. `DATA_DIR` volume mount preserved.

## Testing

**Vitest.** Two layers:

1. **Unit** (`test/unit/`) — pure modules: `hash.ts`, DTO mappers, `getNodesToUpdate` / `getNodesToProvide`, config validation.
2. **Parity** (`test/parity/`) — golden fixtures from the Go service. The deletion gate.

No separate "integration" layer with `mongodb-memory-server`. End-to-end coverage comes from running the real stack via `docker-compose up` during cutover, which the operator does anyway. The parity fixtures cover every shape clients actually depend on.

## README

Rewritten for the new flow: `npm ci` + `npm run build` replace `go build`, `ctl` runs via Node, env uses `MONGO_URI`. Setup/update steps otherwise unchanged.

## Migration checklist (one-shot cutover)

1. Capture golden fixtures from the running Go service.
2. Implement TS port on a branch. Unit + parity tests green.
3. Delete all Go files (`cmd/`, `http/`, `provider/`, `state/`, `hash/`, `updates/`, `types/`, `config/`, `address/`, `data/`, `server/`, `migrations/`, `go.mod`, `go.sum`).
4. Merge.
5. Operator deploys: wipe `DATA_DIR` and Postgres, stand up Mongo, run `ctl migrate` → `ctl add owners.txt` → `/admin/rediscover` → `ctl genupd` → deeplink → `/admin/setaddr` → wait for `"commited state"`.
