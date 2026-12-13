// UTxOs this page already spent, kept out of what the browser wallet offers.
//
// The app submits through the chain provider, not through the wallet, so the
// wallet only learns that a UTxO is gone when it syncs again, which can take a
// while. Until then its getUtxos() and getCollateral() still list the inputs
// of the transaction just sent, and a second transaction built on them is
// refused by the ledger (BadInputsUTxO). The wrapped API filters them out.

import type { Cip30Api } from "./cip30";

/** How long a spent outpoint is hidden: far longer than any wallet's sync. */
export const SPENT_TTL_MS = 15 * 60_000;

const spent = new Map<string, number>();

const key = (txHash: string, index: number) => `${txHash.toLowerCase()}#${index}`;

/** Remember the inputs of a transaction the network took. */
export function markSpent(inputs: readonly { txHash: string; outputIndex: number }[], now = Date.now()): void {
  for (const input of inputs) spent.set(key(input.txHash, input.outputIndex), now + SPENT_TTL_MS);
}

export function isSpent(txHash: string, index: number, now = Date.now()): boolean {
  const k = key(txHash, index);
  const until = spent.get(k);
  if (until === undefined) return false;
  if (until <= now) {
    spent.delete(k);
    return false;
  }
  return true;
}

/** Forget everything (tests). */
export function clearSpent(): void {
  spent.clear();
}

/**
 * The outpoint of a CIP-30 UTxO (CBOR hex of `[[tx_hash, index], output]`),
 * or null when it is not in that shape.
 */
export function utxoOutpoint(hex: string): { txHash: string; index: number } | null {
  const h = hex.toLowerCase();
  // array(2), array(2), bytes(32)
  if (!h.startsWith("82825820") || h.length < 8 + 64 + 2) return null;
  const txHash = h.slice(8, 72);
  const head = parseInt(h.slice(72, 74), 16);
  if (Number.isNaN(head) || head >> 5 !== 0) return null; // unsigned int
  const info = head & 0x1f;
  if (info < 24) return { txHash, index: info };
  const width = info === 24 ? 2 : info === 25 ? 4 : info === 26 ? 8 : 0;
  if (width === 0 || h.length < 74 + width) return null;
  const index = parseInt(h.slice(74, 74 + width), 16);
  return Number.isNaN(index) ? null : { txHash, index };
}

function withoutSpent(list: string[] | null | undefined): string[] | null | undefined {
  if (!Array.isArray(list)) return list;
  return list.filter((hex) => {
    const at = utxoOutpoint(hex);
    return at === null || !isSpent(at.txHash, at.index);
  });
}

/**
 * The wallet API with the UTxOs this page already spent left out of
 * getUtxos() and getCollateral(); everything else is the wallet's own.
 */
export function hideSpent(api: Cip30Api): Cip30Api {
  const wrapped: Cip30Api = Object.create(api);
  const bind = <F extends (...args: never[]) => unknown>(f: F | undefined, self: unknown) =>
    f === undefined ? undefined : (f.bind(self) as F);
  const getUtxos = bind(api.getUtxos, api)!;
  wrapped.getUtxos = async () => withoutSpent(await getUtxos());
  const getCollateral = bind(api.getCollateral, api);
  if (getCollateral) wrapped.getCollateral = async (params) => withoutSpent(await getCollateral(params));
  const experimental = api.experimental;
  const expCollateral = bind(experimental?.getCollateral, experimental);
  if (experimental && expCollateral) {
    wrapped.experimental = Object.assign(Object.create(experimental), {
      getCollateral: async (params: { amount: string }) => withoutSpent(await expCollateral(params)),
    });
  }
  // Methods read through the prototype keep the wallet as `this`.
  for (const name of ["getNetworkId", "getChangeAddress", "getBalance", "signTx", "submitTx", "getUsedAddresses", "getUnusedAddresses", "getRewardAddresses", "signData", "getExtensions"]) {
    const f = (api as unknown as Record<string, unknown>)[name];
    if (typeof f === "function") (wrapped as unknown as Record<string, unknown>)[name] = f.bind(api);
  }
  return wrapped;
}
