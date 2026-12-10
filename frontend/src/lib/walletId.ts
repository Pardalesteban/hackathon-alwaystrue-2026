// An Agent Wallet is identified by its one-shot seed UTxO: with the protocol
// Settings instance it re-derives the validator, the wallet NFT and the
// address. Written `<tx hash>#<output index>`.

export type OutRef = { txHash: string; outputIndex: number };

/** `<64 hex>#<index>` (also accepts `.` or `:` as separator); null if malformed. */
export function parseOutRef(value: string): OutRef | null {
  const m = /^([0-9a-fA-F]{64})[#.:](\d{1,5})$/.exec(value.trim());
  if (!m) return null;
  return { txHash: m[1]!.toLowerCase(), outputIndex: Number(m[2]) };
}

export function formatOutRef(ref: OutRef): string {
  return `${ref.txHash}#${ref.outputIndex}`;
}
