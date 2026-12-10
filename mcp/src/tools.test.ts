import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { AgentPayResult, HistoryEntry, IntentRecord, WalletState } from "agent-wallet-sdk";
import { describe, expect, it } from "vitest";

import { parseDeployment } from "./config.js";
import { createServer } from "./server.js";
import {
  adaToLovelace,
  type AgentWalletPort,
  errorOutput,
  explorerLink,
  getBalance,
  getHistory,
  getPolicy,
  listPending,
  lovelaceToAda,
  pay,
} from "./tools.js";

// The tool handlers over an in-memory port (test fixtures only), and the
// server end to end over an in-memory MCP transport.

const ADA = 1_000_000n;
const NOW = 1_800_000_000_000;
const SHOP = "addr_test1vqshop";
const TX = "ab".repeat(32);
const INTENT = "cd".repeat(32);

const STATE = {
  owner: "01".repeat(28),
  agent: "02".repeat(28),
  agentValidUntil: NOW + 86_400_000,
  whitelist: [SHOP],
  blacklist: ["addr_test1vqdenied"],
  maxPerTx: 10n * ADA,
  maxPerWindow: 25n * ADA,
  windowLength: 3_600_000,
  windowStart: NOW - 600_000,
  spentInWindow: 6n * ADA,
  paused: false,
  lovelace: 44_500_000n,
  policyId: "aa".repeat(28),
} as unknown as WalletState;

type Calls = { pay: [string, bigint, string][]; waited: string[] };

function fakePort(overrides: Partial<AgentWalletPort> = {}): AgentWalletPort & { calls: Calls } {
  const calls: Calls = { pay: [], waited: [] };
  return {
    calls,
    network: "preprod",
    walletAddress: "addr_test1wallet",
    agentAddress: "addr_test1agent",
    getState: async () => STATE,
    protocolPaused: async () => false,
    now: async () => NOW,
    agentBalance: async () => 12n * ADA,
    async agentPay(to, lovelace, reason) {
      calls.pay.push([to, lovelace, reason]);
      return { status: "executed", txHash: TX, to, amount: lovelace } as AgentPayResult;
    },
    async waitForTx(hash) {
      calls.waited.push(hash);
      return true;
    },
    listIntents: async () => [],
    history: async () => [],
    ...overrides,
  };
}

describe("amounts", () => {
  it("converts ADA strings to lovelace exactly", () => {
    expect(adaToLovelace("12.5")).toBe(12_500_000n);
    expect(adaToLovelace("0.000001")).toBe(1n);
    expect(adaToLovelace("7")).toBe(7_000_000n);
    for (const bad of ["", "1.2345678", "-1", "1e6", "abc", "1,5"]) {
      expect(() => adaToLovelace(bad)).toThrow(/ADA amount/);
    }
    expect(lovelaceToAda(12_500_000n)).toBe("12.5");
    expect(lovelaceToAda(-5n * ADA)).toBe("-5");
  });

  it("links to an explorer on public networks only", () => {
    expect(explorerLink("preprod", TX)).toBe(`https://preprod.cardanoscan.io/transaction/${TX}`);
    expect(explorerLink("mainnet", TX)).toBe(`https://cardanoscan.io/transaction/${TX}`);
    expect(explorerLink("devnet", TX)).toBeNull();
  });
});

describe("get_policy", () => {
  it("reports limits and what remains in the window", async () => {
    const { result } = await getPolicy(fakePort());
    expect(result).toMatchObject({
      whitelist: [SHOP],
      max_per_payment: { ada: "10", lovelace: "10000000" },
      spent_in_window: { ada: "6" },
      remaining_in_window: { ada: "19" },
      wallet_paused: false,
      protocol_paused: false,
      agent_expired: false,
      can_pay_alone: true,
    });
  });

  it("a window that is over has the full limit left", async () => {
    const { result } = await getPolicy(fakePort({ now: async () => NOW + 3_600_000 }));
    expect(result).toMatchObject({ remaining_in_window: { ada: "25" }, window_started_at: null });
  });

  it("explains why the agent cannot pay alone", async () => {
    const { result } = await getPolicy(
      fakePort({
        getState: async () => ({ ...STATE, paused: true }),
        protocolPaused: async () => true,
      }),
    );
    expect(result.can_pay_alone).toBe(false);
    expect(result.message).toMatch(/paused this Agent Wallet.*protocol-wide/);
  });
});

describe("get_balance", () => {
  it("warns when the agent's fee balance is low", async () => {
    expect((await getBalance(fakePort())).result).toMatchObject({
      wallet_balance: { ada: "44.5" },
      agent_fee_balance: { ada: "12" },
      agent_fee_balance_low: false,
    });
    const low = (await getBalance(fakePort({ agentBalance: async () => 1n * ADA }))).result;
    expect(low.agent_fee_balance_low).toBe(true);
    expect(low.message).toMatch(/addr_test1agent/);
  });
});

describe("pay", () => {
  it("executed: pays in lovelace, waits, links the tx", async () => {
    const port = fakePort();
    const { result } = await pay(port, { to: SHOP, amount_ada: "2.5", reason: "invoice 9" });
    expect(port.calls.pay).toEqual([[SHOP, 2_500_000n, "invoice 9"]]);
    expect(port.calls.waited).toEqual([TX]);
    expect(result).toMatchObject({
      status: "executed",
      tx_hash: TX,
      amount: { ada: "2.5", lovelace: "2500000" },
      explorer_url: `https://preprod.cardanoscan.io/transaction/${TX}`,
      confirmed: true,
    });
  });

  it("pending_approval: returns the intent id and tells the model to wait", async () => {
    const port = fakePort({
      agentPay: async (to, amount, reason) => ({
        status: "pending_approval",
        reason: "The destination is not in the whitelist.",
        intent: { id: INTENT, to, amount, reason, createdAt: NOW },
      }),
    });
    const { result, isError } = await pay(port, { to: "addr_test1other", amount_ada: "3", reason: "inv 3" });
    expect(isError).toBeUndefined();
    expect(result).toMatchObject({ status: "pending_approval", intent_id: INTENT });
    expect(result.message).toMatch(/owner must approve.*do not retry/);
  });

  it("rejected: says nothing was paid", async () => {
    const port = fakePort({
      agentPay: async () => ({ status: "rejected", reason: "The destination is blacklisted." }),
    });
    const { result } = await pay(port, { to: "addr_test1vqdenied", amount_ada: "1", reason: "x y z" });
    expect(result).toMatchObject({ status: "rejected", why: "The destination is blacklisted." });
    expect(port.calls.waited).toEqual([]);
  });

  it("an unconfirmed payment is reported as such, not as a failure", async () => {
    const { result } = await pay(fakePort({ waitForTx: async () => false }), {
      to: SHOP,
      amount_ada: "1",
      reason: "invoice 10",
    });
    expect(result).toMatchObject({ status: "executed", confirmed: false });
    expect(result.message).toMatch(/Do not pay again/);
  });
});

describe("list_pending and get_history", () => {
  const intents: IntentRecord[] = [
    { id: INTENT, to: SHOP, amount: 15n * ADA, reason: "inv 1", createdAt: NOW, blockTime: NOW, status: "pending" },
    {
      id: TX,
      to: SHOP,
      amount: 12n * ADA,
      reason: "inv 2",
      createdAt: NOW - 1,
      blockTime: NOW - 1,
      status: "approved",
      resolvedBy: "ef".repeat(32),
      resolvedAt: NOW,
    },
  ];

  it("lists intents with their status, filtered on request", async () => {
    const port = fakePort({ listIntents: async () => intents });
    const all = (await listPending(port, {})).result;
    expect(all).toMatchObject({ count: 2, pending: 1 });
    const approved = (await listPending(port, { status: "approved" })).result;
    expect(approved.intents).toEqual([
      expect.objectContaining({ intent_id: TX, status: "approved", amount: { ada: "12", lovelace: "12000000" } }),
    ]);
  });

  it("history has strings for amounts", async () => {
    const entries: HistoryEntry[] = [
      { txHash: TX, blockTime: NOW, kind: "agent_payment", delta: -5n * ADA, to: [{ address: SHOP, lovelace: 5n * ADA }], reason: "coffee" },
    ];
    let asked = 0;
    const { result } = await getHistory(
      fakePort({
        history: async (limit) => {
          asked = limit;
          return entries;
        },
      }),
      {},
    );
    expect(asked).toBe(20);
    expect(result.transactions).toEqual([
      expect.objectContaining({ kind: "agent_payment", change: { ada: "-5", lovelace: "-5000000" }, reason: "coffee" }),
    ]);
    expect(() => JSON.stringify(result)).not.toThrow(); // no bigints left
  });
});

describe("errors", () => {
  it("redacts secrets and truncates", () => {
    const secret = "word ".repeat(24).trim();
    const out = errorOutput(new Error(`failed with ${secret} and key preprodABCDEFGH`), [secret, "preprodABCDEFGH"]);
    expect(out.isError).toBe(true);
    expect(out.result.message).toBe("failed with [redacted] and key [redacted]");
    expect(String(errorOutput("x".repeat(2000), []).result.message).length).toBeLessThan(700);
  });
});

describe("configuration", () => {
  it("parses the deployment line and names what is missing", () => {
    const good = {
      seed: { txHash: "ab".repeat(32), outputIndex: 0 },
      settings: { policyId: "11".repeat(28), tokenName: "", address: "addr_test1settings" },
      policyId: "aa".repeat(28),
      nftName: "cd".repeat(32),
      address: "addr_test1wallet",
    };
    expect(parseDeployment(JSON.stringify(good))).toEqual(good);
    expect(parseDeployment(undefined)).toMatch(/not set/);
    expect(parseDeployment("{")).toMatch(/not valid JSON/);
    expect(parseDeployment(JSON.stringify({ ...good, policyId: "x" }))).toMatch(/missing fields/);
  });
});

describe("MCP server", () => {
  async function connected(port: AgentWalletPort | Error, secrets: string[] = []) {
    const server = createServer(async () => {
      if (port instanceof Error) throw port;
      return port;
    }, secrets);
    const client = new Client({ name: "test", version: "0.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    return client;
  }

  it("lists the five tools with their policy descriptions", async () => {
    const client = await connected(fakePort());
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "get_balance",
      "get_history",
      "get_policy",
      "list_pending",
      "pay",
    ]);
    const payTool = tools.find((t) => t.name === "pay")!;
    expect(payTool.description).toMatch(/whitelist/);
    expect(payTool.description).toMatch(/blacklisted/);
    expect(payTool.inputSchema.required?.sort()).toEqual(["amount_ada", "reason", "to"]);
  });

  it("pay validates its input and returns JSON text", async () => {
    const port = fakePort();
    const client = await connected(port);
    const ok = await client.callTool({
      name: "pay",
      arguments: { to: SHOP, amount_ada: "1.25", reason: "invoice 11" },
    });
    const text = (ok.content as { type: string; text: string }[])[0]!.text;
    expect(JSON.parse(text)).toMatchObject({ status: "executed", amount: { lovelace: "1250000" } });
    const bad = await client.callTool({
      name: "pay",
      arguments: { to: SHOP, amount_ada: "1,25", reason: "invoice 11" },
    });
    expect(bad.isError).toBe(true);
    expect(port.calls.pay).toHaveLength(1);
  });

  it("configuration and chain errors come back as tool errors, without secrets", async () => {
    const secret = "alpha bravo charlie delta echo foxtrot";
    const client = await connected(new Error(`cannot connect (${secret})`), [secret]);
    const res = await client.callTool({ name: "get_balance", arguments: {} });
    expect(res.isError).toBe(true);
    const text = (res.content as { text: string }[])[0]!.text;
    expect(text).toContain("[redacted]");
    expect(text).not.toContain("alpha bravo");
  });
});
