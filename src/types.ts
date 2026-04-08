import type { Address } from "@ton/core";
import type { Cell } from "@ton/core";

export const NODE_LENGTH = 32;
export const MAX_LEVELS = 30;

/**
 * A 32-byte Merkle node hash.
 *
 * Go parity: `types.Node` marshals to JSON as a hex string (see
 * `types/node.go` `MarshalJSON`). We replicate that here with a `toJSON`
 * method so nodes serialize identically to Go when emitted inside any
 * response or update file.
 */
export class MerkleNode {
  readonly hash: Uint8Array;

  constructor(hash: Uint8Array) {
    if (hash.length !== NODE_LENGTH) {
      throw new Error(
        `MerkleNode: expected ${NODE_LENGTH} bytes, got ${hash.length}`,
      );
    }
    this.hash = hash;
  }

  toJSON(): string {
    return Buffer.from(this.hash).toString("hex");
  }

  equals(other: MerkleNode): boolean {
    if (this.hash.length !== other.hash.length) return false;
    for (let i = 0; i < this.hash.length; i++) {
      if (this.hash[i] !== other.hash[i]) return false;
    }
    return true;
  }

  static zero(): MerkleNode {
    return new MerkleNode(new Uint8Array(NODE_LENGTH));
  }

  static fromHex(s: string): MerkleNode {
    return new MerkleNode(new Uint8Array(Buffer.from(s, "hex")));
  }
}

/**
 * A committed state of the collection as persisted in storage.
 *
 * `address` uses `@ton/core` `Address` in memory and serializes to JSON as
 * the string `"<workchain>:<hex-hash>"` to match Go's custom
 * `address/address.go` `MarshalJSON`.
 */
export type CollectionState = {
  lastIndex: bigint;
  version: number;
  root: MerkleNode;
  address: Address | null;
};

/**
 * Item metadata returned to clients. The Go `data.ItemMetadata` struct
 * marshals to JSON as `{ "owner": "<wc>:<hex>", "individual_content": <BOC> }`.
 *
 * `individualContent` is synthesized from the item index at read time
 * (snake-encoded `"<index>.json"`), mirroring Go's `makeMetadata` in
 * `provider/pg/item.go`.
 */
export type ItemMetadata = {
  owner: Address;
  individualContent: Cell;
};

/**
 * The `data.ItemData` payload shape returned inside HTTP responses.
 * Serializes as `{ metadata, data_cell, index }` to match Go.
 */
export type ItemData = {
  metadata: ItemMetadata;
  dataCell: Cell;
  index: string;
};
