import { describe, it, expect } from "vitest";
import {
  serializeUpdate,
  type CreateUpdate,
  type UpdateUpdate,
} from "../src/updates.js";
import { MerkleNode, NODE_LENGTH } from "../src/types.js";

const HEX = (b: number) => MerkleNode.fromHex(b.toString(16).padStart(2, "0").repeat(NODE_LENGTH));

describe("serializeUpdate (create)", () => {
  it("emits the top-level fields verbatim", () => {
    const upd: CreateUpdate = {
      type: "create",
      root: "ab".repeat(32),
      depth: 10,
      last_index: 99,
    };
    const s = serializeUpdate(upd);
    expect(JSON.parse(s)).toEqual(upd);
  });
});

describe("serializeUpdate (update)", () => {
  it("emits `updates` in numeric order (parity with Go map[int64]) and `hashes` string keys in lex order", () => {
    const upd: UpdateUpdate = {
      type: "update",
      root: "ff".repeat(32),
      updates: {
        "10": { index: 10, node: HEX(0xaa) },
        "2": { index: 2, node: HEX(0xbb) },
        "1": { index: 1, node: HEX(0xcc) },
      },
      hashes: {
        "foo": HEX(0x11),
        "bar": HEX(0x22),
        "baz": HEX(0x33),
      },
      new_last_index: 123,
    };
    const s = serializeUpdate(upd);
    // `updates` has integer-looking string keys. V8's JSON.stringify emits
    // these in numeric order regardless of insertion order — which matches
    // Go's encoding/json for map[int64]X (Go also sorts numerically).
    const updatesStart = s.indexOf('"updates":{');
    const k1 = s.indexOf('"1":', updatesStart);
    const k2 = s.indexOf('"2":', updatesStart);
    const k10 = s.indexOf('"10":', updatesStart);
    expect(k1).toBeGreaterThan(-1);
    expect(k2).toBeGreaterThan(k1); // 1 < 2
    expect(k10).toBeGreaterThan(k2); // 2 < 10 (numeric)

    // `hashes` keys: bar < baz < foo lexicographically.
    const hashesStart = s.indexOf('"hashes":{');
    const bar = s.indexOf('"bar":', hashesStart);
    const baz = s.indexOf('"baz":', hashesStart);
    const foo = s.indexOf('"foo":', hashesStart);
    expect(bar).toBeGreaterThan(-1);
    expect(baz).toBeGreaterThan(bar);
    expect(foo).toBeGreaterThan(baz);
  });

  it("MerkleNode values serialize as hex strings", () => {
    const upd: UpdateUpdate = {
      type: "update",
      root: "00".repeat(32),
      updates: { "1": { index: 1, node: HEX(0xab) } },
      hashes: { "2": HEX(0xcd) },
      new_last_index: 1,
    };
    const parsed = JSON.parse(serializeUpdate(upd));
    expect(parsed.updates["1"].node).toBe("ab".repeat(32));
    expect(parsed.hashes["2"]).toBe("cd".repeat(32));
  });
});
