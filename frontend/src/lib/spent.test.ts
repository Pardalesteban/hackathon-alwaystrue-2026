import { afterEach, describe, expect, it } from "vitest";

import type { Cip30Api } from "./cip30";
import { clearSpent, hideSpent, isSpent, markSpent, SPENT_TTL_MS, utxoOutpoint } from "./spent";

const A = "a".repeat(64);
const B = "b".repeat(64);
// [[hash, index], output]; the output bytes are irrelevant here.
const utxo = (hash: string, indexHex: string) => `82825820${hash}${indexHex}825839ff`;

afterEach(() => clearSpent());

describe("utxoOutpoint", () => {
  it("reads small and wide indexes", () => {
    expect(utxoOutpoint(utxo(A, "00"))).toEqual({ txHash: A, index: 0 });
    expect(utxoOutpoint(utxo(A, "17"))).toEqual({ txHash: A, index: 23 });
    expect(utxoOutpoint(utxo(A, "1818"))).toEqual({ txHash: A, index: 24 });
    expect(utxoOutpoint(utxo(A, "190100"))).toEqual({ txHash: A, index: 256 });
  });
  it("gives null for another shape", () => {
    expect(utxoOutpoint("deadbeef")).toBeNull();
    expect(utxoOutpoint(`82825820${A}40`)).toBeNull();
  });
});

describe("spent registry", () => {
  it("expires", () => {
    markSpent([{ txHash: A.toUpperCase(), outputIndex: 1 }], 0);
    expect(isSpent(A, 1, 1)).toBe(true);
    expect(isSpent(A, 1, SPENT_TTL_MS)).toBe(false);
  });
});

describe("hideSpent", () => {
  const api = {
    getNetworkId: async () => 0,
    getChangeAddress: async () => "00",
    getBalance: async () => "00",
    signTx: async () => "sig",
    getUtxos: async () => [utxo(A, "00"), utxo(A, "01"), utxo(B, "00"), "zz"],
    getCollateral: async () => [utxo(A, "00")],
    experimental: { getCollateral: async () => [utxo(A, "00"), utxo(B, "00")] },
  } satisfies Cip30Api;

  it("leaves out what this page spent, keeps the rest", async () => {
    markSpent([{ txHash: A, outputIndex: 0 }]);
    const w = hideSpent(api);
    expect(await w.getUtxos()).toEqual([utxo(A, "01"), utxo(B, "00"), "zz"]);
    expect(await w.getCollateral!({ amount: "5000000" })).toEqual([]);
    expect(await w.experimental!.getCollateral!({ amount: "5000000" })).toEqual([utxo(B, "00")]);
    expect(await w.signTx("tx")).toBe("sig");
    expect(await w.getNetworkId()).toBe(0);
  });
});
