import { MAX_LIST_LEN } from "agent-wallet-sdk";
import { describe, expect, it } from "vitest";

import { baseAddress, hash28, keyAddress, scriptAddress } from "../test/addresses";
import { toDateTimeLocal } from "./format";
import {
  isPolicyFormDirty,
  checkAddress,
  checkAgentField,
  emptyPolicyForm,
  formToPolicy,
  HOUR_MS,
  parseAgentAddress,
  policyChanges,
  type PolicyForm,
  policyToForm,
} from "./policyForm";

const now = new Date(2026, 11, 10, 12, 0).getTime();
const a = keyAddress(hash28("a1"));
const b = baseAddress(hash28("b2"), hash28("c3"));
const s = scriptAddress(hash28("d4"));

const form = (over: Partial<PolicyForm> = {}): PolicyForm => ({
  whitelist: [a],
  blacklist: [s],
  maxPerTxAda: "10",
  maxPerWindowAda: "50,5",
  windowHours: "24",
  agentValidUntil: toDateTimeLocal(now + 7 * 24 * HOUR_MS),
  ...over,
});

const opts = { networkId: 0, now, requireFuture: true };

describe("checkAddress / parseAgentAddress", () => {
  it("accepts addresses of the app's network only", () => {
    expect(checkAddress(a, 0)).toBeNull();
    expect(checkAddress(b, 0)).toBeNull();
    expect(checkAddress(s, 0)).toBeNull();
    expect(checkAddress(keyAddress(hash28("a1"), false), 0)).toBe("wrongNetwork");
    expect(checkAddress(a, 1)).toBe("wrongNetwork");
    expect(checkAddress("", 0)).toBe("empty");
    expect(checkAddress("addr_test1notbech32", 0)).toBe("invalid");
    expect(checkAddress("stake_test1abc", 0)).toBe("invalid");
  });

  it("takes the agent's payment key hash and refuses script addresses", () => {
    expect(parseAgentAddress(` ${b} `, 0)).toEqual({ ok: true, address: b, keyHash: hash28("b2") });
    expect(parseAgentAddress(s, 0)).toEqual({ ok: false, code: "scriptAddress" });
    expect(parseAgentAddress("x", 0)).toEqual({ ok: false, code: "invalid" });
  });
});

describe("formToPolicy", () => {
  it("converts ADA, hours and the local date to SDK units", () => {
    const r = formToPolicy(form({ windowHours: "1,5" }), opts);
    expect(r).toEqual({
      ok: true,
      policy: {
        whitelist: [a],
        blacklist: [s],
        maxPerTx: 10_000_000n,
        maxPerWindow: 50_500_000n,
        windowLength: 1.5 * HOUR_MS,
        agentValidUntil: now + 7 * 24 * HOUR_MS,
      },
    });
  });

  it("reports each invalid field", () => {
    const r = formToPolicy(
      form({ maxPerTxAda: "-1", maxPerWindowAda: "", windowHours: "0", agentValidUntil: "mañana" }),
      opts,
    );
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors).toEqual({ maxPerTx: "amount", maxPerWindow: "amount", windowLength: "window", agentValidUntil: "date" });
  });

  it("requires a future expiry only when asked", () => {
    const past = form({ agentValidUntil: toDateTimeLocal(now - HOUR_MS) });
    const r = formToPolicy(past, opts);
    expect(!r.ok && r.errors.agentValidUntil).toBe("dateInPast");
    expect(formToPolicy(past, { ...opts, requireFuture: false }).ok).toBe(true);
  });

  it("validates the lists", () => {
    const dup = formToPolicy(form({ whitelist: [a, b, a] }), opts);
    expect(!dup.ok && dup.errors.whitelist).toEqual({ index: 2, code: "duplicate" });
    const both = formToPolicy(form({ whitelist: [a, b], blacklist: [b] }), opts);
    expect(!both.ok && both.errors.blacklist).toEqual({ index: 0, code: "inBothLists" });
    const bad = formToPolicy(form({ blacklist: [s, "addr_test1zzz"] }), opts);
    expect(!bad.ok && bad.errors.blacklist).toEqual({ index: 1, code: "invalid" });
    const many = Array.from({ length: MAX_LIST_LEN + 1 }, (_, i) => keyAddress(hash28((16 + i).toString(16))));
    const tooMany = formToPolicy(form({ whitelist: many }), opts);
    expect(!tooMany.ok && tooMany.errors.whitelist).toEqual({ index: -1, code: "tooMany" });
    const empty = formToPolicy(form({ whitelist: [], blacklist: [] }), opts);
    expect(empty.ok).toBe(true);
  });
});

describe("policyToForm / policyChanges", () => {
  it("round-trips an existing policy", () => {
    const r = formToPolicy(form(), opts);
    if (!r.ok) throw new Error("fixture");
    const again = formToPolicy(policyToForm(r.policy), opts);
    expect(again).toEqual(r);
    expect(policyChanges(r.policy, r.policy)).toEqual({});
  });

  it("lists only the fields that changed", () => {
    const r = formToPolicy(form(), opts);
    if (!r.ok) throw new Error("fixture");
    const current = { ...r.policy, agentValidUntil: r.policy.agentValidUntil + 30_000 };
    const next = { ...r.policy, maxPerTx: 1n, blacklist: [] };
    expect(policyChanges(current, next)).toEqual({ maxPerTx: 1n, blacklist: [] });
  });

  it("starts a new wallet with a 24 h window and a 30 day agent", () => {
    const f = emptyPolicyForm(now);
    expect(f.windowHours).toBe("24");
    expect(f.agentValidUntil).toBe(toDateTimeLocal(now + 30 * 24 * HOUR_MS));
  });
});

describe("isPolicyFormDirty", () => {
  const saved = {
    whitelist: ["addr_test1a"],
    blacklist: [],
    maxPerTxAda: "10",
    maxPerWindowAda: "25",
    windowHours: "24",
    agentValidUntil: "2027-01-09T17:36",
  };
  it("is clean when nothing changed (spaces ignored)", () => {
    expect(isPolicyFormDirty({ ...saved, maxPerTxAda: " 10 " }, saved)).toBe(false);
  });
  it("is dirty on any edit", () => {
    expect(isPolicyFormDirty({ ...saved, maxPerTxAda: "11" }, saved)).toBe(true);
    expect(isPolicyFormDirty({ ...saved, blacklist: ["addr_test1b"] }, saved)).toBe(true);
    expect(isPolicyFormDirty({ ...saved, whitelist: [] }, saved)).toBe(true);
  });
});

describe("policy editor: agent field", () => {
  const current = hash28("a1");
  const base = { networkId: 0, currentAgent: current, ownerKeyHash: hash28("b2") };

  it("blank keeps the current agent", () => {
    expect(checkAgentField("  ", base)).toEqual({ ok: true, change: false });
    expect(checkAgentField(undefined, base)).toEqual({ ok: true, change: false });
  });

  it("the current agent's address changes nothing but gives the address", () => {
    expect(checkAgentField(` ${a} `, base)).toEqual({ ok: true, change: false, address: a });
  });

  it("another key's address replaces the agent", () => {
    const other = keyAddress(hash28("e5"));
    expect(checkAgentField(other, base)).toEqual({ ok: true, change: true, address: other, keyHash: hash28("e5"), ownKey: false });
  });

  it("flags the owner's own key", () => {
    expect(checkAgentField(b, base)).toMatchObject({ ok: true, change: true, ownKey: true });
  });

  it("refuses script addresses, other networks and garbage", () => {
    expect(checkAgentField(s, base)).toEqual({ ok: false, code: "scriptAddress" });
    expect(checkAgentField(keyAddress(hash28("e5"), false), base)).toEqual({ ok: false, code: "wrongNetwork" });
    expect(checkAgentField("addr_test1nope", base)).toEqual({ ok: false, code: "invalid" });
  });

  it("makes the form dirty when edited, and policyToForm carries the known address", () => {
    const policy = { whitelist: [], blacklist: [], maxPerTx: 1_000_000n, maxPerWindow: 2_000_000n, windowLength: HOUR_MS, agentValidUntil: now };
    const saved = policyToForm(policy, a);
    expect(saved.agent).toBe(a);
    expect(policyToForm(policy).agent).toBeUndefined();
    expect(isPolicyFormDirty({ ...saved, agent: ` ${a} ` }, saved)).toBe(false);
    expect(isPolicyFormDirty({ ...saved, agent: keyAddress(hash28("e5")) }, saved)).toBe(true);
    expect(isPolicyFormDirty({ ...saved, agent: "" }, saved)).toBe(true);
    const unknown = policyToForm(policy);
    expect(isPolicyFormDirty({ ...unknown, agent: "" }, unknown)).toBe(false);
  });
});
