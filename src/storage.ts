import {
  Binary,
  Collection,
  Db,
  Long,
  MongoClient,
  MongoServerError,
} from "mongodb";
import { Address, beginCell } from "@ton/core";
import {
  CollectionState,
  ItemMetadata,
  MerkleNode,
  NODE_LENGTH,
} from "./types.js";

/** Mongo document shapes. */
type ItemDoc = { _id: number; owner: string };
type NodeId = { index: Long; version: number };
type NodeDoc = { _id: NodeId; hash: Binary };
type StateDoc = {
  _id: "current";
  lastIndex: Long;
  version: number;
  rootHash: Binary;
  address: string | null;
};

export class DuplicateOwnerError extends Error {
  constructor(owner: string) {
    super(`duplicate owner: ${owner}`);
    this.name = "DuplicateOwnerError";
  }
}

export class NotFoundError extends Error {
  constructor(what: string) {
    super(`not found: ${what}`);
    this.name = "NotFoundError";
  }
}

/**
 * Single storage class wrapping the whole MongoDB backend. Replaces Go's
 * separate `provider.ItemProvider` / `NodeProvider` / `StateProvider`
 * interfaces — we only have one backend and one implementation.
 */
export class Storage {
  readonly client: MongoClient;
  private readonly db: Db;
  private readonly items: Collection<ItemDoc>;
  private readonly nodes: Collection<NodeDoc>;
  private readonly state: Collection<StateDoc>;

  constructor(client: MongoClient, dbName: string) {
    this.client = client;
    this.db = client.db(dbName);
    this.items = this.db.collection<ItemDoc>("items");
    this.nodes = this.db.collection<NodeDoc>("nodes");
    this.state = this.db.collection<StateDoc>("state");
  }

  static async connect(uri: string, dbName: string): Promise<Storage> {
    const client = new MongoClient(uri);
    await client.connect();
    return new Storage(client, dbName);
  }

  async close(): Promise<void> {
    await this.client.close();
  }

  /**
   * Creates the indexes required by this schema. Idempotent.
   *
   * - `items.owner` unique → enforces the same constraint as Postgres
   *   `UNIQUE (owner)` and powers the `/v1/address/:address` reverse
   *   lookup.
   * - `nodes._id.index` asc / `_id.version` desc → makes the
   *   "latest version at or below N" query a single index seek. This
   *   mirrors Go `provider/pg/node.go` which does
   *   `WHERE index = $1 AND version <= $2 ORDER BY version DESC LIMIT 1`.
   */
  async ensureIndexes(): Promise<void> {
    await this.items.createIndex({ owner: 1 }, { unique: true });
    await this.nodes.createIndex({ "_id.index": 1, "_id.version": -1 });
  }

  // ── items ────────────────────────────────────────────────────────────

  async itemCount(): Promise<bigint> {
    const n = await this.items.estimatedDocumentCount();
    // estimatedDocumentCount is fine for a single-writer collection and
    // is much faster than countDocuments; Go uses `SELECT COUNT(*)` which
    // is accurate but slow on large tables — we accept the tradeoff.
    return BigInt(n);
  }

  private static synthMetadata(index: bigint, owner: Address): ItemMetadata {
    const individualContent = beginCell()
      .storeStringTail(`${index.toString(10)}.json`)
      .endCell();
    return { owner, individualContent };
  }

  async getItem(index: bigint): Promise<ItemMetadata> {
    const n = Number(index);
    const doc = await this.items.findOne({ _id: n });
    if (!doc) throw new NotFoundError(`item ${index}`);
    return Storage.synthMetadata(index, Address.parse(doc.owner));
  }

  /**
   * Returns exactly `count` entries, padding missing indices (and any
   * tail beyond the last stored item) with `null`. Mirrors Go
   * `GetItems` in `provider/pg/item.go`.
   */
  async getItems(
    from: bigint,
    count: bigint,
  ): Promise<Array<ItemMetadata | null>> {
    const fromN = Number(from);
    const endN = Number(from + count);
    const cursor = this.items
      .find({ _id: { $gte: fromN, $lt: endN } })
      .sort({ _id: 1 });

    const out: Array<ItemMetadata | null> = [];
    let require = fromN;
    for await (const doc of cursor) {
      while (require < doc._id) {
        out.push(null);
        require++;
      }
      out.push(
        Storage.synthMetadata(BigInt(doc._id), Address.parse(doc.owner)),
      );
      require = doc._id + 1;
    }
    while (out.length < Number(count)) out.push(null);
    return out;
  }

  async getIndex(owner: string): Promise<bigint> {
    const doc = await this.items.findOne({ owner });
    if (!doc) throw new NotFoundError(`owner ${owner}`);
    return BigInt(doc._id);
  }

  /**
   * Appends addresses from an owners file, assigning sequential indices
   * starting from the current item count. Duplicate owners are skipped
   * with a stderr message — matches Go `ctl add`. Any other error throws.
   */
  async addOwners(
    addresses: string[],
    onSkip: (owner: string) => void = () => {},
    onAdded: (owner: string, index: bigint) => void = () => {},
  ): Promise<void> {
    let index = Number(await this.itemCount());
    for (const owner of addresses) {
      try {
        await this.items.insertOne({ _id: index, owner });
        onAdded(owner, BigInt(index));
        index++;
      } catch (err) {
        if (err instanceof MongoServerError && err.code === 11000) {
          onSkip(owner);
          continue;
        }
        throw err;
      }
    }
  }

  // ── nodes ────────────────────────────────────────────────────────────

  /**
   * Returns the newest node at `index` with `version <= version`, or
   * `null` if none exists. Mirrors Go's
   * `SELECT hash FROM nodes WHERE index = $1 AND version <= $2
   *    ORDER BY version DESC LIMIT 1`.
   *
   * This is essential to rediscovery: unchanged subtrees are only stored
   * at the version at which they were first computed, and lookups at a
   * later version fall back to the most recent prior version. The
   * compound index `{ "_id.index": 1, "_id.version": -1 }` makes this
   * a single index seek.
   */
  async getNode(index: bigint, version: number): Promise<MerkleNode | null> {
    const doc = await this.nodes.findOne(
      {
        "_id.index": Long.fromBigInt(index),
        "_id.version": { $lte: version },
      },
      { sort: { "_id.version": -1 } },
    );
    if (!doc) return null;
    return new MerkleNode(new Uint8Array(doc.hash.buffer));
  }

  async setNode(
    index: bigint,
    version: number,
    node: MerkleNode,
  ): Promise<void> {
    if (node.hash.length !== NODE_LENGTH) {
      throw new Error("setNode: bad hash length");
    }
    await this.nodes.updateOne(
      { _id: { index: Long.fromBigInt(index), version } },
      { $set: { hash: new Binary(Buffer.from(node.hash)) } },
      { upsert: true },
    );
  }

  // ── state ────────────────────────────────────────────────────────────

  async getCurrentState(): Promise<CollectionState | null> {
    const doc = await this.state.findOne({ _id: "current" });
    if (!doc) return null;
    return {
      lastIndex: doc.lastIndex.toBigInt(),
      version: doc.version,
      root: new MerkleNode(new Uint8Array(doc.rootHash.buffer)),
      address: doc.address ? Address.parse(doc.address) : null,
    };
  }

  async setCurrentState(s: CollectionState): Promise<void> {
    await this.state.updateOne(
      { _id: "current" },
      {
        $set: {
          lastIndex: Long.fromBigInt(s.lastIndex),
          version: s.version,
          rootHash: new Binary(Buffer.from(s.root.hash)),
          address: s.address ? s.address.toString() : null,
        },
      },
      { upsert: true },
    );
  }
}
