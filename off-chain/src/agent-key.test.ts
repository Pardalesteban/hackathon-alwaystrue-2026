import { describe, expect, it } from "vitest";

import { agentAddressFromMnemonic, newAgentMnemonic } from "./agent-key.js";
import { paymentKeyHash } from "./agent-wallet.js";
import { mnemonicAddress } from "./node.js";

// The browser-safe key generation (web app) and the Node derivation the MCP
// server uses must give the same agent address for the same words.

describe("agent key", () => {
  it("generates 24 distinct-looking BIP-39 words", () => {
    const a = newAgentMnemonic();
    expect(a).toHaveLength(24);
    expect(a.every((w) => /^[a-z]+$/.test(w))).toBe(true);
    expect(newAgentMnemonic().join(" ")).not.toBe(a.join(" "));
  });

  it.each([0, 1] as const)("browser and Node derive the same address (network %i)", async (networkId) => {
    const words = newAgentMnemonic();
    const browser = await agentAddressFromMnemonic(words, networkId);
    const node = await mnemonicAddress(words, networkId);
    expect(browser).toBe(node);
    expect(browser.startsWith(networkId === 1 ? "addr1" : "addr_test1")).toBe(true);
    expect(paymentKeyHash(browser)).toMatch(/^[0-9a-f]{56}$/);
  });
});
