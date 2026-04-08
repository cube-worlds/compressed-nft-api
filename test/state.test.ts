import { describe, it, expect } from "vitest";
import { StateHolder, emptyState } from "../src/state.js";
import { MerkleNode } from "../src/types.js";

describe("emptyState", () => {
  it("returns a zeroed state with version 0 and no address", () => {
    const s = emptyState();
    expect(s.lastIndex).toBe(0n);
    expect(s.version).toBe(0);
    expect(s.address).toBeNull();
    expect(s.root.equals(MerkleNode.zero())).toBe(true);
  });
});

describe("StateHolder", () => {
  it("get() returns the initial state and set() replaces it atomically", () => {
    const holder = new StateHolder(emptyState());
    const first = holder.get();
    expect(first.version).toBe(0);

    const next = { ...first, version: 7, lastIndex: 42n };
    holder.set(next);
    expect(holder.get()).toBe(next); // same reference
    expect(holder.get().version).toBe(7);
    expect(holder.get().lastIndex).toBe(42n);
  });
});
