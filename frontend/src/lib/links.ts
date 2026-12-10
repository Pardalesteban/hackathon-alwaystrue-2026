import type { Network } from "agent-wallet-sdk";

// Cardanoscan links. None on a local devnet (no public explorer indexes it).

const CARDANOSCAN: Record<Network, string> = {
  mainnet: "https://cardanoscan.io",
  preprod: "https://preprod.cardanoscan.io",
  preview: "https://preview.cardanoscan.io",
};

export type Explorer = { network: Network; devnet: boolean };

export function txUrl(explorer: Explorer, txHash: string): string | null {
  return explorer.devnet ? null : `${CARDANOSCAN[explorer.network]}/transaction/${txHash}`;
}

export function addressUrl(explorer: Explorer, address: string): string | null {
  return explorer.devnet ? null : `${CARDANOSCAN[explorer.network]}/address/${address}`;
}
