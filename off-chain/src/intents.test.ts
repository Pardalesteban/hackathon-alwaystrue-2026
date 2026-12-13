import { pubKeyAddress, scriptAddress, serializeAddressObj } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import {
  AGENT_WALLET_METADATA_LABEL,
  type ChainTx,
  type ChainTxIo,
  checkReason,
  chunkUtf8,
  classifyHistory,
  classifyIntents,
  decodeMessage,
  encodeMessage,
  type IntentContext,
  isAuthenticIntent,
  isAuthenticReject,
  isAuthenticWalletSpend,
  joinChunks,
  blockfrostHistory,
  koiosHistory,
  MAX_REASON_BYTES,
} from "./intents.js";

// Offline: metadata codecs, and the authentication rules over fetched tx data.

const h = (byte: string) => byte.repeat(28);
const OWNER = h("01");
const AGENT = h("02");
const STRANGER = h("04");
const POLICY = h("aa");
const OTHER_POLICY = h("bb");
const NFT = "cd".repeat(32);
const ctx: IntentContext = { policyId: POLICY, nftUnit: POLICY + NFT, agent: AGENT, owner: OWNER };

const addr = (key: string, stake = h("06")) => serializeAddressObj(pubKeyAddress(key, stake), 0);
const ownerAddr = addr(OWNER);
const agentAddr = addr(AGENT);
const strangerAddr = addr(STRANGER);
const shop = addr(h("03"));
const walletAddr = serializeAddressObj(scriptAddress(POLICY), 0);

/** What a JSON API returns for metadata: bigints become numbers. */
const asJson = (value: unknown) =>
  JSON.parse(JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? Number(v) : v)));

const io = (address: string, lovelace: bigint, extra: Record<string, bigint> = {}): ChainTxIo => ({
  address,
  txHash: "ee".repeat(32),
  outputIndex: 0,
  amount: [
    { unit: "lovelace", quantity: lovelace.toString() },
    ...Object.entries(extra).map(([unit, q]) => ({ unit, quantity: q.toString() })),
  ],
});

const tx = (
  n: number,
  inputs: ChainTxIo[],
  outputs: ChainTxIo[],
  message?: Parameters<typeof encodeMessage>[0],
  extra: Partial<ChainTx> = {},
): ChainTx => ({
  txHash: n.toString(16).padStart(64, "0"),
  blockTime: 1_700_000_000_000 + n * 1000,
  inputs,
  outputs,
  metadata: message ? { [String(AGENT_WALLET_METADATA_LABEL)]: asJson(encodeMessage(message)) } : {},
  ...extra,
});

const ADA = 1_000_000n;
const state = (lovelace: bigint) => io(walletAddr, lovelace, { [POLICY + NFT]: 1n });

describe("chunkUtf8 / joinChunks", () => {
  it("splits at 64 bytes and joins back", () => {
    const text = "a".repeat(150);
    const chunks = chunkUtf8(text);
    expect(chunks.map((c) => c.length)).toEqual([64, 64, 22]);
    expect(joinChunks(chunks)).toBe(text);
  });

  it("never splits a multi-byte character", () => {
    const text = "ñ".repeat(40) + "€".repeat(30); // 2-byte and 3-byte characters
    const chunks = chunkUtf8(text);
    for (const c of chunks) expect(new TextEncoder().encode(c).length).toBeLessThanOrEqual(64);
    expect(chunks.join("")).toBe(text);
  });

  it("keeps the empty string as one chunk; rejects non-strings", () => {
    expect(chunkUtf8("")).toEqual([""]);
    expect(joinChunks("x")).toBe("x");
    expect(joinChunks(["a", 1])).toBeNull();
    expect(joinChunks(3)).toBeNull();
  });

  it("checkReason requires a non-empty, bounded reason", () => {
    expect(checkReason("  invoice #42 ")).toBe("invoice #42");
    expect(() => checkReason("   ")).toThrow(/reason/);
    expect(() => checkReason("x".repeat(MAX_REASON_BYTES + 1))).toThrow(/longer/);
  });
});

describe("encodeMessage / decodeMessage", () => {
  const intent = {
    type: "intent" as const,
    wallet: POLICY,
    to: shop,
    amount: 15n * ADA,
    reason: "Invoice 2026-0042 for hosting, December. ".repeat(3),
    createdAt: 1_765_000_000_000,
  };

  it("round-trips an intent through JSON, with long strings chunked", () => {
    const encoded = encodeMessage(intent);
    expect(encoded.v).toBe(1);
    expect(Array.isArray(encoded.to)).toBe(true);
    for (const s of [...(encoded.to as string[]), ...(encoded.reason as string[])]) {
      expect(new TextEncoder().encode(s).length).toBeLessThanOrEqual(64);
    }
    expect(decodeMessage(asJson(encoded))).toEqual(intent);
  });

  it("round-trips approve, reject and agent_pay", () => {
    const id = "ab".repeat(32);
    for (const m of [
      { type: "approve" as const, wallet: POLICY, intent: id },
      { type: "reject" as const, wallet: POLICY, intent: id },
      { type: "agent_pay" as const, wallet: POLICY, reason: "coffee beans" },
    ]) {
      expect(decodeMessage(asJson(encodeMessage(m)))).toEqual(m);
    }
  });

  it("accepts amounts given as strings", () => {
    const json = { ...asJson(encodeMessage(intent)), amount: "15000000" };
    expect(decodeMessage(json)).toMatchObject({ amount: 15_000_000n });
  });

  it("rejects malformed payloads", () => {
    const good = asJson(encodeMessage(intent));
    for (const bad of [
      null,
      "intent",
      [],
      { ...good, v: 2 },
      { ...good, wallet: "zz" },
      { ...good, type: "steal" },
      { ...good, amount: 0 },
      { ...good, amount: "abc" },
      { ...good, to: 5 },
      { type: "approve", v: 1, wallet: POLICY, intent: "short" },
    ]) {
      expect(decodeMessage(bad)).toBeNull();
    }
  });
});

describe("authentication", () => {
  const intentMsg = {
    type: "intent" as const,
    wallet: POLICY,
    to: shop,
    amount: 15n * ADA,
    reason: "invoice 7",
    createdAt: 1,
  };

  it("an intent needs every input to be the agent's", () => {
    expect(isAuthenticIntent(tx(1, [io(agentAddr, 5n * ADA)], [], intentMsg), ctx)).toBe(true);
    expect(
      isAuthenticIntent(tx(1, [io(agentAddr, 5n * ADA), io(strangerAddr, 5n * ADA)], [], intentMsg), ctx),
    ).toBe(false);
    expect(isAuthenticIntent(tx(1, [io(strangerAddr, 5n * ADA)], [io(agentAddr, 1n)], intentMsg), ctx)).toBe(false);
    expect(isAuthenticIntent(tx(1, [], [], intentMsg), ctx)).toBe(false);
  });

  it("a reject needs an input of the owner", () => {
    expect(isAuthenticReject(tx(1, [io(ownerAddr, 9n * ADA)], [io(agentAddr, ADA)]), ctx)).toBe(true);
    expect(isAuthenticReject(tx(1, [io(strangerAddr, 9n * ADA)], [io(agentAddr, ADA)]), ctx)).toBe(false);
  });

  it("an approve must spend the state UTxO with an input of the signer, and not fail", () => {
    const ok = tx(1, [state(50n * ADA), io(ownerAddr, 9n * ADA)], []);
    expect(isAuthenticWalletSpend(ok, ctx, OWNER)).toBe(true);
    expect(isAuthenticWalletSpend(ok, ctx, AGENT)).toBe(false);
    expect(isAuthenticWalletSpend({ ...ok, validContract: false }, ctx, OWNER)).toBe(false);
    // A loose UTxO (no NFT) at the wallet address is not the state.
    const loose = tx(1, [io(walletAddr, 3n * ADA), io(ownerAddr, 9n * ADA)], []);
    expect(isAuthenticWalletSpend(loose, ctx, OWNER)).toBe(false);
  });
});

describe("classifyIntents", () => {
  const mkIntent = (n: number, amount: bigint, inputs = [io(agentAddr, 50n * ADA)], wallet = POLICY) =>
    tx(n, inputs, [io(agentAddr, 49n * ADA)], {
      type: "intent",
      wallet,
      to: shop,
      amount,
      reason: `invoice ${n}`,
      createdAt: n,
    });
  const idOf = (t: ChainTx) => t.txHash;

  it("pending, approved, rejected; forgeries and other wallets ignored", () => {
    const i1 = mkIntent(1, 15n * ADA);
    const i2 = mkIntent(2, 12n * ADA);
    const i3 = mkIntent(3, 11n * ADA);
    const forged = mkIntent(4, 99n * ADA, [io(strangerAddr, 200n * ADA)]);
    const otherWallet = mkIntent(5, 3n * ADA, [io(agentAddr, 9n * ADA)], OTHER_POLICY);

    const approve1 = tx(
      10,
      [state(70n * ADA), io(ownerAddr, 9n * ADA)],
      [io(shop, 15n * ADA), state(55n * ADA), io(ownerAddr, 8n * ADA)],
      { type: "approve", wallet: POLICY, intent: idOf(i1) },
    );
    const reject2 = tx(11, [io(ownerAddr, 9n * ADA)], [io(agentAddr, ADA)], {
      type: "reject",
      wallet: POLICY,
      intent: idOf(i2),
    });
    // A stranger "rejects" i3 and the agent "approves" it: neither counts.
    const fakeReject3 = tx(12, [io(strangerAddr, 9n * ADA)], [io(agentAddr, ADA)], {
      type: "reject",
      wallet: POLICY,
      intent: idOf(i3),
    });
    const agentApprove3 = tx(
      13,
      [state(55n * ADA), io(agentAddr, 9n * ADA)],
      [io(shop, 11n * ADA), state(44n * ADA)],
      { type: "approve", wallet: POLICY, intent: idOf(i3) },
    );

    const records = classifyIntents(
      ctx,
      [i1, i2, i3, forged, otherWallet, reject2, fakeReject3],
      [approve1, agentApprove3],
    );
    expect(records.map((r) => [r.id, r.status])).toEqual([
      [idOf(i3), "pending"],
      [idOf(i2), "rejected"],
      [idOf(i1), "approved"],
    ]);
    expect(records.find((r) => r.id === idOf(i1))).toMatchObject({
      to: shop,
      amount: 15n * ADA,
      reason: "invoice 1",
      resolvedBy: approve1.txHash,
    });
    expect(records.find((r) => r.id === idOf(i2))?.resolvedBy).toBe(reject2.txHash);
  });

  it("an approve that pays less than the intent does not count", () => {
    const i1 = mkIntent(1, 15n * ADA);
    const short = tx(
      10,
      [state(70n * ADA), io(ownerAddr, 9n * ADA)],
      [io(shop, 1n * ADA), state(69n * ADA)],
      { type: "approve", wallet: POLICY, intent: idOf(i1) },
    );
    expect(classifyIntents(ctx, [i1], [short])[0]?.status).toBe("pending");
  });

  it("the first resolution wins", () => {
    const i1 = mkIntent(1, 2n * ADA);
    const reject = tx(10, [io(ownerAddr, 9n * ADA)], [io(agentAddr, ADA)], {
      type: "reject",
      wallet: POLICY,
      intent: idOf(i1),
    });
    const approve = tx(
      11,
      [state(70n * ADA), io(ownerAddr, 9n * ADA)],
      [io(shop, 2n * ADA), state(68n * ADA)],
      { type: "approve", wallet: POLICY, intent: idOf(i1) },
    );
    expect(classifyIntents(ctx, [i1, reject], [approve])[0]).toMatchObject({
      status: "rejected",
      resolvedBy: reject.txHash,
    });
  });
});

describe("classifyHistory", () => {
  it("labels agent payments, approved payments, deposits and withdrawals", () => {
    const intent = tx(1, [io(agentAddr, 50n * ADA)], [io(agentAddr, 49n * ADA)], {
      type: "intent",
      wallet: POLICY,
      to: shop,
      amount: 15n * ADA,
      reason: "invoice 1",
      createdAt: 1,
    });
    const [record] = classifyIntents(ctx, [intent], []);
    const pay = tx(
      2,
      [state(50n * ADA), io(agentAddr, 9n * ADA)],
      [io(shop, 5n * ADA), state(45n * ADA), io(agentAddr, 8n * ADA)],
      { type: "agent_pay", wallet: POLICY, reason: "coffee" },
    );
    const approve = tx(
      3,
      [state(45n * ADA), io(ownerAddr, 9n * ADA)],
      [io(shop, 15n * ADA), state(30n * ADA), io(ownerAddr, 8n * ADA)],
      { type: "approve", wallet: POLICY, intent: intent.txHash },
    );
    const deposit = tx(4, [state(30n * ADA), io(strangerAddr, 99n * ADA)], [state(40n * ADA)]);
    const withdraw = tx(
      5,
      [state(40n * ADA), io(ownerAddr, 9n * ADA)],
      [state(35n * ADA), io(ownerAddr, 13n * ADA)],
    );
    // A stranger's tx with agent_pay metadata that sends to the wallet is a deposit, not a payment.
    const fake = tx(6, [io(strangerAddr, 9n * ADA)], [io(walletAddr, 2n * ADA)], {
      type: "agent_pay",
      wallet: POLICY,
      reason: "fake",
    });
    const history = classifyHistory(ctx, [pay, approve, deposit, withdraw, fake], [record!]);
    expect(history.map((e) => [e.kind, e.delta])).toEqual([
      ["deposit", 2n * ADA],
      ["withdrawal", -5n * ADA],
      ["deposit", 10n * ADA],
      ["approved_payment", -15n * ADA],
      ["agent_payment", -5n * ADA],
    ]);
    expect(history[0]?.reason).toBeUndefined();
    expect(history[3]).toMatchObject({
      reason: "invoice 1",
      intent: intent.txHash,
      to: [{ address: shop, lovelace: 15n * ADA }],
    });
    expect(history[4]).toMatchObject({ reason: "coffee", to: [{ address: shop, lovelace: 5n * ADA }] });
  });
});

describe("history sources", () => {
  it("blockfrostHistory reads Blockfrost / Yaci Store shapes", async () => {
    const hash = "12".repeat(32);
    const responses: Record<string, unknown> = {
      [`addresses/${agentAddr}/transactions?page=1&count=2&order=desc`]: [
        { tx_hash: hash, block_time: 1_700_000_000 },
        { tx_hash: "34".repeat(32), block_time: 1_699_999_999 },
      ],
      [`addresses/${agentAddr}/transactions?page=2&count=2&order=desc`]: [],
      [`txs/${hash}`]: { invalid: false },
      [`txs/${hash}/utxos`]: {
        inputs: [
          { address: agentAddr, tx_hash: "56".repeat(32), output_index: 1, amount: [{ unit: "lovelace", quantity: "5" }] },
          { address: ownerAddr, tx_hash: "78".repeat(32), output_index: 0, amount: [], collateral: true },
        ],
        outputs: [{ address: agentAddr, output_index: 0, amount: [{ unit: "lovelace", quantity: "4" }] }],
      },
      [`txs/${hash}/metadata`]: [
        { label: "16727", json_metadata: { v: 1 }, block_time: 1_700_000_000 },
      ],
    };
    const source = blockfrostHistory({
      get: async (url: string) => {
        if (url in responses) return responses[url];
        throw JSON.stringify({ status: 404 });
      },
    });
    expect(await source.addressTxs(agentAddr, { pages: 3, pageSize: 2 })).toHaveLength(2);
    expect(await source.addressTxs(ownerAddr, { pages: 3, pageSize: 2 })).toEqual([]);
    expect(await source.txMetadata("99".repeat(32))).toEqual({});
    const read = await source.tx(hash);
    expect(read).toMatchObject({
      blockTime: 1_700_000_000_000,
      validContract: true,
      metadata: { "16727": { v: 1 } },
    });
    expect(read.inputs).toHaveLength(1); // collateral dropped
    expect(read.outputs[0]).toMatchObject({ txHash: hash, outputIndex: 0 });
  });

  it("koiosHistory reads Koios shapes", async () => {
    const hash = "12".repeat(32);
    const calls: string[] = [];
    const source = koiosHistory({
      post: async (url: string) => {
        calls.push(url);
        if (url.startsWith("address_txs")) return [{ tx_hash: hash, block_time: 1_700_000_000 }];
        if (url === "tx_metadata") return [{ metadata: { "16727": { v: 1 } } }];
        return [
          {
            tx_timestamp: 1_700_000_000,
            inputs: [{ payment_addr: { bech32: agentAddr }, tx_hash: "56".repeat(32), tx_index: 1, value: "5" }],
            outputs: [
              {
                payment_addr: { bech32: walletAddr },
                tx_hash: hash,
                tx_index: 0,
                value: "4",
                asset_list: [{ policy_id: POLICY, asset_name: NFT, quantity: "1" }],
              },
            ],
            metadata: { "16727": { v: 1 } },
            plutus_contracts: [{ valid_contract: true }],
          },
        ];
      },
    });
    expect(await source.addressTxs(agentAddr, { pages: 2, pageSize: 10 })).toEqual([
      { txHash: hash, blockTime: 1_700_000_000_000 },
    ]);
    expect(calls[0]).toContain("order=block_height.desc");
    expect(await source.txMetadata(hash)).toEqual({ "16727": { v: 1 } });
    const read = await source.tx(hash);
    expect(read.validContract).toBe(true);
    expect(read.outputs[0]?.amount).toEqual([
      { unit: "lovelace", quantity: "4" },
      { unit: POLICY + NFT, quantity: "1" },
    ]);
  });
});

describe("cachedHistory", () => {
  it("reads each transaction once, always asks for the address's newest, and forgets failures", async () => {
    const { cachedHistory } = await import("./intents.js");
    const calls = { refs: 0, meta: 0, tx: 0 };
    let failNext = true;
    const source = {
      async addressTxs() {
        calls.refs++;
        return [{ txHash: "aa", blockTime: 1 }];
      },
      async txMetadata() {
        calls.meta++;
        return { "16727": { x: 1 } };
      },
      async tx(h: string) {
        calls.tx++;
        if (failNext) {
          failNext = false;
          throw new Error("429");
        }
        return { txHash: h, blockTime: 1, validContract: true, inputs: [], outputs: [], metadata: { "1": "m" } } as never;
      },
    };
    const h = cachedHistory(source);
    await h.addressTxs("addr", { pages: 1, pageSize: 1 });
    await h.addressTxs("addr", { pages: 1, pageSize: 1 });
    expect(calls.refs).toBe(2);
    await h.txMetadata("aa");
    await h.txMetadata("aa");
    expect(calls.meta).toBe(1);
    await expect(h.tx("aa")).rejects.toThrow("429");
    await h.tx("aa");
    await h.tx("aa");
    expect(calls.tx).toBe(2);
    expect(await h.txMetadata("bb")).toEqual({ "16727": { x: 1 } });
    // Once the tx is known, its metadata comes from it.
    const metaCalls = calls.meta;
    expect(await h.txMetadata("aa")).toEqual({ "1": "m" });
    expect(calls.meta).toBe(metaCalls);
  });
});
