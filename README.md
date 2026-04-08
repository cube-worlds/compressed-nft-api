# Compressed NFT Augmenting API

Off-chain API that serves items with Merkle proofs for a TON Compressed NFT collection. Implements the [cNFT TEP draft](https://github.com/ton-blockchain/TEPs/blob/6fe57a10beb160140a2a98cf3bf0efb4e079b017/text/0000-compressed-nft-standard.md).

Node.js + TypeScript + MongoDB. Ported from the original Go implementation.

## Stack

- Node.js 20+
- Fastify (HTTP)
- MongoDB (standalone, no replica set)
- `@ton/core` for cell/address primitives
- `commander` for the admin CLI
- `vitest` for tests

## How to Use

### Setup

1. **Install Node.js 20+ and MongoDB.** A standalone `mongod` is enough.
2. **Install and build:**
   ```
   npm ci
   npm run build
   ```
3. **Configure the environment.** Copy `.env.example` to `.env` and set:
   - `MONGO_URI` — e.g. `mongodb://localhost:27017`
   - `MONGO_DB` — database name (defaults to `cnft`)
   - `PORT` — HTTP port
   - `ADMIN_USERNAME`, `ADMIN_PASSWORD` — basic-auth credentials for `/admin/*`
   - `DEPTH` — Merkle tree depth (max items = `2^DEPTH`, max `DEPTH` = 30)
   - `DATA_DIR` — directory for update files (e.g. `./apidata`)
   - `TONCENTER_URI` — e.g. `https://toncenter.com/api/v2/` (remove `testnet.` for mainnet)
4. **Prepare an `owners.txt` file.** One address per line. The first address gets item index 0, and so on.
5. **Initialize the database:**
   ```
   npm run ctl -- migrate
   npm run ctl -- add owners.txt
   ```
6. **Host your collection and item metadata.** Follow the [Token Data Standard](https://github.com/ton-blockchain/TEPs/blob/master/text/0064-token-data-standard.md) with a consistent per-item URI pattern (e.g. `base-uri/<index>.json`).
7. **Run the server:**
   ```
   npm start
   ```
   The server port must be publicly reachable.
8. **Rediscover items.** Hit `GET /admin/rediscover` with your admin credentials. Verify that `$DATA_DIR/upd/1.json` appears.
9. **Generate the create deeplink:**
   ```
   npm run ctl -- genupd $DATA_DIR/upd/1.json \
     <collection-owner> <collection-meta> <item-meta-prefix> \
     <royalty-base> <royalty-factor> <royalty-recipient> \
     <api-uri-including-v1>
   ```
   Example:
   ```
   npm run ctl -- genupd ./apidata/upd/1.json \
     UQDSqdhnwMllRlp0EqB4asBQiGhNWNa-9S4hPSVONLfr0WF3 \
     https://cubeworlds.club/api/nft/collection.json \
     https://cubeworlds.club/api/nft/ \
     10 100 \
     UQDSqdhnwMllRlp0EqB4asBQiGhNWNa-9S4hPSVONLfr0WF3 \
     https://cubeworlds.club/cnfts/v1
   ```
10. **Open the emitted `ton://` deeplink** and sign it from the collection owner's wallet.
11. **Set the collection address.** Hit `GET /admin/setaddr/<collection-address>` with the address printed by `genupd`.
12. **Wait for a `commited state` line in the server logs.** (The log message preserves the original spelling from the Go service for log-grep continuity.)
13. **Done.**

### Updating

1. **Prepare a `new-owners.txt` file** listing new owner addresses.
2. **Add new owners:** `npm run ctl -- add new-owners.txt`
3. **Rediscover:** `GET /admin/rediscover`
4. **Find the new update file** at `$DATA_DIR/upd/<n>.json` (e.g. `2.json`).
5. **Generate the update deeplink:**
   ```
   npm run ctl -- genupd $DATA_DIR/upd/2.json <collection-address>
   ```
6. **Open the `ton://` deeplink** and sign it.
7. **Wait for `commited state`** in the server logs.
8. **Done.**

**Note:** avoid updating during high-traffic periods. Between the on-chain confirmation and the watcher picking it up, clients may briefly see proofs that don't match the new root. Batch updates during quiet hours.

## Development

```
npm run dev:server   # tsx entrypoint with live reload
npm run dev:ctl      # tsx ctl
npm test             # vitest unit tests
npm run build        # tsc → dist/
```

### Docker

```
docker compose up --build
```

`docker-compose.yml` provisions a `mongo:7` single node alongside the API.

## License

[MIT](LICENSE)
