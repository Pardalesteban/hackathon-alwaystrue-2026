import { bech32 } from "bech32";

// CIP-30 (https://cips.cardano.org/cip/CIP-0030): the wallets a browser
// extension injects under `window.cardano`, and the few conversions of what
// their api returns that the app needs. The api object itself is handed to the
// SDK as the signer and payer (Mesh's TxBuilder takes a CIP-30 api as is).

/** The part of a CIP-30 api the app and Mesh's TxBuilder call. */
export type Cip30Api = {
  getNetworkId(): Promise<number>;
  getChangeAddress(): Promise<string>;
  getUtxos(): Promise<string[] | null | undefined>;
  getBalance(): Promise<string>;
  signTx(tx: string, partialSign?: boolean): Promise<string>;
  submitTx?(tx: string): Promise<string>;
  getCollateral?(params: { amount: string }): Promise<string[] | null | undefined>;
  experimental?: {
    getCollateral?(params: { amount: string }): Promise<string[] | null | undefined>;
  };
};

/** What a wallet extension injects under `window.cardano[key]`. */
export type Cip30Provider = {
  name?: string;
  icon?: string;
  apiVersion?: string;
  enable(): Promise<Cip30Api>;
  isEnabled?(): Promise<boolean>;
};

export type InstalledWallet = { key: string; name: string; icon: string; apiVersion: string };

/** Lace first, then the others by name. */
export function sortWallets(wallets: InstalledWallet[]): InstalledWallet[] {
  return [...wallets].sort((a, b) => {
    const la = a.key === "lace" ? 0 : 1;
    const lb = b.key === "lace" ? 0 : 1;
    return la - lb || a.name.localeCompare(b.name);
  });
}

/** The CIP-30 wallets found on `cardano` (`window.cardano`), deduplicated by name. */
export function installedWallets(cardano: unknown): InstalledWallet[] {
  if (!cardano || typeof cardano !== "object") return [];
  const seen = new Set<string>();
  const out: InstalledWallet[] = [];
  for (const [key, value] of Object.entries(cardano as Record<string, unknown>)) {
    const p = value as Partial<Cip30Provider> | null;
    if (!p || typeof p !== "object" || typeof p.enable !== "function" || typeof p.name !== "string") continue;
    const name = p.name.trim();
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    out.push({ key, name, icon: typeof p.icon === "string" ? p.icon : "", apiVersion: String(p.apiVersion ?? "") });
  }
  return sortWallets(out);
}

export function walletProvider(key: string): Cip30Provider | null {
  const cardano = (globalThis as { cardano?: Record<string, Cip30Provider> }).cardano;
  return cardano?.[key] ?? null;
}

/** A hex address (as CIP-30 returns it) in bech32. */
export function hexAddressToBech32(hex: string): string {
  const bytes = new Uint8Array(hex.match(/../g)!.map((b) => parseInt(b, 16)));
  const header = bytes[0]!;
  const networkId = header & 0x0f;
  const type = header >> 4;
  const prefix = type === 0b1110 || type === 0b1111 ? "stake" : "addr";
  const hrp = networkId === 1 ? prefix : `${prefix}_test`;
  return bech32.encode(hrp, bech32.toWords(bytes), 1023);
}

/**
 * The lovelace of a CBOR `Value` (CIP-30 `getBalance`): a coin (uint) or
 * `[coin, multiasset]`. Null when it is neither.
 */
export function lovelaceFromCborValue(hex: string): bigint | null {
  const bytes = hex.match(/../g)?.map((b) => parseInt(b, 16)) ?? [];
  let i = 0;
  const readUint = (): bigint | null => {
    const first = bytes[i++];
    if (first === undefined || first >> 5 !== 0) return null;
    const info = first & 0x1f;
    if (info < 24) return BigInt(info);
    const size = { 24: 1, 25: 2, 26: 4, 27: 8 }[info];
    if (size === undefined || i + size > bytes.length) return null;
    let value = 0n;
    for (let k = 0; k < size; k++) value = (value << 8n) | BigInt(bytes[i++]!);
    return value;
  };
  const first = bytes[0];
  if (first === undefined) return null;
  if (first >> 5 === 4) {
    i = 1; // a definite array header with a small length, or 0x9f (indefinite)
    if ((first & 0x1f) >= 24 && first !== 0x9f) return null;
  }
  return readUint();
}
