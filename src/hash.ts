import { beginCell } from "@ton/core";
import { MerkleNode, MAX_LEVELS, NODE_LENGTH } from "./types.js";

/**
 * Hash two Merkle nodes into their parent.
 *
 * Port of Go `hash.Nodes` in `hash/hash.go`:
 *
 *   cell.BeginCell()
 *     .MustStoreSlice(a.Hash[:], 256)
 *     .MustStoreSlice(b.Hash[:], 256)
 *     .EndCell().Hash()
 *
 * Both hashes are stored inline (not as refs) in a single cell with 512
 * data bits. The resulting cell's representation hash is the parent.
 */
export function hashNodes(a: MerkleNode, b: MerkleNode): MerkleNode {
  const c = beginCell()
    .storeBuffer(Buffer.from(a.hash), NODE_LENGTH)
    .storeBuffer(Buffer.from(b.hash), NODE_LENGTH)
    .endCell();
  return new MerkleNode(new Uint8Array(c.hash()));
}

/**
 * `ZeroNodes[i]` is the root of a full subtree of depth `i` whose leaves
 * are all zero. Used as the default when a node is missing from storage.
 *
 * Matches Go `hash.ZeroNodes` init: start with the all-zero leaf, then
 * iteratively hash a node with itself for each level.
 */
export const ZeroNodes: readonly MerkleNode[] = (() => {
  const out: MerkleNode[] = [MerkleNode.zero()];
  for (let i = 1; i < MAX_LEVELS; i++) {
    out.push(hashNodes(out[i - 1]!, out[i - 1]!));
  }
  return out;
})();
