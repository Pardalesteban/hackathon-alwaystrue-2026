import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

// The bundling helpers are plain ESM (run by npm before build/test).
import {
  knownSettingsModule,
  readKnownSettings,
  settingsEntry,
} from "../scripts/known-settings.mjs";
import { formatWalletId, parseWalletId } from "./agent-wallet.js";
import { knownSettings } from "./known-settings.js";

const SETTINGS = {
  seedUtxo: { txHash: "ab".repeat(32), outputIndex: 1 },
  authKeyHash: "cd".repeat(28),
  applyDelay: 0,
};

const dirs: string[] = [];
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "known-settings-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("knownSettings", () => {
  it("returns the entry of a known network, as a copy", () => {
    const table = { preprod: SETTINGS };
    const s = knownSettings("preprod", table);
    expect(s).toEqual(SETTINGS);
    s!.seedUtxo.outputIndex = 9;
    expect(table.preprod.seedUtxo.outputIndex).toBe(1);
  });

  it("is null for a network without an entry", () => {
    expect(knownSettings("preview", { preprod: SETTINGS })).toBeNull();
    expect(knownSettings("devnet", {})).toBeNull();
    expect(knownSettings("toString", {})).toBeNull();
  });

  it("the bundled table only holds well-formed public entries", () => {
    for (const n of ["preview", "preprod", "mainnet"]) {
      const s = knownSettings(n);
      if (s) expect(settingsEntry(s)).toEqual(s);
    }
    expect(knownSettings("devnet")).toBeNull();
  });
});

describe("bundling deployments/<network>.json", () => {
  it("reads only the settings entry of public networks", () => {
    const dir = tempDir();
    writeFileSync(
      join(dir, "preprod.json"),
      JSON.stringify({ network: "preprod", settings: SETTINGS, wallet: { seed: "x" } }),
    );
    writeFileSync(join(dir, "devnet.json"), JSON.stringify({ network: "devnet", settings: SETTINGS }));
    expect(readKnownSettings(dir)).toEqual({ preprod: SETTINGS });
    expect(knownSettingsModule(readKnownSettings(dir))).not.toContain("wallet");
  });

  it("degrades to an empty table: no directory, no file, no entry, malformed", () => {
    expect(readKnownSettings(join(tempDir(), "missing"))).toEqual({});
    const dir = tempDir();
    writeFileSync(join(dir, "preview.json"), JSON.stringify({ network: "preview" }));
    writeFileSync(join(dir, "preprod.json"), "{ not json");
    writeFileSync(
      join(dir, "mainnet.json"),
      JSON.stringify({ settings: { ...SETTINGS, authKeyHash: "12" } }),
    );
    expect(readKnownSettings(dir)).toEqual({});
    expect(knownSettingsModule({})).toContain("= {}");
  });
});

describe("wallet ids", () => {
  it("parses <tx hash>#<index> and formats it back", () => {
    const h = "AB".repeat(32);
    expect(parseWalletId(` ${h}#0 `)).toEqual({ txHash: h.toLowerCase(), outputIndex: 0 });
    expect(parseWalletId(`${h}.3`)?.outputIndex).toBe(3);
    expect(formatWalletId({ txHash: "ab".repeat(32), outputIndex: 2 })).toBe(`${"ab".repeat(32)}#2`);
    for (const bad of ["", h, `${h}#`, `${h.slice(2)}#0`, `${h}#-1`, `${h}#123456`, `${"zz".repeat(32)}#0`]) {
      expect(parseWalletId(bad), bad).toBeNull();
    }
  });
});
