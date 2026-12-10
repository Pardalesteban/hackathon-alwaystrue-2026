import { bech32 } from "bech32";

// Test fixtures: well-formed Shelley addresses built from arbitrary hashes.

const hex = (s: string) => s.match(/../g)!.map((b) => parseInt(b, 16));

/** A 28-byte hash made of one repeated byte ("ab" → "abab…"). */
export const hash28 = (byte: string) => byte.repeat(28);

function encode(header: number, parts: string[], testnet: boolean): string {
  const bytes = [header | (testnet ? 0 : 1), ...parts.flatMap(hex)];
  return bech32.encode(testnet ? "addr_test" : "addr", bech32.toWords(bytes), 1023);
}

/** Enterprise key address (header 0110). */
export const keyAddress = (keyHash: string, testnet = true) => encode(0x60, [keyHash], testnet);
/** Base key address with a key stake part (header 0000). */
export const baseAddress = (keyHash: string, stakeHash: string, testnet = true) =>
  encode(0x00, [keyHash, stakeHash], testnet);
/** Enterprise script address (header 0111). */
export const scriptAddress = (scriptHash: string, testnet = true) => encode(0x70, [scriptHash], testnet);
