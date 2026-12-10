import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  type Blueprint,
  type ChainTx,
  deriveWallet,
  settingsRefFor,
  type TxHistorySource,
  walletNftName,
} from "agent-wallet-sdk";
import { describe, expect, it } from "vitest";

import { hash28, keyAddress } from "../test/addresses";
import { discoverAgentAddress, discoverWallets, walletSeedsCreatedBy } from "./discovery";

// Needs the compiled validator (blueprint/plutus.json, from `just build`).
const path = resolve(__dirname, "../../../blueprint/plutus.json");
const blueprint: Blueprint | null = existsSync(path) ? JSON.parse(readFileSync(path, "utf-8")) : null;

const settings = settingsRefFor({ seedUtxo: { txHash: "5e".repeat(32), outputIndex: 0 }, authKeyHash: "a0".repeat(28), applyDelay: 0 }, 0);
const owner = keyAddress(hash28("0a"));
const agentKey = hash28("0b");
const agent = keyAddress(agentKey);
const seed = { txHash: "7c".repeat(32), outputIndex: 1 };

const io = (address: string, txHash: string, outputIndex: number, amount: ChainTx["inputs"][number]["amount"]) => ({ address, txHash, outputIndex, amount });

function fixtures(bp: Blueprint) {
  const wallet = deriveWallet(seed, settings, 0, bp);
  const create: ChainTx = {
    txHash: "c1".repeat(32),
    blockTime: 1,
    inputs: [io(owner, seed.txHash, seed.outputIndex, [{ unit: "lovelace", quantity: "90000000" }])],
    outputs: [
      io(wallet.address, "c1".repeat(32), 0, [
        { unit: "lovelace", quantity: "50000000" },
        { unit: wallet.policyId + walletNftName(seed), quantity: "1" },
      ]),
      io(owner, "c1".repeat(32), 1, [{ unit: "lovelace", quantity: "39000000" }]),
    ],
    metadata: {},
  };
  const pay: ChainTx = {
    txHash: "d1".repeat(32),
    blockTime: 2,
    inputs: [io(wallet.address, "c1".repeat(32), 0, []), io(agent, "e1".repeat(32), 0, [])],
    outputs: [],
    metadata: {},
  };
  const history = (byAddress: Record<string, ChainTx[]>): TxHistorySource => {
    const all = new Map(Object.values(byAddress).flat().map((t) => [t.txHash, t]));
    return {
      addressTxs: async (address) => (byAddress[address] ?? []).map((t) => ({ txHash: t.txHash, blockTime: t.blockTime })),
      txMetadata: async () => ({}),
      tx: async (h) => all.get(h)!,
    };
  };
  return { wallet, create, pay, history };
}

describe.skipIf(!blueprint)("discovery", () => {
  it("finds the wallets a transaction created", async () => {
    const { create, pay, history } = fixtures(blueprint!);
    expect(walletSeedsCreatedBy(create, settings, 0, blueprint!)).toEqual([seed]);
    expect(walletSeedsCreatedBy(pay, settings, 0, blueprint!)).toEqual([]);
    const other = settingsRefFor({ seedUtxo: { txHash: "5f".repeat(32), outputIndex: 0 }, authKeyHash: "a0".repeat(28), applyDelay: 0 }, 0);
    expect(walletSeedsCreatedBy(create, other, 0, blueprint!)).toEqual([]);
    expect(await discoverWallets(history({ [owner]: [pay, create] }), owner, settings, 0, blueprint!)).toEqual([seed]);
  });

  it("finds the agent's address in the wallet's payments", async () => {
    const { wallet, create, pay, history } = fixtures(blueprint!);
    const h = history({ [wallet.address]: [pay, create] });
    expect(await discoverAgentAddress(h, wallet.address, agentKey)).toBe(agent);
    expect(await discoverAgentAddress(h, wallet.address, hash28("ff"))).toBeNull();
  });
});
