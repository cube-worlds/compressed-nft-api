import { describe, it, expect } from "vitest";
import { MerkleNode, NODE_LENGTH, MAX_LEVELS } from "../src/types.js";

describe("MerkleNode", () => {
  it("rejects wrong-length buffers", () => {
    expect(() => new MerkleNode(new Uint8Array(31))).toThrow(/32 bytes/);
    expect(() => new MerkleNode(new Uint8Array(33))).toThrow(/32 bytes/);
  });

  it("zero() returns 32 zero bytes", () => {
    const z = MerkleNode.zero();
    expect(z.hash.length).toBe(NODE_LENGTH);
    expect(Buffer.from(z.hash).toString("hex")).toBe("0".repeat(64));
  });

  it("fromHex round-trips through toJSON", () => {
    const hex = "aa".repeat(NODE_LENGTH);
    const n = MerkleNode.fromHex(hex);
    expect(n.toJSON()).toBe(hex);
  });

  it("toJSON emits lowercase hex (Go types.Node.MarshalJSON parity)", () => {
    const bytes = new Uint8Array(NODE_LENGTH);
    bytes[0] = 0xab;
    bytes[31] = 0xcd;
    const n = new MerkleNode(bytes);
    // JSON.stringify uses toJSON, wrapping in quotes
    expect(JSON.stringify(n)).toBe(
      `"ab${"00".repeat(30)}cd"`,
    );
  });

  it("equals compares by byte content, not reference", () => {
    const a = MerkleNode.fromHex("ff".repeat(NODE_LENGTH));
    const b = MerkleNode.fromHex("ff".repeat(NODE_LENGTH));
    const c = MerkleNode.fromHex("00".repeat(NODE_LENGTH));
    expect(a.equals(b)).toBe(true);
    expect(a.equals(c)).toBe(false);
  });

  it("MAX_LEVELS is 30 (parity with Go hash.MAX_LEVELS)", () => {
    expect(MAX_LEVELS).toBe(30);
  });
});
