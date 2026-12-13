import { describe, expect, it } from "vitest";

import { createProvider, retryableStatus, StrictBlockfrostProvider } from "./providers.js";

const ADDR = "addr_test1wpsc2fjltudskr9zkudts2kqh4ghrufs69haedvle6j0g9qdvar2l";

type Reply = { status: number; data?: unknown } | { fail: number | undefined };

/** A provider whose HTTP answers are scripted, one per request. */
function scripted(replies: Reply[]) {
  const p = new StrictBlockfrostProvider("https://example.invalid/api/v0");
  p.retryDelaysMs = [1, 1];
  const asked: string[] = [];
  const internals = p as unknown as {
    _axiosInstance: { get(url: string): Promise<unknown> };
    toUTxO(u: unknown, h: string): Promise<unknown>;
  };
  internals._axiosInstance = {
    async get(url: string) {
      asked.push(url);
      const r = replies.shift();
      if (!r) throw new Error("unexpected request");
      if ("fail" in r) throw Object.assign(new Error("request failed"), { response: r.fail ? { status: r.fail } : undefined });
      return r;
    },
  };
  internals.toUTxO = async (u: unknown, h: string) => ({ input: { txHash: h }, raw: u });
  return { p, asked };
}

describe("StrictBlockfrostProvider", () => {
  it("is what Blockfrost and Demeter use", () => {
    expect(createProvider({ kind: "demeter", url: "https://k.cardano-preprod.blockfrost-m1.demeter.run/api/v0" })).toBeInstanceOf(
      StrictBlockfrostProvider,
    );
    expect(createProvider({ kind: "blockfrost", projectId: "preprodabc" })).toBeInstanceOf(StrictBlockfrostProvider);
  });

  it("pages through the UTxOs, filtered by asset", async () => {
    const { p, asked } = scripted([
      { status: 200, data: [{ tx_hash: "a" }, { tx_hash: "b" }] },
      { status: 200, data: [{ tx_hash: "c" }] },
      { status: 200, data: [] },
    ]);
    const utxos = await p.fetchAddressUTxOs(ADDR, "ab12");
    expect(utxos.map((u) => u.input.txHash)).toEqual(["a", "b", "c"]);
    expect(asked[0]).toBe(`addresses/${ADDR}/utxos/ab12?page=1`);
    expect(asked).toHaveLength(3);
  });

  it("reads a 404 as an address with no UTxOs", async () => {
    const { p } = scripted([{ fail: 404 }]);
    expect(await p.fetchAddressUTxOs(ADDR)).toEqual([]);
  });

  it("retries a rate limit, a server or a network error", async () => {
    const { p, asked } = scripted([{ fail: 429 }, { fail: undefined }, { status: 200, data: [{ tx_hash: "a" }] }, { status: 200, data: [] }]);
    expect((await p.fetchAddressUTxOs(ADDR)).map((u) => u.input.txHash)).toEqual(["a"]);
    expect(asked).toHaveLength(4);
  });

  it("throws instead of answering empty when it keeps failing", async () => {
    const { p } = scripted([{ fail: 429 }, { fail: 503 }, { fail: 429 }]);
    await expect(p.fetchAddressUTxOs(ADDR)).rejects.toThrow(/HTTP 429/);
    const forbidden = scripted([{ fail: 403 }]);
    await expect(forbidden.p.fetchAddressUTxOs(ADDR)).rejects.toThrow(/HTTP 403/);
  });

  it("knows what is worth retrying", () => {
    expect([undefined, 429, 500, 503].map(retryableStatus)).toEqual([true, true, true, true]);
    expect([400, 403, 404].map(retryableStatus)).toEqual([false, false, false]);
  });
});
