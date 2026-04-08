import { beginCell, Cell } from "@ton/core";
import type { Address } from "@ton/core";
import { ZeroNodes } from "../hash.js";
import { CollectionState, ItemMetadata, MerkleNode } from "../types.js";
import { Storage } from "../storage.js";

/**
 * DTO mappers that produce plain, JSON-serializable values matching
 * Go's output byte-for-byte.
 *
 * Key parity rules:
 *
 * - `MerkleNode` → hex string (Go `types.Node.MarshalJSON`).
 * - `Address`    → `"<workchain>:<hex>"` (Go custom `address.Address`).
 * - `Cell`       → base64 BOC (tonutils-go `cell.Cell.MarshalJSON`).
 * - Numbers Go stringifies (`last_index`, `capacity`, item `index`) are
 *   emitted as strings.
 *
 * `@ton/core` classes don't supply matching `toJSON` methods, so each
 * mapper converts explicitly. Nothing reaches `JSON.stringify` in a
 * form where type tricks could leak.
 */

export type WireItemData = {
  metadata: { owner: string; individual_content: string };
  data_cell: string;
  index: string;
};

export type ItemsResponse = {
  items: Array<WireItemData | null>;
  last_index: string;
  root: string;
};

export type ItemResponse = {
  item: WireItemData;
  root: string;
  proof_cell: string;
};

export type StateResponse = {
  depth: number;
  capacity: string;
  last_index: string;
  root: string;
  address: { address: string } | null;
};

/** `"<workchain>:<hex>"` — matches Go `address.Address.MarshalJSON`. */
export function addressToRaw(a: Address): string {
  return `${a.workChain}:${a.hash.toString("hex")}`;
}

/** Hex string — matches Go `types.Node.MarshalJSON`. */
export function nodeToHex(n: MerkleNode): string {
  return Buffer.from(n.hash).toString("hex");
}

/** Base64-encoded BOC — matches tonutils-go `cell.Cell.MarshalJSON`. */
export function cellToBase64(c: Cell): string {
  return c.toBoc().toString("base64");
}

function itemMetadataCell(m: ItemMetadata): Cell {
  return beginCell()
    .storeAddress(m.owner)
    .storeRef(m.individualContent)
    .endCell();
}

function toWireItem(m: ItemMetadata, index: bigint): WireItemData {
  return {
    metadata: {
      owner: addressToRaw(m.owner),
      individual_content: cellToBase64(m.individualContent),
    },
    data_cell: cellToBase64(itemMetadataCell(m)),
    index: index.toString(10),
  };
}

export function toItemsResponse(
  items: Array<ItemMetadata | null>,
  from: bigint,
  state: CollectionState,
): ItemsResponse {
  return {
    items: items.map((m, i) => (m ? toWireItem(m, from + BigInt(i)) : null)),
    last_index: state.lastIndex.toString(10),
    root: nodeToHex(state.root),
  };
}

export function toItemResponse(
  item: ItemMetadata,
  index: bigint,
  proofCell: Cell,
  state: CollectionState,
): ItemResponse {
  return {
    item: toWireItem(item, index),
    root: nodeToHex(state.root),
    proof_cell: cellToBase64(proofCell),
  };
}

export function toStateResponse(
  depth: number,
  state: CollectionState,
): StateResponse {
  return {
    depth,
    capacity: (1n << BigInt(depth)).toString(10),
    last_index: state.lastIndex.toString(10),
    root: nodeToHex(state.root),
    address: state.address ? { address: addressToRaw(state.address) } : null,
  };
}

/**
 * Builds the `proof_cell` for an item at `index`. Ports Go
 * `handler.getItemInternal`: two refs — the item cell and a
 * root-ward chain of sibling-hash cells. Missing nodes fall back to
 * `ZeroNodes[i]`.
 */
export async function buildProofCell(
  storage: Storage,
  depth: number,
  index: bigint,
  version: number,
  item: ItemMetadata,
): Promise<Cell> {
  const siblings: MerkleNode[] = [];
  let nodeIndex = (1n << BigInt(depth)) + index;
  for (let i = 0; i < depth; i++) {
    nodeIndex ^= 1n;
    const node = (await storage.getNode(nodeIndex, version)) ?? ZeroNodes[i]!;
    siblings.push(node);
    nodeIndex >>= 1n;
  }

  let tree = beginCell().endCell();
  for (let i = siblings.length - 1; i >= 0; i--) {
    tree = beginCell()
      .storeBuffer(Buffer.from(siblings[i]!.hash), 32)
      .storeRef(tree)
      .endCell();
  }

  return beginCell().storeRef(itemMetadataCell(item)).storeRef(tree).endCell();
}
