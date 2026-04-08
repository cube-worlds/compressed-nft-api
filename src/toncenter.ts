import { Address } from "@ton/core";

/**
 * Thin `fetch`-based wrapper around TON Center's `runGetMethod`
 * endpoint. We only need one method — reading the collection's on-chain
 * Merkle root — so there's no reason to pull in a full SDK.
 */
export class TonCenterClient {
  constructor(private readonly baseUri: string) {}

  /**
   * Calls `runGetMethod` with the contract's `get_merkle_root` getter
   * and returns the root as a 32-byte buffer.
   *
   * Ports Go `updates/watcher.go` `getMerkleRoot`. The stack element is
   * a numeric string (decimal or `0x…`); we parse it as a bigint and
   * emit it as a 32-byte big-endian buffer so it can be byte-compared
   * with the pending root.
   */
  async getMerkleRoot(addr: Address): Promise<Uint8Array> {
    const body = JSON.stringify({
      address: addr.toString(),
      method: "get_merkle_root",
      stack: [],
    });
    const res = await fetch(`${this.baseUri}runGetMethod`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });
    if (!res.ok) throw new Error(`toncenter HTTP ${res.status}`);
    const j = (await res.json()) as {
      ok: boolean;
      result?: { stack?: unknown[] };
    };
    if (!j.ok) throw new Error("toncenter response not ok");
    const stack = j.result?.stack;
    if (!Array.isArray(stack) || stack.length === 0) {
      throw new Error("toncenter: empty stack");
    }
    const first = stack[0];
    if (!Array.isArray(first) || first.length < 2) {
      throw new Error("toncenter: bad stack element");
    }
    const raw = first[1];
    if (typeof raw !== "string") {
      throw new Error("toncenter: stack value not a string");
    }
    // BigInt accepts both decimal and `0x…` forms, matching Go's
    // `big.Int.SetString(s, 0)`.
    const n = BigInt(raw);
    return bigIntTo32Bytes(n);
  }
}

function bigIntTo32Bytes(n: bigint): Uint8Array {
  if (n < 0n) throw new Error("bigIntTo32Bytes: negative");
  const out = new Uint8Array(32);
  let x = n;
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(x & 0xffn);
    x >>= 8n;
  }
  if (x !== 0n) throw new Error("bigIntTo32Bytes: overflow");
  return out;
}
