import {
  MAX_LIST_LEN,
  paymentCredential,
  paymentKeyHash,
  type WalletPolicy,
} from "agent-wallet-sdk";

import { adaInputValue, fromDateTimeLocal, parseAda, toDateTimeLocal } from "./format";

// The policy as the owner edits it (ADA strings, hours, a local date) and its
// conversion to the SDK's WalletPolicy (lovelace bigints, ms), with the
// validation the validator would otherwise reject on-chain.

export const HOUR_MS = 3_600_000;

/** Window length presets, in hours. */
export const WINDOW_PRESETS = [1, 24, 168] as const;

export type PolicyForm = {
  whitelist: string[];
  blacklist: string[];
  maxPerTxAda: string;
  maxPerWindowAda: string;
  /** Window length in hours (decimal allowed, e.g. "0.5"). */
  windowHours: string;
  /** `datetime-local` value. */
  agentValidUntil: string;
  /**
   * The agent's address (policy editor only): blank keeps the current agent;
   * another key's address replaces it.
   */
  agent?: string;
};

/** True when the form differs from `saved` (e.g. the policy on chain). Pure. */
export function isPolicyFormDirty(form: PolicyForm, saved: PolicyForm): boolean {
  const norm = (f: PolicyForm) =>
    JSON.stringify([
      f.whitelist.map((a) => a.trim()),
      f.blacklist.map((a) => a.trim()),
      f.maxPerTxAda.trim(),
      f.maxPerWindowAda.trim(),
      f.windowHours.trim(),
      f.agentValidUntil.trim(),
      (f.agent ?? "").trim(),
    ]);
  return norm(form) !== norm(saved);
}

/** Error codes; the UI maps each to a message (i18n key `policyError.<code>`). */
export type AddressError = "empty" | "invalid" | "wrongNetwork" | "scriptAddress";
export type PolicyErrorCode =
  | AddressError
  | "duplicate"
  | "tooMany"
  | "inBothLists"
  | "amount"
  | "window"
  | "date"
  | "dateInPast";

export type PolicyErrors = Partial<{
  whitelist: { index: number; code: PolicyErrorCode } | { index: -1; code: PolicyErrorCode };
  blacklist: { index: number; code: PolicyErrorCode } | { index: -1; code: PolicyErrorCode };
  maxPerTx: PolicyErrorCode;
  maxPerWindow: PolicyErrorCode;
  windowLength: PolicyErrorCode;
  agentValidUntil: PolicyErrorCode;
}>;

/** The policy fields the form sets (owner, agent and paused are set elsewhere). */
export type FormPolicy = Pick<
  WalletPolicy,
  "whitelist" | "blacklist" | "maxPerTx" | "maxPerWindow" | "windowLength" | "agentValidUntil"
>;

/** A bech32 address of the app's network (testnet: addr_test1…, mainnet: addr1…). */
export function checkAddress(address: string, networkId: number): AddressError | null {
  const a = address.trim();
  if (a === "") return "empty";
  const prefix = networkId === 1 ? "addr1" : "addr_test1";
  const otherPrefix = networkId === 1 ? "addr_test1" : "addr1";
  if (a.startsWith(otherPrefix)) return "wrongNetwork";
  if (!a.startsWith(prefix)) return "invalid";
  try {
    paymentCredential(a);
  } catch {
    return "invalid";
  }
  return null;
}

/**
 * The agent's address, pasted by the owner: a key (not script) address of
 * the app's network. Returns its payment key hash, or the error.
 */
export function parseAgentAddress(
  address: string,
  networkId: number,
): { ok: true; address: string; keyHash: string } | { ok: false; code: AddressError } {
  const a = address.trim();
  const error = checkAddress(a, networkId);
  if (error) return { ok: false, code: error };
  try {
    return { ok: true, address: a, keyHash: paymentKeyHash(a) };
  } catch {
    return { ok: false, code: "scriptAddress" };
  }
}

/** What the policy editor's agent field asks for. */
export type AgentFieldResult =
  | { ok: true; change: false; address?: string }
  | { ok: true; change: true; address: string; keyHash: string; ownKey: boolean }
  | { ok: false; code: AddressError };

/**
 * The agent field of the policy editor against the datum's `currentAgent`:
 * blank keeps it; an address of the same key keeps it (and gives its address);
 * another key's address replaces it. `ownKey`: it is the owner's own key
 * (allowed, but the agent should have its own). Pure.
 */
export function checkAgentField(
  input: string | undefined,
  options: { networkId: number; currentAgent: string; ownerKeyHash?: string },
): AgentFieldResult {
  const a = (input ?? "").trim();
  if (a === "") return { ok: true, change: false };
  const parsed = parseAgentAddress(a, options.networkId);
  if (!parsed.ok) return parsed;
  if (parsed.keyHash === options.currentAgent) return { ok: true, change: false, address: parsed.address };
  return {
    ok: true,
    change: true,
    address: parsed.address,
    keyHash: parsed.keyHash,
    ownKey: parsed.keyHash === options.ownerKeyHash,
  };
}

function checkList(list: string[], networkId: number) {
  if (list.length > MAX_LIST_LEN) return { index: -1, code: "tooMany" as const };
  const seen = new Set<string>();
  for (let i = 0; i < list.length; i++) {
    const a = list[i]!.trim();
    const error = checkAddress(a, networkId);
    if (error) return { index: i, code: error };
    if (seen.has(a)) return { index: i, code: "duplicate" as const };
    seen.add(a);
  }
  return null;
}

/**
 * The form as SDK policy fields, or the errors. `requireFuture`: the agent's
 * expiry must be after `now` (when creating a wallet).
 */
export function formToPolicy(
  form: PolicyForm,
  options: { networkId: number; now: number; requireFuture: boolean },
): { ok: true; policy: FormPolicy } | { ok: false; errors: PolicyErrors } {
  const errors: PolicyErrors = {};
  const whitelist = form.whitelist.map((a) => a.trim());
  const blacklist = form.blacklist.map((a) => a.trim());
  const wl = checkList(whitelist, options.networkId);
  if (wl) errors.whitelist = wl;
  const bl = checkList(blacklist, options.networkId);
  if (bl) errors.blacklist = bl;
  if (!wl && !bl) {
    const both = blacklist.findIndex((a) => whitelist.includes(a));
    if (both >= 0) errors.blacklist = { index: both, code: "inBothLists" };
  }

  const maxPerTx = parseAda(form.maxPerTxAda);
  if (maxPerTx === null) errors.maxPerTx = "amount";
  const maxPerWindow = parseAda(form.maxPerWindowAda);
  if (maxPerWindow === null) errors.maxPerWindow = "amount";

  const hours = Number(form.windowHours.trim().replace(",", "."));
  const windowLength = Math.round(hours * HOUR_MS);
  if (!/^\d+([.,]\d+)?$/.test(form.windowHours.trim()) || !Number.isSafeInteger(windowLength) || windowLength <= 0) {
    errors.windowLength = "window";
  }

  const until = fromDateTimeLocal(form.agentValidUntil);
  if (until === null) errors.agentValidUntil = "date";
  else if (options.requireFuture && until <= options.now) errors.agentValidUntil = "dateInPast";

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    policy: {
      whitelist,
      blacklist,
      maxPerTx: maxPerTx!,
      maxPerWindow: maxPerWindow!,
      windowLength,
      agentValidUntil: until!,
    },
  };
}

/** A form showing an existing policy (and the agent's address, when known). */
export function policyToForm(policy: FormPolicy, agentAddress?: string): PolicyForm {
  return {
    ...(agentAddress !== undefined ? { agent: agentAddress } : {}),
    whitelist: [...policy.whitelist],
    blacklist: [...policy.blacklist],
    maxPerTxAda: adaInputValue(policy.maxPerTx),
    maxPerWindowAda: adaInputValue(policy.maxPerWindow),
    windowHours: String(policy.windowLength / HOUR_MS),
    agentValidUntil: toDateTimeLocal(policy.agentValidUntil),
  };
}

/** An empty form for a new wallet: 24 h window, agent valid for 30 days. */
export function emptyPolicyForm(now: number): PolicyForm {
  return {
    whitelist: [],
    blacklist: [],
    maxPerTxAda: "",
    maxPerWindowAda: "",
    windowHours: "24",
    agentValidUntil: toDateTimeLocal(now + 30 * 24 * HOUR_MS),
  };
}

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/** The fields of `next` that differ from `current` (for updatePolicy). */
export function policyChanges(current: FormPolicy, next: FormPolicy): Partial<FormPolicy> {
  const changes: Partial<FormPolicy> = {};
  if (!sameList(current.whitelist, next.whitelist)) changes.whitelist = next.whitelist;
  if (!sameList(current.blacklist, next.blacklist)) changes.blacklist = next.blacklist;
  if (current.maxPerTx !== next.maxPerTx) changes.maxPerTx = next.maxPerTx;
  if (current.maxPerWindow !== next.maxPerWindow) changes.maxPerWindow = next.maxPerWindow;
  if (current.windowLength !== next.windowLength) changes.windowLength = next.windowLength;
  // The form edits minutes: a stored time with seconds counts as unchanged.
  if (Math.floor(current.agentValidUntil / 60_000) !== Math.floor(next.agentValidUntil / 60_000)) {
    changes.agentValidUntil = next.agentValidUntil;
  }
  return changes;
}
