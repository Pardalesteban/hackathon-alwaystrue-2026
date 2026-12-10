import { describe, expect, it } from "vitest";

import { baseAddress, hash28, keyAddress } from "../test/addresses";
import { hexAddressToBech32, installedWallets, lovelaceFromCborValue } from "./cip30";
import { bech32 } from "bech32";

const toHex = (address: string) =>
  Buffer.from(bech32.fromWords(bech32.decode(address, 1023).words)).toString("hex");

describe("CIP-30 helpers", () => {
  it("lists installed wallets, Lace first, without duplicates", () => {
    const enable = async () => ({});
    const cardano = {
      nami: { name: "Nami", icon: "n", apiVersion: "0.1.0", enable },
      lace: { name: "Lace", icon: "l", apiVersion: "0.1.0", enable },
      eternl: { name: "eternl", icon: "e", apiVersion: "0.1.0", enable },
      ccvault: { name: "Eternl", icon: "e", apiVersion: "0.1.0", enable },
      notAWallet: { name: "x" },
      flag: true,
    };
    expect(installedWallets(cardano).map((w) => w.key)).toEqual(["lace", "eternl", "nami"]);
    expect(installedWallets(undefined)).toEqual([]);
  });

  it("converts hex addresses to bech32", () => {
    const base = baseAddress(hash28("a1"), hash28("b2"));
    const ent = keyAddress(hash28("c3"), false);
    expect(hexAddressToBech32(toHex(base))).toBe(base);
    expect(hexAddressToBech32(toHex(ent))).toBe(ent);
  });

  it("reads the coin of a CBOR Value", () => {
    expect(lovelaceFromCborValue("00")).toBe(0n);
    expect(lovelaceFromCborValue("17")).toBe(23n);
    expect(lovelaceFromCborValue("1a05f5e100")).toBe(100_000_000n);
    expect(lovelaceFromCborValue("1b000000174876e800")).toBe(100_000_000_000n);
    expect(lovelaceFromCborValue("821a05f5e100a0")).toBe(100_000_000n);
    expect(lovelaceFromCborValue("a0")).toBeNull();
    expect(lovelaceFromCborValue("")).toBeNull();
  });
});
