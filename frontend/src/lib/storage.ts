import type { Network } from "agent-wallet-sdk";

import { parseOutRef } from "./walletId";

// Agent Wallets this browser has opened: identifiers only (the seed id and the
// agent's address), never balances or policy, which are always read from the
// chain. Scoped by network and protocol Settings instance, since the same id
// derives another wallet under another one.

export const REMEMBERED_KEY = "agent-wallet:remembered:v1";

export type RememberedWallet = {
  /** `<seed tx hash>#<index>`. */
  id: string;
  network: Network;
  /** Policy id of the Settings NFT the wallet is bound to. */
  settingsPolicyId: string;
  /** The agent's own address (to read its requests), when known. */
  agentAddress?: string;
  /** POSIX ms when it was first remembered. */
  addedAt: number;
};

type KeyValueStore = Pick<Storage, "getItem" | "setItem">;

function readAll(store: KeyValueStore): RememberedWallet[] {
  try {
    const parsed: unknown = JSON.parse(store.getItem(REMEMBERED_KEY) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (w): w is RememberedWallet =>
        !!w &&
        typeof w === "object" &&
        typeof w.id === "string" &&
        parseOutRef(w.id) !== null &&
        typeof w.network === "string" &&
        typeof w.settingsPolicyId === "string" &&
        typeof w.addedAt === "number" &&
        (w.agentAddress === undefined || typeof w.agentAddress === "string"),
    );
  } catch {
    return [];
  }
}

const sameScope = (w: RememberedWallet, network: Network, settingsPolicyId: string) =>
  w.network === network && w.settingsPolicyId === settingsPolicyId;

/** The remembered wallets of this network and Settings instance, newest first. */
export function listRemembered(
  store: KeyValueStore,
  network: Network,
  settingsPolicyId: string,
): RememberedWallet[] {
  return readAll(store)
    .filter((w) => sameScope(w, network, settingsPolicyId))
    .sort((a, b) => b.addedAt - a.addedAt);
}

/** Add or update one (an agent address given replaces the stored one). */
export function remember(store: KeyValueStore, wallet: Omit<RememberedWallet, "addedAt">, now: number): void {
  const all = readAll(store);
  const existing = all.find((w) => w.id === wallet.id && sameScope(w, wallet.network, wallet.settingsPolicyId));
  const rest = all.filter((w) => w !== existing);
  const next: RememberedWallet = {
    ...wallet,
    agentAddress: wallet.agentAddress ?? existing?.agentAddress,
    addedAt: existing?.addedAt ?? now,
  };
  store.setItem(REMEMBERED_KEY, JSON.stringify([...rest, next]));
}

export function forget(store: KeyValueStore, id: string, network: Network, settingsPolicyId: string): void {
  const rest = readAll(store).filter((w) => !(w.id === id && sameScope(w, network, settingsPolicyId)));
  store.setItem(REMEMBERED_KEY, JSON.stringify(rest));
}
