import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { settingsRefFor, walletDeployment } from "agent-wallet-sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { resolveAgentKey } from "./agent-key.js";
import { loadConfig, mcpPaths } from "./config.js";
import { createServer } from "./server.js";
import { type AgentPort, getAgentAddress, type SelectionView, useWallet, type WalletCheck } from "./tools.js";
import {
  deploymentFromId,
  NO_WALLET_SELECTED,
  readWalletChoice,
  selectWallet,
  writeWalletChoice,
} from "./wallet-choice.js";

// The agent's key, the wallet choice and the tools that use them (temp dirs
// and in-memory fixtures; no chain).

const WORDS_A = Array.from({ length: 24 }, () => "abandon");
const WORDS_B = Array.from({ length: 12 }, () => "zoo");
const SETTINGS = {
  seedUtxo: { txHash: "ab".repeat(32), outputIndex: 1 },
  authKeyHash: "cd".repeat(28),
  applyDelay: 0,
};
const ID = `${"ef".repeat(32)}#0`;
const MY_KEY = "11".repeat(28);
const OTHER_KEY = "22".repeat(28);

const dirs: string[] = [];
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "agent-mcp-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const mode = (file: string) => statSync(file).mode & 0o777;

describe("agent key precedence", () => {
  it("AGENT_MNEMONIC wins over the key file, which is left untouched", () => {
    const file = join(tempDir(), ".agent-key");
    writeFileSync(file, WORDS_B.join(" "), { mode: 0o600 });
    const key = resolveAgentKey({ envMnemonic: ` ${WORDS_A.join("  ")} `, file, generate: () => WORDS_B });
    expect(key.source).toBe("env");
    expect(key.words).toEqual(WORDS_A);
    expect(readFileSync(file, "utf-8")).toBe(WORDS_B.join(" "));
  });

  it("then the key file", () => {
    const file = join(tempDir(), ".agent-key");
    writeFileSync(file, `${WORDS_B.join(" ")}\n`, { mode: 0o600 });
    const key = resolveAgentKey({ envMnemonic: "  ", file, generate: () => WORDS_A });
    expect(key).toMatchObject({ source: "file", words: WORDS_B });
  });

  it("else generates one into the file, mode 0600, and reuses it next time", () => {
    const file = join(tempDir(), ".agent-key");
    let calls = 0;
    const generate = () => (calls++, WORDS_A);
    const first = resolveAgentKey({ envMnemonic: undefined, file, generate });
    expect(first.source).toBe("generated");
    expect(mode(file)).toBe(0o600);
    expect(readFileSync(file, "utf-8").trim().split(" ")).toEqual(WORDS_A);
    const second = resolveAgentKey({ envMnemonic: undefined, file, generate });
    expect(second).toMatchObject({ source: "file", words: WORDS_A });
    expect(calls).toBe(1);
  });

  it("tightens a key file readable by others", () => {
    const file = join(tempDir(), ".agent-key");
    writeFileSync(file, WORDS_B.join(" "));
    chmodSync(file, 0o644);
    resolveAgentKey({ envMnemonic: undefined, file, generate: () => WORDS_A });
    expect(mode(file)).toBe(0o600);
  });

  it("refuses a malformed key without quoting it", () => {
    const file = join(tempDir(), ".agent-key");
    writeFileSync(file, "secretword1 secretword2", { mode: 0o600 });
    expect(() => resolveAgentKey({ envMnemonic: undefined, file, generate: () => WORDS_A })).toThrow(
      /found 2 words/,
    );
    try {
      resolveAgentKey({ envMnemonic: "only three words", file, generate: () => WORDS_A });
    } catch (error) {
      expect(String(error)).not.toMatch(/only|three/);
    }
  });
});

describe("wallet choice", () => {
  it("reads, normalises and writes {network, id}", () => {
    const file = join(tempDir(), ".agent-wallet.json");
    expect(readWalletChoice(file)).toBeNull();
    writeWalletChoice(file, { network: "preprod", id: ID.toUpperCase() });
    expect(readWalletChoice(file)).toEqual({ network: "preprod", id: ID });
    writeFileSync(file, "{ nope");
    expect(() => readWalletChoice(file)).toThrow(/not valid JSON/);
    writeFileSync(file, JSON.stringify({ network: "preprod", id: "abc#0" }));
    expect(() => readWalletChoice(file)).toThrow(/malformed/);
  });

  it("parses and validates the id when deriving a deployment", () => {
    expect(deploymentFromId("abc#1", "preprod", 0, SETTINGS)).toMatch(/not an Agent Wallet id/);
    expect(deploymentFromId(ID, "devnet", 0, null)).toMatch(/no protocol Settings for devnet/);
    const d = deploymentFromId(ID, "preprod", 0, SETTINGS);
    expect(d).toEqual(walletDeployment({ txHash: "ef".repeat(32), outputIndex: 0 }, settingsRefFor(SETTINGS, 0), 0));
  });

  const base = { network: "preprod", networkId: 0 as const, settings: SETTINGS };

  it("AGENT_WALLET_DEPLOYMENT wins over the saved choice", () => {
    const env = deploymentFromId(`${"aa".repeat(32)}#3`, "preprod", 0, SETTINGS);
    const s = selectWallet({ ...base, envDeployment: JSON.stringify(env), choice: { network: "preprod", id: ID } });
    expect(s).toMatchObject({ source: "env", id: `${"aa".repeat(32)}#3` });
    expect(selectWallet({ ...base, envDeployment: "{", choice: { network: "preprod", id: ID } })).toMatchObject({
      source: "env",
      problem: expect.stringMatching(/not valid JSON/),
    });
  });

  it("then the saved choice, derived from the id and the known Settings", () => {
    const s = selectWallet({ ...base, envDeployment: " ", choice: { network: "preprod", id: ID } });
    expect(s).toMatchObject({ source: "file", id: ID });
    expect("deployment" in s && s.deployment.address).toBe((deploymentFromId(ID, "preprod", 0, SETTINGS) as { address: string }).address);
  });

  it("then AGENT_WALLET_ID (a host that cannot save the choice)", () => {
    const other = `${"bb".repeat(32)}#1`;
    const s = selectWallet({ ...base, envDeployment: undefined, envId: ` ${other} `, choice: { network: "preprod", id: ID } });
    expect(s).toMatchObject({ source: "env", id: other });
    expect(selectWallet({ ...base, envDeployment: undefined, envId: "nope", choice: null })).toMatchObject({
      source: "env",
      problem: expect.stringMatching(/^AGENT_WALLET_ID: .*not an Agent Wallet id/),
    });
  });

  it("explains when there is none, or it cannot be used", () => {
    expect(selectWallet({ ...base, envDeployment: undefined, choice: null })).toEqual({
      source: "none",
      problem: NO_WALLET_SELECTED,
    });
    expect(selectWallet({ ...base, envDeployment: undefined, choice: { network: "preview", id: ID } })).toMatchObject({
      problem: expect.stringMatching(/on preview, but this server is on preprod/),
    });
    expect(selectWallet({ ...base, settings: null, envDeployment: undefined, choice: { network: "preprod", id: ID } })).toMatchObject({
      problem: expect.stringMatching(/no protocol Settings/),
    });
    expect(selectWallet({ ...base, envDeployment: undefined, choice: new Error("bad file") })).toEqual({
      source: "file",
      problem: "bad file",
    });
  });
});

describe("loadConfig with nothing configured", () => {
  const KEYS = ["AGENT_MNEMONIC", "AGENT_WALLET_DEPLOYMENT", "AGENT_WALLET_ID", "MCP_AUTH_TOKEN", "CARDANO_NETWORK", "INDEXER_URL", "BLOCKFROST_PROJECT_ID", "DEMETER_API_KEY"];
  let saved: Record<string, string | undefined>;
  beforeEach(() => {
    saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
    for (const k of KEYS) delete process.env[k];
  });
  afterEach(() => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it("generates the key in its home, defaults to preprod and has no wallet", () => {
    const home = tempDir();
    const paths = { ...mcpPaths(home), rootEnv: join(home, "no-root.env") };
    const r = loadConfig({ paths, generate: () => WORDS_A });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.config.key.source).toBe("generated");
    expect(mode(paths.keyFile)).toBe(0o600);
    expect(r.config.env.network).toBe("preprod");
    expect(r.config.wallet).toEqual({ source: "none", problem: NO_WALLET_SELECTED });
    expect(r.config.secrets).toContain(WORDS_A.join(" "));
    expect(JSON.stringify(r.config.key)).not.toContain("abandon");
  });

  it("on a serverless host, never generates a key (it would be lost)", () => {
    const home = tempDir();
    const paths = { ...mcpPaths(home), rootEnv: join(home, "no-root.env") };
    const r = loadConfig({ paths, generate: () => WORDS_A, serverless: true });
    expect(r).toEqual({ ok: false, problems: [expect.stringMatching(/AGENT_MNEMONIC/)] });
    expect(() => statSync(paths.keyFile)).toThrow();
    process.env.AGENT_MNEMONIC = WORDS_A.join(" ");
    process.env.MCP_AUTH_TOKEN = "t".repeat(64);
    const ok = loadConfig({ paths, serverless: true });
    expect(ok.ok && ok.config.serverless).toBe(true);
    expect(ok.ok && ok.config.key.source).toBe("env");
    expect(ok.ok && ok.config.secrets).toContain("t".repeat(64));
  });

  it("takes the network of the saved choice when none is set", () => {
    const home = tempDir();
    const paths = { ...mcpPaths(home), rootEnv: join(home, "no-root.env") };
    writeWalletChoice(paths.choiceFile, { network: "preview", id: ID });
    const r = loadConfig({ paths, generate: () => WORDS_A });
    expect(r.ok && r.config.env.network).toBe("preview");
  });
});

// ---------------------------------------------------------------------------
// get_agent_address and use_wallet over a fixture port

const MY_ADDRESS = "addr_test1qagent";

function fakeAgent(check: WalletCheck, selection: SelectionView = { source: "none", problem: NO_WALLET_SELECTED }) {
  const selected: string[] = [];
  const agent: AgentPort & { selected: string[] } = {
    selected,
    network: "preprod",
    agentAddress: async () => MY_ADDRESS,
    agentKeyHash: async () => MY_KEY,
    agentBalance: async () => 3_000_000n,
    walletSelection: () => selection,
    checkWallet: async () => check,
    async selectWallet(id) {
      selected.push(id);
    },
  };
  return agent;
}

const found = (agentKeyHash: string): WalletCheck => ({
  status: "found",
  address: "addr_test1wallet",
  agentKeyHash,
  lovelace: 40_000_000n,
  paused: false,
});

describe("use_wallet", () => {
  it("rejects a wallet whose agent is another key, and selects nothing", async () => {
    const agent = fakeAgent(found(OTHER_KEY));
    const out = await useWallet(agent, { id: ID });
    expect(out.isError).toBe(true);
    expect(out.result).toMatchObject({ status: "not_changed", reason: "otherAgent" });
    expect(String(out.result.message)).toMatch(/agent is another key/);
    expect(String(out.result.message)).toContain(MY_ADDRESS);
    expect(agent.selected).toEqual([]);
  });

  it("selects a wallet whose agent is this key", async () => {
    const agent = fakeAgent(found(MY_KEY));
    const out = await useWallet(agent, { id: ID });
    expect(out.isError).toBeUndefined();
    expect(out.result).toMatchObject({ status: "selected", wallet_balance: { ada: "40" } });
    expect(agent.selected).toEqual([ID]);
  });

  it("rejects unknown wallets and bad ids", async () => {
    const missing = await useWallet(fakeAgent({ status: "notFound", address: "addr_test1w" }), { id: ID });
    expect(missing.result).toMatchObject({ reason: "notFound" });
    const bad = await useWallet(fakeAgent({ status: "underivable", problem: "not an id" }), { id: "x" });
    expect(bad.result).toMatchObject({ reason: "underivable", message: "not an id" });
  });

  it("does not override AGENT_WALLET_DEPLOYMENT", async () => {
    const agent = fakeAgent(found(MY_KEY), { source: "env", id: ID, deployment: { address: "addr_test1w" } });
    const out = await useWallet(agent, { id: ID });
    expect(out.isError).toBe(true);
    expect(String(out.result.message)).toMatch(/AGENT_WALLET_DEPLOYMENT/);
    expect(agent.selected).toEqual([]);
  });
});

describe("get_agent_address", () => {
  it("reports the address, a low fee balance and no wallet", async () => {
    const out = await getAgentAddress(fakeAgent(found(MY_KEY)));
    expect(out.result).toMatchObject({
      agent_address: MY_ADDRESS,
      agent_fee_balance: { ada: "3" },
      agent_fee_balance_low: true,
      wallet_selected: false,
      wallet: null,
    });
  });

  it("still gives the address when the balance cannot be read", async () => {
    const agent = { ...fakeAgent(found(MY_KEY)), agentBalance: async () => Promise.reject(new Error("offline")) };
    const out = await getAgentAddress(agent);
    expect(out.result).toMatchObject({ agent_address: MY_ADDRESS, agent_fee_balance: null, balance_error: "offline" });
  });
});

describe("MCP server with the agent tools", () => {
  it("lists seven tools; wallet tools explain how to select a wallet", async () => {
    const agent = fakeAgent(found(MY_KEY));
    const server = createServer(async () => Promise.reject(new Error(NO_WALLET_SELECTED)), [], async () => agent);
    const client = new Client({ name: "test", version: "0.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "get_agent_address",
      "get_balance",
      "get_history",
      "get_policy",
      "list_pending",
      "pay",
      "use_wallet",
    ]);
    const res = await client.callTool({ name: "get_policy", arguments: {} });
    expect(res.isError).toBe(true);
    expect((res.content as { text: string }[])[0]!.text).toMatch(/use_wallet/);
    const addr = await client.callTool({ name: "get_agent_address", arguments: {} });
    expect(JSON.parse((addr.content as { text: string }[])[0]!.text)).toMatchObject({ agent_address: MY_ADDRESS });
    const use = await client.callTool({ name: "use_wallet", arguments: { id: ID } });
    expect(JSON.parse((use.content as { text: string }[])[0]!.text)).toMatchObject({ status: "selected" });
  });
});
