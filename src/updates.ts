import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { MerkleNode } from "./types.js";

/**
 * The two JSON shapes the operator feeds to `ctl genupd` to produce an
 * on-chain transaction. Both must match Go's `updates/types.go` exactly,
 * byte for byte, because third-party tooling (and in some deployments the
 * operator themselves) might consume them.
 *
 * Notes:
 * - `root` is hex-encoded (lowercase, no `0x` prefix).
 * - Each `MerkleNode` serializes to a hex string via its `toJSON`.
 * - `updates` and `hashes` map keys are stringified integers — Go's
 *   `map[int]` / `map[uint64]` JSON encoder stringifies keys implicitly.
 */

export type CreateUpdate = {
  type: "create";
  root: string;
  depth: number;
  last_index: number;
};

export type NodeUpdateEntry = {
  index: number;
  node: MerkleNode;
};

export type UpdateUpdate = {
  type: "update";
  root: string;
  updates: Record<string, NodeUpdateEntry>;
  hashes: Record<string, MerkleNode>;
  new_last_index: number;
};

export type AnyUpdate = CreateUpdate | UpdateUpdate;

/**
 * Writes `DATA_DIR/upd/<version>.json` containing the update payload.
 *
 * Matches Go `updates/file.go` `FileUpdateRecorder.Record`. Directory is
 * created on demand (parity with `os.MkdirAll`).
 */
export async function recordUpdate(
  dataDir: string,
  version: number,
  upd: AnyUpdate,
): Promise<void> {
  const base = join(dataDir, "upd");
  await mkdir(base, { recursive: true });
  const path = join(base, `${version}.json`);
  const body = serializeUpdate(upd) + "\n";
  await writeFile(path, body, "utf8");
}

/**
 * Serializes an update to JSON with string-sorted map keys, matching
 * Go's `encoding/json` behavior (Go sorts map keys lexicographically).
 *
 * `MerkleNode.toJSON` produces the hex string form that Go's
 * `types.Node.MarshalJSON` produces.
 */
export function serializeUpdate(upd: AnyUpdate): string {
  if (upd.type === "create") return JSON.stringify(upd);
  return JSON.stringify({
    type: upd.type,
    root: upd.root,
    updates: sortKeys(upd.updates),
    hashes: sortKeys(upd.hashes),
    new_last_index: upd.new_last_index,
  });
}

function sortKeys<T>(obj: Record<string, T>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const k of Object.keys(obj).sort()) out[k] = obj[k] as T;
  return out;
}
