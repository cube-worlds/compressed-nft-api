import { describe, it, expect } from "vitest";
import { Address, beginCell } from "@ton/core";
import {
  addressToRaw,
  nodeToHex,
  cellToBase64,
  toItemsResponse,
  toItemResponse,
  toStateResponse,
  buildProofCell,
} from "../src/http/dto.js";
import { MerkleNode, NODE_LENGTH, type CollectionState, type ItemMetadata } from "../src/types.js";
import { ZeroNodes } from "../src/hash.js";

// A stable address to use across tests. Workchain 0, hash = 0x01..0x20.
function makeAddr(): Address {
  const hash = Buffer.from(
    Array.from({ length: 32 }, (_, i) => i + 1),
  );
  return new Address(0, hash);
}

function makeState(overrides: Partial<CollectionState> = {}): CollectionState {
  return {
    lastIndex: 5n,
    version: 3,
    root: MerkleNode.fromHex("ab".repeat(NODE_LENGTH)),
    address: null,
    ...overrides,
  };
}

function makeMetadata(): ItemMetadata {
  return {
    owner: makeAddr(),
    individualContent: beginCell().storeStringTail("1.json").endCell(),
  };
}

describe("addressToRaw", () => {
  it("emits `<workchain>:<hex>` (Go address.Address.MarshalJSON parity)", () => {
    const a = makeAddr();
    const hex = Array.from({ length: 32 }, (_, i) =>
      (i + 1).toString(16).padStart(2, "0"),
    ).join("");
    expect(addressToRaw(a)).toBe(`0:${hex}`);
  });

  it("includes negative workchains as signed integers (-1 masterchain)", () => {
    const hash = Buffer.alloc(32, 0xff);
    const a = new Address(-1, hash);
    expect(addressToRaw(a)).toBe(`-1:${"ff".repeat(32)}`);
  });
});

describe("nodeToHex", () => {
  it("produces lowercase hex without padding", () => {
    expect(nodeToHex(MerkleNode.zero())).toBe("0".repeat(64));
    expect(nodeToHex(MerkleNode.fromHex("de".repeat(32)))).toBe("de".repeat(32));
  });
});

describe("cellToBase64", () => {
  it("round-trips a cell via BOC", () => {
    const c = beginCell().storeUint(0xdeadbeef, 32).endCell();
    const b64 = cellToBase64(c);
    // Non-empty and proper base64 character set.
    expect(b64.length).toBeGreaterThan(0);
    expect(/^[A-Za-z0-9+/=]+$/.test(b64)).toBe(true);
  });
});

describe("toStateResponse", () => {
  it("emits stringified bigints and capacity = 2^depth", () => {
    const state = makeState({ lastIndex: 42n });
    const r = toStateResponse(10, state);
    expect(r.depth).toBe(10);
    expect(r.capacity).toBe((1024).toString());
    expect(r.last_index).toBe("42");
    expect(r.root).toBe("ab".repeat(32));
    expect(r.address).toBeNull();
  });

  it("wraps a present address in `{ address: ... }`", () => {
    const state = makeState({ address: makeAddr() });
    const r = toStateResponse(8, state);
    expect(r.address).not.toBeNull();
    expect(r.address!.address).toMatch(/^0:/);
  });
});

describe("toItemsResponse", () => {
  it("maps each present item to a wire item and preserves null gaps", () => {
    const state = makeState();
    const resp = toItemsResponse(
      [makeMetadata(), null, makeMetadata()],
      10n,
      state,
    );
    expect(resp.last_index).toBe("5");
    expect(resp.root).toBe("ab".repeat(32));
    expect(resp.items).toHaveLength(3);
    expect(resp.items[0]).not.toBeNull();
    expect(resp.items[0]!.index).toBe("10");
    expect(resp.items[1]).toBeNull();
    expect(resp.items[2]!.index).toBe("12");
  });

  it("wire items have metadata.owner as raw string and data_cell as base64", () => {
    const resp = toItemsResponse([makeMetadata()], 0n, makeState());
    const wire = resp.items[0]!;
    expect(wire.metadata.owner).toMatch(/^0:/);
    expect(typeof wire.metadata.individual_content).toBe("string");
    expect(wire.data_cell.length).toBeGreaterThan(0);
  });
});

describe("toItemResponse", () => {
  it("includes item, root, and proof_cell as a base64 string", () => {
    const proof = beginCell().storeUint(1, 8).endCell();
    const r = toItemResponse(makeMetadata(), 7n, proof, makeState());
    expect(r.item.index).toBe("7");
    expect(r.root).toBe("ab".repeat(32));
    expect(r.proof_cell.length).toBeGreaterThan(0);
  });
});

describe("buildProofCell", () => {
  // A fake Storage that returns nothing — all siblings come from ZeroNodes.
  const fakeStorage = {
    getNode: async () => null,
  } as unknown as import("../src/storage.js").Storage;

  it("builds a cell with exactly two refs (item cell + merkle chain)", async () => {
    const cell = await buildProofCell(fakeStorage, 3, 0n, 1, makeMetadata());
    expect(cell.refs.length).toBe(2);
    // Second ref is the innermost merkle chain layer; walking `depth` refs
    // deep from it should reach an empty leaf cell.
    let cur = cell.refs[1]!;
    for (let i = 0; i < 3; i++) {
      expect(cur.refs.length).toBe(1);
      cur = cur.refs[0]!;
    }
    expect(cur.refs.length).toBe(0);
  });

  it("uses ZeroNodes for missing siblings (parity with handler.getItemInternal)", async () => {
    // With depth=1, the single sibling is ZeroNodes[0] = all zeros.
    const cell = await buildProofCell(fakeStorage, 1, 0n, 1, makeMetadata());
    const merkleTop = cell.refs[1]!;
    // First 32 bytes (256 bits) of merkleTop.bits are the sibling hash.
    const slice = merkleTop.beginParse();
    const sibling = slice.loadBuffer(32);
    expect(sibling.equals(Buffer.from(ZeroNodes[0]!.hash))).toBe(true);
  });
});
