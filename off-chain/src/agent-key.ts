import { MeshWallet } from "@meshsdk/core";

// A fresh agent key, generated where it will be used (e.g. in the owner's
// browser, to hand to the MCP server): a 24-word mnemonic and the address the
// MCP server derives from it (MeshWallet, first account, base address, as
// `agent-wallet-sdk/node`'s `mnemonicAddress` and the CLI's `keys`). No
// Node-only dependencies: safe in a browser bundle. Never persist or log the
// words.

/** A new 24-word mnemonic (256 bits of entropy). */
export function newAgentMnemonic(): string[] {
  return MeshWallet.brew(false, 256) as string[];
}

/** The agent's address for `mnemonic` on `networkId` (0 testnets, 1 mainnet); offline. */
export async function agentAddressFromMnemonic(mnemonic: string[], networkId: 0 | 1): Promise<string> {
  const wallet = new MeshWallet({ networkId, key: { type: "mnemonic", words: mnemonic } });
  await wallet.init();
  return wallet.getChangeAddress();
}
