import type { HistoryEntry, IntentRecord } from "agent-wallet-sdk";
import { describe, expect, it } from "vitest";

import { baseAddress, hash28, keyAddress, scriptAddress } from "../test/addresses";
import { activityItems, pendingRequests, requestCause, settledRequests, windowView } from "./viewModels";

const now = 1_800_000_000_000;
const HOUR = 3_600_000;
const allowed = baseAddress(hash28("a1"), hash28("a2"));
const other = keyAddress(hash28("b1"));
const denied = keyAddress(hash28("c1"));
const walletHash = hash28("d1");

const state = {
  blacklist: [denied],
  whitelist: [allowed],
  lovelace: 100_000_000n,
  policyId: walletHash,
  paused: false,
  agentValidUntil: now + 24 * HOUR,
  maxPerTx: 10_000_000n,
  maxPerWindow: 25_000_000n,
  windowStart: now - HOUR,
  windowLength: 24 * HOUR,
  spentInWindow: 20_000_000n,
};

const intent = (over: Partial<IntentRecord>): IntentRecord => ({
  id: "11".repeat(32),
  to: allowed,
  amount: 1_000_000n,
  reason: "Hosting invoice",
  createdAt: now - 1000,
  blockTime: now - 900,
  status: "pending",
  ...over,
});

describe("windowView", () => {
  it("shows the running window", () => {
    expect(windowView(state, now)).toEqual({ spent: 20_000_000n, limit: 25_000_000n, percent: 80, resetsAt: now + 23 * HOUR });
  });

  it("is empty once the window is over or before the first spend", () => {
    expect(windowView(state, now + 24 * HOUR)).toMatchObject({ spent: 0n, percent: 0, resetsAt: null });
    expect(windowView({ ...state, windowStart: 0, spentInWindow: 0n }, now)).toMatchObject({ spent: 0n, resetsAt: null });
  });
});

describe("requestCause", () => {
  const cause = (over: Partial<typeof state>, i: Partial<IntentRecord> = {}, protocolPaused = false) =>
    requestCause({ ...state, ...over }, intent(i), now, protocolPaused);

  it("names the rule the owner's signature lifts", () => {
    expect(cause({}, { to: other })).toBe("notWhitelisted");
    expect(cause({}, { amount: 11_000_000n })).toBe("overPerTx");
    expect(cause({}, { amount: 6_000_000n })).toBe("overWindow");
    expect(cause({ paused: true })).toBe("paused");
    expect(cause({}, {}, true)).toBe("protocolPaused");
    expect(cause({ agentValidUntil: now })).toBe("expired");
    expect(cause({})).toBe("withinPolicy");
  });

  it("flags what approving cannot fix", () => {
    expect(cause({}, { to: denied })).toBe("blacklisted");
    expect(cause({}, { to: scriptAddress(walletHash) })).toBe("toWallet");
    expect(cause({}, { amount: 100_000_000n })).toBe("insufficient");
    expect(cause({}, { to: "not an address" })).toBe("blacklisted");
  });
});

describe("pending and settled requests", () => {
  const intents = [
    intent({ id: "a".repeat(64), blockTime: now - 5000 }),
    intent({ id: "b".repeat(64), blockTime: now - 1000, to: denied }),
    intent({ id: "c".repeat(64), status: "approved", resolvedBy: "e".repeat(64), resolvedAt: now - 100 }),
    intent({ id: "d".repeat(64), status: "rejected", resolvedBy: "f".repeat(64), resolvedAt: now - 50 }),
  ];

  it("keeps the pending ones, newest first, with whether they can be approved", () => {
    const views = pendingRequests(state, intents, now, false);
    expect(views.map((v) => [v.intent.id[0], v.cause, v.canApprove])).toEqual([
      ["b", "blacklisted", false],
      ["a", "withinPolicy", true],
    ]);
  });

  it("orders the settled ones by resolution", () => {
    expect(settledRequests(intents).map((i) => i.id[0])).toEqual(["d", "c"]);
  });
});

describe("activityItems", () => {
  it("merges the wallet history with the rejected requests", () => {
    const history: HistoryEntry[] = [
      { txHash: "01".repeat(32), blockTime: now - 300, kind: "agent_payment", delta: -2_000_000n, to: [{ address: allowed, lovelace: 2_000_000n }], reason: "API credits" },
      { txHash: "02".repeat(32), blockTime: now - 400, kind: "deposit", delta: 50_000_000n, to: [] },
      { txHash: "03".repeat(32), blockTime: now - 100, kind: "approved_payment", delta: -3_000_000n, to: [{ address: other, lovelace: 3_000_000n }], reason: "New vendor", intent: "aa".repeat(32) },
    ];
    const rejected = intent({ id: "bb".repeat(64).slice(0, 64), status: "rejected", resolvedBy: "04".repeat(32), resolvedAt: now - 200, to: other, amount: 7_000_000n, reason: "Unknown shop" });
    const items = activityItems(history, [rejected, intent({})]);
    expect(items.map((i) => [i.kind, i.direction, i.amount, i.time])).toEqual([
      ["approved", -1, 3_000_000n, now - 100],
      ["rejected", 0, 7_000_000n, now - 200],
      ["auto", -1, 2_000_000n, now - 300],
      ["deposit", 1, 50_000_000n, now - 400],
    ]);
    expect(items[1]).toMatchObject({ txHash: "04".repeat(32), to: other, reason: "Unknown shop" });
    expect(items[0]).toMatchObject({ to: other, intentId: "aa".repeat(32), reason: "New vendor" });
    expect(items[3]!.to).toBeUndefined();
  });
});
