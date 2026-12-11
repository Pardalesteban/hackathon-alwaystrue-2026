import { describe, expect, it } from "vitest";

import { parseConfig, parseSettings, providerLabel } from "./config";
import { parseOutRef } from "./walletId";

const seed = `${"cd".repeat(32)}#1`;
const auth = "ef".repeat(28);

describe("parseConfig", () => {
  it("defaults to preprod on public Koios", () => {
    const r = parseConfig({}, () => null);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.config.network).toBe("preprod");
    expect(r.config.provider.kind).toBe("koios");
    expect(r.config.devnet).toBe(false);
    expect(r.config.settings).toBeNull();
    expect(r.config.settingsIssue).toBe("missing");
    expect(providerLabel(r.config.provider)).toBe("Koios");
  });

  it("prefers a devnet indexer, then Blockfrost", () => {
    const yaci = parseConfig({ VITE_CARDANO_NETWORK: "preview", VITE_INDEXER_URL: "http://localhost:8080/api/v1/", VITE_BLOCKFROST_PROJECT_ID: "x" });
    expect(yaci.ok && yaci.config.provider.kind).toBe("yaci");
    expect(yaci.ok && yaci.config.devnet).toBe(true);
    const dm = parseConfig({ VITE_DEMETER_API_KEY: "dmKey" });
    expect(dm.ok && dm.config.provider.kind).toBe("demeter");
    const bf = parseConfig({ VITE_BLOCKFROST_PROJECT_ID: "preprodKey", VITE_INDEXER_URL: "  " });
    expect(bf.ok && bf.config.provider.kind).toBe("blockfrost");
  });

  it("uses the SDK's bundled Settings when VITE_SETTINGS_* are blank; VITE_ values override", () => {
    const bundled = { seedUtxo: parseOutRef(seed)!, authKeyHash: auth, applyDelay: 0 };
    const known = (n: string) => (n === "preprod" ? bundled : null);
    const r = parseConfig({ VITE_SETTINGS_SEED_UTXO: " " }, known);
    expect(r.ok && r.config.settings).toEqual(bundled);
    expect(r.ok && r.config.settingsIssue).toBeNull();
    const other = `${"12".repeat(32)}#4`;
    const o = parseConfig({ VITE_SETTINGS_SEED_UTXO: other, VITE_SETTINGS_AUTH_KEY_HASH: auth }, known);
    expect(o.ok && o.config.settings?.seedUtxo).toEqual(parseOutRef(other));
    const pv = parseConfig({ VITE_CARDANO_NETWORK: "preview" }, known);
    expect(pv.ok && pv.config.settingsIssue).toBe("missing");
    const dev = parseConfig({ VITE_INDEXER_URL: "http://localhost:8080/api/v1/" }, known);
    expect(dev.ok && dev.config.settingsIssue).toBe("missing");
  });

  it("the real SDK table gives a well-formed preprod default when bundled", () => {
    const r = parseConfig({});
    if (r.ok && r.config.settings) expect(r.config.settings.authKeyHash).toMatch(/^[0-9a-f]{56}$/);
  });

  it("refuses an unknown network", () => {
    expect(parseConfig({ VITE_CARDANO_NETWORK: "devnet" })).toEqual({ ok: false, badNetwork: "devnet" });
  });
});

describe("parseSettings", () => {
  it("reads a complete Settings deployment", () => {
    const r = parseSettings({ VITE_SETTINGS_SEED_UTXO: seed, VITE_SETTINGS_AUTH_KEY_HASH: auth.toUpperCase(), VITE_SETTINGS_APPLY_DELAY_MS: "60000" });
    expect(r.issue).toBeNull();
    expect(r.settings).toEqual({ seedUtxo: parseOutRef(seed), authKeyHash: auth, applyDelay: 60000 });
  });

  it("defaults the apply delay to 0", () => {
    expect(parseSettings({ VITE_SETTINGS_SEED_UTXO: seed, VITE_SETTINGS_AUTH_KEY_HASH: auth }).settings?.applyDelay).toBe(0);
  });

  it("flags malformed values", () => {
    expect(parseSettings({ VITE_SETTINGS_SEED_UTXO: "nope", VITE_SETTINGS_AUTH_KEY_HASH: auth }).issue).toBe("invalid");
    expect(parseSettings({ VITE_SETTINGS_SEED_UTXO: seed, VITE_SETTINGS_AUTH_KEY_HASH: "12" }).issue).toBe("invalid");
    expect(parseSettings({ VITE_SETTINGS_SEED_UTXO: seed, VITE_SETTINGS_AUTH_KEY_HASH: auth, VITE_SETTINGS_APPLY_DELAY_MS: "-1" }).issue).toBe("invalid");
    expect(parseSettings({ VITE_SETTINGS_AUTH_KEY_HASH: auth }).issue).toBe("invalid");
  });
});

describe("parseOutRef", () => {
  it("accepts #, . or : and normalises case", () => {
    const h = "AB".repeat(32);
    expect(parseOutRef(`${h}#0`)).toEqual({ txHash: h.toLowerCase(), outputIndex: 0 });
    expect(parseOutRef(` ${h}.3 `)).toEqual({ txHash: h.toLowerCase(), outputIndex: 3 });
    expect(parseOutRef(`${h}:12`)?.outputIndex).toBe(12);
    expect(parseOutRef(`${h}`)).toBeNull();
    expect(parseOutRef(`${h.slice(2)}#0`)).toBeNull();
  });
});
