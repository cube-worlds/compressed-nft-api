import { describe, it, expect } from "vitest";
import { hashNodes, ZeroNodes } from "../src/hash.js";
import { MerkleNode, MAX_LEVELS, NODE_LENGTH } from "../src/types.js";

describe("hashNodes", () => {
  it("is deterministic for identical inputs", () => {
    const a = MerkleNode.fromHex("11".repeat(NODE_LENGTH));
    const b = MerkleNode.fromHex("22".repeat(NODE_LENGTH));
    const first = hashNodes(a, b);
    const second = hashNodes(a, b);
    expect(first.equals(second)).toBe(true);
  });

  it("produces a 32-byte digest", () => {
    const h = hashNodes(MerkleNode.zero(), MerkleNode.zero());
    expect(h.hash.length).toBe(NODE_LENGTH);
  });

  it("is order-sensitive (hash(a,b) != hash(b,a))", () => {
    const a = MerkleNode.fromHex("01" + "00".repeat(NODE_LENGTH - 1));
    const b = MerkleNode.fromHex("02" + "00".repeat(NODE_LENGTH - 1));
    expect(hashNodes(a, b).equals(hashNodes(b, a))).toBe(false);
  });
});

describe("ZeroNodes", () => {
  it("has MAX_LEVELS entries", () => {
    expect(ZeroNodes.length).toBe(MAX_LEVELS);
  });

  it("ZeroNodes[0] is the all-zero leaf", () => {
    expect(ZeroNodes[0]!.equals(MerkleNode.zero())).toBe(true);
  });

  it("ZeroNodes[i] = hashNodes(ZeroNodes[i-1], ZeroNodes[i-1])", () => {
    for (let i = 1; i < MAX_LEVELS; i++) {
      const expected = hashNodes(ZeroNodes[i - 1]!, ZeroNodes[i - 1]!);
      expect(ZeroNodes[i]!.equals(expected)).toBe(true);
    }
  });
});
