import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { agentAddressFromMnemonic } from "agent-wallet-sdk";
import { mnemonicAddress } from "agent-wallet-sdk/node";
import { describe, expect, it } from "vitest";

import { generateAgentKey, MASK, registerCommand, useWalletCommand } from "./agentKey";

const ID = `${"ab".repeat(32)}#0`;

describe("agent key generated in the browser", () => {
  it("gives the address the MCP server derives from the same words", async () => {
    const key = await generateAgentKey(0);
    expect(key.words).toHaveLength(24);
    expect(key.address).toBe(await mnemonicAddress(key.words, 0));
    expect(key.address).toBe(await agentAddressFromMnemonic(key.words, 0));
    expect(key.address.startsWith("addr_test1")).toBe(true);
  });

  it("the shown command never contains the words; the copied one does", async () => {
    const { words } = await generateAgentKey(0);
    const cmd = registerCommand(words, ID);
    for (const w of words) expect(cmd.display.split(/[\s"]+/)).not.toContain(w);
    expect(cmd.display).toBe(`just mcp-register "${MASK}" ${ID}`);
    expect(cmd.copy).toBe(`just mcp-register "${words.join(" ")}" ${ID}`);
    expect(registerCommand(words).display).toBe(`just mcp-register "${MASK}"`);
    expect(useWalletCommand(ID)).toBe(`just use-wallet ${ID}`);
  });

  it("the words never reach browser storage or the URL", () => {
    const sources = ["../screens/CreateWallet.tsx", "./agentKey.ts"].map((f) =>
      readFileSync(resolve(__dirname, f), "utf-8"),
    );
    for (const src of sources) {
      expect(src).not.toMatch(/localStorage|sessionStorage|history\.(push|replace)State|location\.hash\s*=|console\./);
    }
    // The only remembered values are the wallet id and the agent's address.
    const create = sources[0]!;
    for (const call of create.match(/\badd\([^)]*\)/g) ?? []) expect(call).not.toMatch(/words|mnemonic|generated/i);
  });
});
