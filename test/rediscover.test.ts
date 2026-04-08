import { describe, it, expect } from "vitest";
import {
  getNodesToUpdate,
  getNodesToProvide,
} from "../src/rediscover.js";

describe("getNodesToUpdate", () => {
  // depth=2 → 4 leaves at heap indices [4..7], capacity = 4.
  it("full leaf range collapses to the root", () => {
    expect(getNodesToUpdate(4n, 7n, 2, 1n, 0)).toEqual([1n]);
  });

  it("right half of a depth-2 tree collapses to node 3", () => {
    expect(getNodesToUpdate(6n, 7n, 2, 1n, 0)).toEqual([3n]);
  });

  it("single leaf keeps a single leaf index", () => {
    expect(getNodesToUpdate(5n, 5n, 2, 1n, 0)).toEqual([5n]);
  });

  it("depth=3, appending leaves [10,11] then everything-after covers heap 5+3", () => {
    // heap indices 8..15. new range starts at 10; end is full tree end (15).
    // Node 5 covers leaves [10,11]; node 3 covers [12..15]. Order: left, then right.
    expect(getNodesToUpdate(10n, 15n, 3, 1n, 0)).toEqual([5n, 3n]);
  });

  it("returns empty when the range is entirely outside the current subtree", () => {
    // subtree rooted at cn=2 covers [4,5]; asking about [6,7] → empty.
    expect(getNodesToUpdate(6n, 7n, 2, 2n, 1)).toEqual([]);
  });
});

describe("getNodesToProvide", () => {
  it("single updated leaf needs its sibling + its ancestor's sibling", () => {
    // update [5]: siblings needed = {4, 3}
    const out = getNodesToProvide([5n]);
    expect(new Set(out)).toEqual(new Set([4n, 3n]));
  });

  it("updating an internal node only needs its direct sibling", () => {
    expect(getNodesToProvide([3n])).toEqual([2n]);
  });

  it("updating every leaf of a depth-2 tree needs nothing", () => {
    expect(getNodesToProvide([4n, 5n, 6n, 7n])).toEqual([]);
  });

  it("depth-3 append of [5,3] only needs [4] — node 2 is recomputable on-chain", () => {
    // Updated = [5, 3]. Walk:
    //   n=5: sibling 4 marked as provide, 2 tentatively marked as provide (sib of 3).
    //   n=3: sibling 2 marked (already), 1 ancestor (stops at root).
    // Then ancestor pass:
    //   n=5: cur=2 → 2 marked ancestor (value=3), overwriting its provide state.
    //   n=3: cur=1, stops.
    // So `2` becomes an ancestor of updates (recomputable from its children
    // 4 and 5), and the only provider we need from the previous version is 4.
    expect(getNodesToProvide([5n, 3n])).toEqual([4n]);
  });
});
