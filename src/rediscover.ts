import { beginCell } from "@ton/core";
import { hashNodes, ZeroNodes } from "./hash.js";
import { CollectionState, MerkleNode } from "./types.js";
import { Storage } from "./storage.js";
import {
  AnyUpdate,
  CreateUpdate,
  NodeUpdateEntry,
  UpdateUpdate,
  recordUpdate,
} from "./updates.js";

export class NothingToRediscoverError extends Error {
  constructor() {
    super("nothing to rediscover");
    this.name = "NothingToRediscoverError";
  }
}

/**
 * Builds the Merkle leaf for an item the same way Go's
 * `data.ItemMetadata.ToCell()` + `.Hash()` does:
 *
 *   beginCell()
 *     .storeAddress(owner)
 *     .storeRef(individualContent)
 *     .endCell().hash()
 */
function itemLeaf(
  index: bigint,
  storage: Storage,
): Promise<MerkleNode> {
  return storage.getItem(index).then((item) => {
    const cell = beginCell()
      .storeAddress(item.owner)
      .storeRef(item.individualContent)
      .endCell();
    return new MerkleNode(new Uint8Array(cell.hash()));
  });
}

/**
 * For a freshly initialized collection (no prior state).
 *
 * Ports Go `handler.discoverFirst`:
 *   1. Write leaf hashes at indices [0..itemCount-1] under version=1,
 *      offset into the tree (real index = leafIdx + 2^depth).
 *   2. Walk upward, computing and writing each internal node at v=1.
 *   3. Read the root at index=1, v=1.
 *   4. Record a `create` update file and return the new state.
 */
async function discoverFirst(
  storage: Storage,
  depth: number,
  dataDir: string,
): Promise<CollectionState> {
  const count = await storage.itemCount();
  if (count === 0n) throw new Error("discoverFirst: no items");
  const version = 1;
  const offset = 1n << BigInt(depth);

  for (let i = 0n; i < count; i++) {
    const leaf = await itemLeaf(i, storage);
    await storage.setNode(i + offset, version, leaf);
  }

  await setInternalNodes(storage, depth, offset, offset - 1n + count, version);

  const root = await storage.getNode(1n, version);
  if (!root) throw new Error("discoverFirst: root missing after build");

  const state: CollectionState = {
    lastIndex: count - 1n,
    version,
    root,
    address: null,
  };

  const upd: CreateUpdate = {
    type: "create",
    root: Buffer.from(root.hash).toString("hex"),
    depth,
    last_index: Number(state.lastIndex),
  };
  await recordUpdate(dataDir, version, upd);

  return state;
}

/**
 * For an existing collection where new items have been appended.
 *
 * Ports Go `handler.rediscoverFromState`:
 *   1. Compute the new last index from the items table.
 *   2. Write new leaves at v = currentVersion + 1 (only for the newly
 *      appended indices).
 *   3. Walk upward from the first new leaf to the last, writing
 *      internal nodes that cover the new range.
 *   4. Read the new root, compute the `update` payload (updated nodes +
 *      adjacent hashes needed for on-chain proof), record and return.
 */
async function rediscoverFromState(
  storage: Storage,
  depth: number,
  dataDir: string,
  current: CollectionState,
): Promise<CollectionState> {
  const count = await storage.itemCount();
  if (count === 0n) throw new NothingToRediscoverError();
  const newLastIndex = count - 1n;
  if (newLastIndex === current.lastIndex) {
    throw new NothingToRediscoverError();
  }

  const newVersion = current.version + 1;
  const offset = 1n << BigInt(depth);

  for (let i = current.lastIndex + 1n; i <= newLastIndex; i++) {
    const leaf = await itemLeaf(i, storage);
    await storage.setNode(i + offset, newVersion, leaf);
  }

  const setNodesFrom = offset + current.lastIndex + 1n;
  const setNodesTo = offset + newLastIndex;
  await setInternalNodes(storage, depth, setNodesFrom, setNodesTo, newVersion);

  const root = await storage.getNode(1n, newVersion);
  if (!root) throw new Error("rediscover: root missing after build");

  const newState: CollectionState = {
    lastIndex: newLastIndex,
    version: newVersion,
    root,
    address: current.address,
  };

  const updatedIdxs = getNodesToUpdate(
    setNodesFrom,
    (1n << BigInt(depth + 1)) - 1n,
    depth,
    1n,
    0,
  );
  const providedIdxs = getNodesToProvide(updatedIdxs);

  const updatesMap: Record<string, NodeUpdateEntry> = {};
  for (const n of updatedIdxs) {
    const d = bitDepth(n);
    const node =
      (await storage.getNode(n, newVersion)) ?? ZeroNodes[depth - d]!;
    updatesMap[d.toString(10)] = { index: Number(n), node };
  }

  const hashes: Record<string, MerkleNode> = {};
  for (const n of providedIdxs) {
    const d = bitDepth(n);
    const node =
      (await storage.getNode(n, newVersion - 1)) ?? ZeroNodes[depth - d]!;
    hashes[n.toString(10)] = node;
  }

  const upd: UpdateUpdate = {
    type: "update",
    root: Buffer.from(root.hash).toString("hex"),
    updates: updatesMap,
    hashes,
    new_last_index: Number(newState.lastIndex),
  };
  await recordUpdate(dataDir, newVersion, upd);

  return newState;
}

/**
 * Public entrypoint used by the `/admin/rediscover` handler.
 */
export async function rediscover(
  storage: Storage,
  depth: number,
  dataDir: string,
  current: CollectionState | null,
): Promise<CollectionState> {
  if (!current || current.version === 0) {
    return discoverFirst(storage, depth, dataDir);
  }
  return rediscoverFromState(storage, depth, dataDir, current);
}

/**
 * Walks from level `depth-1` up to level 0, writing each internal node
 * that covers [nodeFrom, nodeTo] in the leaf level. Unchanged subtrees
 * are found via the `version <= N` lookup in `storage.getNode`.
 *
 * Ports Go `handler.setNodes`.
 */
async function setInternalNodes(
  storage: Storage,
  depth: number,
  nodeFrom: bigint,
  nodeTo: bigint,
  version: number,
): Promise<void> {
  let from = nodeFrom;
  let to = nodeTo;
  for (let d = depth - 1; d >= 0; d--) {
    from >>= 1n;
    to >>= 1n;
    for (let node = from; node <= to; node++) {
      const left =
        (await storage.getNode(2n * node, version)) ?? ZeroNodes[depth - d - 1]!;
      const right =
        (await storage.getNode(2n * node + 1n, version)) ??
        ZeroNodes[depth - d - 1]!;
      await storage.setNode(node, version, hashNodes(left, right));
    }
  }
}

/**
 * Pure: the set of node indices (in a binary tree rooted at 1) that
 * fully cover the leaf range [start, end]. Used by rediscovery to build
 * the `updates` map in the update file.
 *
 * Ports Go `handler.getNodesToUpdate`.
 */
export function getNodesToUpdate(
  start: bigint,
  end: bigint,
  depth: number,
  cn: bigint,
  cd: number,
): bigint[] {
  const cns = cn << BigInt(depth - cd);
  const cne = cns + (1n << BigInt(depth - cd)) - 1n;

  if (start > cne || end < cns) return [];
  if (cns >= start && cne <= end) return [cn];

  const left = getNodesToUpdate(start, end, depth, 2n * cn, cd + 1);
  const right = getNodesToUpdate(start, end, depth, 2n * cn + 1n, cd + 1);
  return [...left, ...right];
}

/**
 * Pure: given the "updated" node set, compute the sibling set that must
 * be provided from the previous version so the on-chain contract can
 * recompute the new root.
 *
 * Ports Go `handler.getNodesToProvide`.
 */
export function getNodesToProvide(nodes: bigint[]): bigint[] {
  const d = new Map<bigint, number>();
  for (const n of nodes) {
    d.set(n, 1);
    const sib = n ^ 1n;
    if (!d.has(sib)) d.set(sib, 2);
  }
  for (const n of nodes) {
    let cur = n >> 1n;
    while (cur > 1n) {
      d.set(cur, 3);
      const sib = cur ^ 1n;
      if (!d.has(sib)) d.set(sib, 2);
      cur >>= 1n;
    }
  }
  const out: bigint[] = [];
  for (const [k, v] of d) {
    if (v === 2) out.push(k);
  }
  return out;
}

/**
 * Returns the depth of a tree node index in a binary heap rooted at 1.
 * Root (index=1) → 0, children → 1, etc. Matches Go's
 * `64 - bits.LeadingZeros64(n) - 1`.
 */
function bitDepth(n: bigint): number {
  let d = 0;
  let x = n;
  while (x > 1n) {
    x >>= 1n;
    d++;
  }
  return d;
}
