import { agentAddressFromMnemonic, newAgentMnemonic } from "agent-wallet-sdk";

// The agent's key generated in the owner's browser (create wizard): only in
// component state, never stored (no browser storage, URL or
// logs). The owner hands it to the MCP server once, with a command that
// carries the words; on screen the words are always masked.

export const FAUCET_URL = "https://docs.cardano.org/cardano-testnets/tools/faucet";

/** What the screen shows in place of the words. */
export const MASK = "••••••";

export type GeneratedAgentKey = { words: string[]; address: string };

/** A new agent key and its address on `networkId` (same derivation as the MCP server). */
export async function generateAgentKey(networkId: number): Promise<GeneratedAgentKey> {
  const words = newAgentMnemonic();
  return { words, address: await agentAddressFromMnemonic(words, networkId === 1 ? 1 : 0) };
}

/**
 * The command that registers the MCP server with this key (run from the
 * project root; see the root Justfile's `mcp-register`), and with `id` also
 * selects that Agent Wallet. `display` masks the words; `copy` has them. Pure.
 */
export function registerCommand(words: readonly string[], id?: string): { display: string; copy: string } {
  const tail = id ? ` ${id}` : "";
  return {
    display: `just mcp-register "${MASK}"${tail}`,
    copy: `just mcp-register "${words.join(" ")}"${tail}`,
  };
}

/** Select an Agent Wallet for an MCP server that holds its own key (`just agent`). */
export const useWalletCommand = (id: string) => `just use-wallet ${id}`;
