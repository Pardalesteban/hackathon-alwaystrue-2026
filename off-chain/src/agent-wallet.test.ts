import {
  deserializeAddress,
  deserializeDatum,
  mConStr0,
  pubKeyAddress,
  scriptAddress,
  serializeAddressObj,
  serializeData,
} from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import {
  decodeWalletDatum,
  deriveWallet,
  evaluatePolicy,
  isBlacklisted,
  isWhitelisted,
  MintAction,
  nextWindow,
  SpendAction,
  validatePolicy,
  type WalletDatum,
  walletDatumToData,
  walletDeployment,
  walletNftName,
  type WalletState,
} from "./agent-wallet.js";
import { bundledBlueprint, hasBundledBlueprint } from "./blueprint.js";

// Offline: codecs, policy evaluation, window math and script derivation are pure.

/** Plutus JSON with every bigint as a number, for readable comparisons. */
const plain = (value: unknown): any =>
  JSON.parse(JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? Number(v) : v)));
const toJson = (data: Parameters<typeof serializeData>[0]) =>
  plain(deserializeDatum(serializeData(data, "Mesh")));

const h = (byte: string) => byte.repeat(28);
const OWNER = h("01");
const AGENT = h("02");
const SHOP = h("03");
const STRANGER = h("04");
const DENIED = h("05");
const STAKE = h("06");
const OTHER_STAKE = h("07");

const addr = (key: string, stake?: string) =>
  serializeAddressObj(stake ? pubKeyAddress(key, stake) : pubKeyAddress(key), 0);

const shop = addr(SHOP);
const shopWithStake = addr(SHOP, STAKE);
const stranger = addr(STRANGER, STAKE);
const denied = addr(DENIED, STAKE);
const deniedOtherStake = addr(DENIED, OTHER_STAKE);

const SETTINGS = { policyId: h("11"), tokenName: "73657474696e6773" };
const SEED = { txHash: "ab".repeat(32), outputIndex: 3 };

const DATUM: WalletDatum = {
  owner: OWNER,
  agent: AGENT,
  agentValidUntil: 2_000_000_000_000,
  whitelist: [shop, shopWithStake],
  blacklist: [denied],
  maxPerTx: 10_000_000n,
  maxPerWindow: 25_000_000n,
  windowLength: 3_600_000,
  windowStart: 1_700_000_000_000,
  spentInWindow: 5_000_000n,
  paused: false,
};

const POLICY_ID = h("aa");
const STATE: Omit<WalletState, "utxo"> = {
  ...DATUM,
  lovelace: 100_000_000n,
  policyId: POLICY_ID,
};
const IN_WINDOW = DATUM.windowStart + 60_000;
const AFTER_WINDOW = DATUM.windowStart + DATUM.windowLength;

describe("codecs", () => {
  it("round-trips a WalletDatum through CBOR", () => {
    const cbor = serializeData(walletDatumToData(DATUM), "Mesh");
    expect(decodeWalletDatum(cbor, 0)).toEqual(DATUM);
  });

  it.each([true, false])("round-trips paused = %s", (paused) => {
    const datum = { ...DATUM, paused, whitelist: [], blacklist: [] };
    expect(decodeWalletDatum(serializeData(walletDatumToData(datum), "Mesh"), 0)).toEqual(datum);
  });

  it("encodes the datum fields in the on-chain order", () => {
    const json = toJson(walletDatumToData(DATUM));
    expect(json.constructor).toBe(0);
    expect(json.fields).toHaveLength(11);
    expect(json.fields[0]).toEqual({ bytes: OWNER });
    expect(json.fields[1]).toEqual({ bytes: AGENT });
    expect(Number(json.fields[2].int)).toBe(DATUM.agentValidUntil);
    // Address = Constr 0 [VerificationKey(hash), None]
    expect(json.fields[3].list[0]).toEqual({
      constructor: 0,
      fields: [{ constructor: 0, fields: [{ bytes: SHOP }] }, { constructor: 1, fields: [] }],
    });
    expect(Number(json.fields[9].int)).toBe(5_000_000);
    expect(json.fields[10]).toEqual({ constructor: 0, fields: [] });
  });

  it("rejects a datum of another shape", () => {
    expect(() => decodeWalletDatum(serializeData(mConStr0([1, 2]), "Mesh"), 0)).toThrow(
      /not a WalletDatum/,
    );
  });

  it("encodes redeemers with the blueprint's constructor indices", () => {
    const index = (data: Parameters<typeof serializeData>[0]) => toJson(data).constructor;
    expect(index(SpendAction.agentSpend(shop, 1n))).toBe(0);
    expect(index(SpendAction.approvedSpend(shop, 1n))).toBe(1);
    expect(index(SpendAction.updatePolicy())).toBe(2);
    expect(index(SpendAction.withdraw(1n))).toBe(3);
    expect(index(SpendAction.deposit())).toBe(4);
    expect(index(SpendAction.sweep())).toBe(5);
    expect(index(MintAction.mintWallet())).toBe(0);
    expect(index(MintAction.burnWallet())).toBe(1);

    if (bundledBlueprint === null) return;
    const defs = bundledBlueprint.definitions as Record<
      string,
      { anyOf?: { title: string; index: number; fields: unknown[] }[] }
    >;
    const spend = defs["agent_wallet/types/SpendAction"]?.anyOf ?? [];
    expect(spend.map((c) => [c.title, c.index, c.fields.length])).toEqual([
      ["AgentSpend", 0, 2],
      ["ApprovedSpend", 1, 2],
      ["UpdatePolicy", 2, 0],
      ["Withdraw", 3, 1],
      ["Deposit", 4, 0],
      ["Sweep", 5, 0],
    ]);
    const mint = defs["agent_wallet/types/MintAction"]?.anyOf ?? [];
    expect(mint.map((c) => [c.title, c.index])).toEqual([
      ["MintWallet", 0],
      ["BurnWallet", 1],
    ]);
  });

  it("encodes AgentSpend { to, amount }", () => {
    const json = toJson(SpendAction.agentSpend(stranger, 7n));
    expect(json.fields[0].fields[1]).toEqual({
      constructor: 0,
      fields: [{ constructor: 0, fields: [{ constructor: 0, fields: [{ bytes: STAKE }] }] }],
    });
    expect(Number(json.fields[1].int)).toBe(7);
  });
});

describe("wallet NFT name", () => {
  // Vectors computed by Aiken: trace of `token_name_from_ref` (contracts-library
  // dao/utils) on these OutputReferences.
  it.each([
    [
      { txHash: "ab".repeat(32), outputIndex: 3 },
      "eefc453a50a290d5336c806d6bf5a15e439f5a2749887d9efb358090cd5a6373",
    ],
    [
      { txHash: "0123456789abcdef".repeat(4), outputIndex: 300 },
      "e82555e1824eafeb0842c1c52b254291c8363b60b609268e066c8fc219a0a7a1",
    ],
  ])("equals on-chain token_name_from_ref(%o)", (ref, expected) => {
    expect(walletNftName(ref)).toBe(expected);
  });

  it("hashes the same bytes as serialise_data(OutputReference)", () => {
    // Constr 0 [bytes(32), int], indefinite-length fields, as the ledger and
    // Aiken's serialise_data write it.
    const expected = `d8799f5820${"ab".repeat(32)}03ff`;
    expect(serializeData(mConStr0(["ab".repeat(32), 3]), "Mesh")).toBe(expected);
  });
});

describe("nextWindow (= on-chain next_window)", () => {
  it("adds to the current window", () => {
    expect(nextWindow(DATUM, IN_WINDOW, 10_000_000n)).toEqual({
      windowStart: DATUM.windowStart,
      spentInWindow: 15_000_000n,
    });
  });

  it("allows reaching the window limit exactly", () => {
    expect(nextWindow(DATUM, IN_WINDOW, 20_000_000n)?.spentInWindow).toBe(25_000_000n);
  });

  it("refuses to exceed the window limit", () => {
    expect(nextWindow(DATUM, IN_WINDOW, 20_000_001n)).toBeNull();
  });

  it("starts a new window at lower once the old one has elapsed (boundary included)", () => {
    expect(nextWindow(DATUM, AFTER_WINDOW, 3n)).toEqual({
      windowStart: AFTER_WINDOW,
      spentInWindow: 3n,
    });
    expect(nextWindow(DATUM, AFTER_WINDOW - 1, 3n)?.windowStart).toBe(DATUM.windowStart);
  });

  it("refuses a fresh window over the limit", () => {
    expect(nextWindow(DATUM, AFTER_WINDOW, 25_000_001n)).toBeNull();
  });
});

describe("evaluatePolicy", () => {
  const run = (
    to: string,
    amount: bigint,
    overrides: Partial<typeof STATE> = {},
    now = IN_WINDOW,
    settingsPaused = false,
  ) => evaluatePolicy({ ...STATE, ...overrides }, to, amount, now, settingsPaused);

  it("executes within the policy, with the new window", () => {
    expect(run(shop, 10_000_000n)).toEqual({
      decision: "execute",
      windowStart: DATUM.windowStart,
      spentInWindow: 15_000_000n,
    });
  });

  it("executes after the window elapsed, resetting it", () => {
    expect(run(shop, 10_000_000n, { spentInWindow: 25_000_000n }, AFTER_WINDOW)).toEqual({
      decision: "execute",
      windowStart: AFTER_WINDOW,
      spentInWindow: 10_000_000n,
    });
  });

  it.each([
    ["a zero amount", shop, 0n, {}],
    ["a negative amount", shop, -1n, {}],
    ["an invalid address", "not-an-address", 1n, {}],
    ["a blacklisted address", denied, 1n, {}],
    ["a blacklisted key with another stake part", deniedOtherStake, 1n, {}],
    ["a blacklisted address even if whitelisted", denied, 1n, { whitelist: [denied] }],
    ["the wallet itself", serializeAddressObj(scriptAddress(POLICY_ID), 0), 1n, {}],
    ["more than the balance", shop, 100_000_000n, { maxPerTx: 200_000_000n }],
  ] as const)("rejects %s", (_name, to, amount, overrides) => {
    expect(run(to, amount, overrides).decision).toBe("reject");
  });

  it("asks for approval while the wallet is paused", () => {
    expect(run(shop, 1n, { paused: true })).toMatchObject({ decision: "approve" });
  });

  it("asks for approval while the protocol kill switch is on", () => {
    expect(run(shop, 1n, {}, IN_WINDOW, true)).toMatchObject({ decision: "approve" });
  });

  it("asks for approval once the agent has expired", () => {
    expect(run(shop, 1n, { agentValidUntil: IN_WINDOW })).toMatchObject({
      decision: "approve",
      reason: expect.stringMatching(/expired/),
    });
  });

  it("asks for approval for a destination outside the whitelist", () => {
    expect(run(stranger, 1n)).toMatchObject({
      decision: "approve",
      reason: expect.stringMatching(/whitelist/),
    });
  });

  it("compares whitelist addresses exactly (stake part included)", () => {
    expect(run(addr(SHOP, OTHER_STAKE), 1n).decision).toBe("approve");
    expect(run(shopWithStake, 1n).decision).toBe("execute");
  });

  it("asks for approval over max_per_tx", () => {
    expect(run(shop, 10_000_001n)).toMatchObject({
      decision: "approve",
      reason: expect.stringMatching(/per-transaction/),
    });
  });

  it("asks for approval over max_per_window", () => {
    expect(run(shop, 10_000_000n, { spentInWindow: 20_000_000n })).toMatchObject({
      decision: "approve",
      reason: expect.stringMatching(/per-window/),
    });
  });
});

describe("list checks", () => {
  it("blacklists by payment credential", () => {
    expect(isBlacklisted(deniedOtherStake, [denied])).toBe(true);
    expect(isBlacklisted(addr(DENIED), [denied])).toBe(true);
    expect(isBlacklisted(stranger, [denied])).toBe(false);
  });

  it("whitelists by exact address", () => {
    expect(isWhitelisted(shop, [shop])).toBe(true);
    expect(isWhitelisted(shopWithStake, [shop])).toBe(false);
  });
});

describe("validatePolicy (= on-chain valid_datum)", () => {
  it("accepts a valid policy", () => {
    expect(() => validatePolicy(DATUM)).not.toThrow();
  });

  it.each([
    ["a short owner", { owner: "00" }],
    ["a short agent", { agent: h("0") }],
    ["a negative max_per_tx", { maxPerTx: -1n }],
    ["a negative max_per_window", { maxPerWindow: -1n }],
    ["a negative window_length", { windowLength: -1 }],
    ["an 11-entry whitelist", { whitelist: Array(11).fill(shop) }],
    ["an 11-entry blacklist", { blacklist: Array(11).fill(denied) }],
  ])("rejects %s", (_name, overrides) => {
    expect(() => validatePolicy({ ...DATUM, ...overrides })).toThrow();
  });
});

describe.runIf(hasBundledBlueprint())("script derivation", () => {
  it("is deterministic", () => {
    expect(deriveWallet(SEED, SETTINGS, 0)).toEqual(deriveWallet(SEED, SETTINGS, 0));
  });

  it("uses the script hash as NFT policy id and as the address payment credential", () => {
    const wallet = deriveWallet(SEED, SETTINGS, 0);
    expect(wallet.policyId).toMatch(/^[0-9a-f]{56}$/);
    expect(deserializeAddress(wallet.address).scriptHash).toBe(wallet.policyId);
    expect(wallet.address.startsWith("addr_test1")).toBe(true);
    expect(wallet.nftName).toBe(walletNftName(SEED));
    expect(walletDeployment(SEED, { ...SETTINGS, address: "x" }, 0)).toMatchObject({
      policyId: wallet.policyId,
      address: wallet.address,
      nftName: wallet.nftName,
    });
  });

  it("is a distinct script per seed and per Settings instance", () => {
    const base = deriveWallet(SEED, SETTINGS, 0).policyId;
    expect(deriveWallet({ ...SEED, outputIndex: 4 }, SETTINGS, 0).policyId).not.toBe(base);
    expect(deriveWallet(SEED, { ...SETTINGS, policyId: h("12") }, 0).policyId).not.toBe(base);
  });

  it("differs from the unapplied blueprint hash", () => {
    const validators = (bundledBlueprint?.validators ?? []) as { title: string; hash?: string }[];
    const raw = validators.find((v) => v.title.endsWith("agent_wallet.spend"))?.hash;
    expect(deriveWallet(SEED, SETTINGS, 0).policyId).not.toBe(raw);
  });
});
