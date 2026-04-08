import type { FastifyBaseLogger } from "fastify";
import { Address } from "@ton/core";
import { CollectionState } from "./types.js";
import { StateHolder } from "./state.js";
import { Storage } from "./storage.js";
import { TonCenterClient } from "./toncenter.js";

const TICK_MS = 2000;

/**
 * Background loop that reconciles pending rediscovered state with the
 * on-chain collection root.
 *
 * HTTP handlers set the watcher's public fields directly:
 *   - `/admin/rediscover` sets `pending` to the newly-computed state.
 *   - `/admin/setaddr`    sets `targetAddress`.
 *
 * When both are set, the loop polls TON Center every 2 seconds. Once
 * the on-chain root matches the pending root, the watcher commits the
 * new state to storage, swaps the `StateHolder`, logs `commited state`
 * (Go typo preserved for log-grep parity), and clears the pending
 * slot.
 *
 * The tick interval and log message are taken verbatim from Go
 * `updates/watcher.go`.
 */
export class Watcher {
  pending: CollectionState | null = null;
  targetAddress: Address | null = null;

  constructor(
    private readonly storage: Storage,
    private readonly stateHolder: StateHolder,
    private readonly toncenter: TonCenterClient,
    private readonly log: FastifyBaseLogger,
  ) {}

  async start(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      try {
        await this.tick();
      } catch (err) {
        this.log.error({ err }, "watcher iteration failed");
      }
      await sleep(TICK_MS, signal);
    }
  }

  private async tick(): Promise<void> {
    const pending = this.pending;
    const target = this.targetAddress;
    if (!pending || !target) return;

    let rootBytes: Uint8Array;
    try {
      rootBytes = await this.toncenter.getMerkleRoot(target);
    } catch (err) {
      this.log.error({ err }, "could not get merkle root");
      return;
    }

    if (!equalBytes(rootBytes, pending.root.hash)) return;

    const committed: CollectionState = { ...pending, address: target };
    await this.storage.setCurrentState(committed);
    this.stateHolder.set(committed);
    this.log.info({ version: committed.version }, "commited state");
    this.pending = null;
  }
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      signal.removeEventListener("abort", onAbort);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
