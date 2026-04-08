import { CollectionState, MerkleNode } from "./types.js";

/**
 * Holds the currently-published collection state in memory. HTTP read
 * handlers consult this for every request, so the getter is the hot
 * path.
 *
 * Concurrency note: no locks. Node.js is single-threaded per event loop,
 * and state updates are whole-reference swaps of a private field, so
 * reads never observe a partially-updated value. Do NOT touch this class
 * from `worker_threads` or across cluster workers without reworking the
 * design.
 */
export class StateHolder {
  #current: CollectionState;

  constructor(initial: CollectionState) {
    this.#current = initial;
  }

  get(): CollectionState {
    return this.#current;
  }

  set(next: CollectionState): void {
    this.#current = next;
  }
}

/**
 * Initial empty state, used on first boot when Mongo has no `state`
 * document. Matches Go's `provider/file/state.go` behavior of returning
 * an empty `types.State{}` when `state.json` doesn't exist.
 */
export function emptyState(): CollectionState {
  return {
    lastIndex: 0n,
    version: 0,
    root: MerkleNode.zero(),
    address: null,
  };
}
