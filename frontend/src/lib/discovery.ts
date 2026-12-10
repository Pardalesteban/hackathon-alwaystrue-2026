import {
  type Blueprint,
  type ChainTx,
  deriveWallet,
  paymentCredentialOf,
  type SettingsRef,
  type TxHistorySource,
  walletNftName,
} from "agent-wallet-sdk";

import type { OutRef } from "./walletId";

// Finding identifiers on chain with the SDK's history readers (the newest
// transactions of one address, read a few at a time).

/**
 * The Agent Wallets a transaction created: an input whose NFT name
 * (`walletNftName(input)`) is held, as exactly one token, by an output at the
 * script address of that token's policy, and whose derived validator (with
 * this Settings instance) is that policy.
 */
export function walletSeedsCreatedBy(
  tx: Pick<ChainTx, "inputs" | "outputs">,
  settings: Pick<SettingsRef, "policyId" | "tokenName">,
  networkId: number,
  blueprint: Blueprint,
): OutRef[] {
  const minted = new Map<string, string>(); // asset name -> policy id
  for (const o of tx.outputs) {
    const credential = paymentCredentialOf(o.address);
    for (const a of o.amount) {
      if (a.unit.length !== 56 + 64 || a.quantity !== "1") continue;
      const policy = a.unit.slice(0, 56);
      if (policy === credential) minted.set(a.unit.slice(56), policy);
    }
  }
  if (minted.size === 0) return [];
  const seeds: OutRef[] = [];
  for (const input of tx.inputs) {
    if (!/^[0-9a-f]{64}$/.test(input.txHash)) continue;
    const seed = { txHash: input.txHash, outputIndex: input.outputIndex };
    const policy = minted.get(walletNftName(seed));
    if (policy !== undefined && deriveWallet(seed, settings, networkId, blueprint).policyId === policy) {
      seeds.push(seed);
    }
  }
  return seeds;
}

async function readTxs(
  history: TxHistorySource,
  address: string,
  limit: number,
  onTx: (tx: ChainTx) => boolean | void,
): Promise<void> {
  const refs = await history.addressTxs(address, { pages: 1, pageSize: limit });
  for (let i = 0; i < refs.length; i += 5) {
    const txs = await Promise.all(refs.slice(i, i + 5).map((r) => history.tx(r.txHash)));
    for (const tx of txs) if (onTx(tx) === true) return;
  }
}

/** Agent Wallets created by the newest `limit` transactions of `ownerAddress`. */
export async function discoverWallets(
  history: TxHistorySource,
  ownerAddress: string,
  settings: Pick<SettingsRef, "policyId" | "tokenName">,
  networkId: number,
  blueprint: Blueprint,
  limit = 20,
): Promise<OutRef[]> {
  const found: OutRef[] = [];
  await readTxs(history, ownerAddress, limit, (tx) => {
    found.push(...walletSeedsCreatedBy(tx, settings, networkId, blueprint));
  });
  return found;
}

/**
 * The agent's address, from the wallet's newest `limit` transactions: an
 * input spent by the agent's key (its payments are paid from its own UTxOs).
 * Null when the agent has not paid yet.
 */
export async function discoverAgentAddress(
  history: TxHistorySource,
  walletAddress: string,
  agentKeyHash: string,
  limit = 20,
): Promise<string | null> {
  let address: string | null = null;
  await readTxs(history, walletAddress, limit, (tx) => {
    const input = tx.inputs.find((i) => paymentCredentialOf(i.address) === agentKeyHash);
    if (input) {
      address = input.address;
      return true;
    }
  });
  return address;
}
