import { describe, expect, it } from "vitest";

import { type MessageKey, messages, placeholders, translate } from "./i18n";
import type { ErrorKey } from "./lib/errors";
import type { PolicyErrorCode } from "./lib/policyForm";
import type { RequestCause } from "./lib/viewModels";

const keys = Object.keys(messages.es) as MessageKey[];

describe("i18n", () => {
  it("has every key in both languages, non-empty, with the same placeholders", () => {
    expect(Object.keys(messages.en).sort()).toEqual([...keys].sort());
    for (const key of keys) {
      expect(messages.es[key].trim(), `es ${key}`).not.toBe("");
      expect(messages.en[key].trim(), `en ${key}`).not.toBe("");
      expect(placeholders(messages.en[key]), key).toEqual(placeholders(messages.es[key]));
    }
  });

  it("fills placeholders", () => {
    const key = keys.find((k) => placeholders(messages.es[k]).length > 0)!;
    const vars = Object.fromEntries(placeholders(messages.es[key]).map((p) => [p, "X"]));
    expect(translate("es", key, vars)).not.toMatch(/\{\w+\}/);
  });

  it("has a message for every error, policy error and request cause", () => {
    const errorKeys: Record<ErrorKey, true> = {
      declined: true, walletFailed: true, wrongNetwork: true, insufficientFunds: true,
      insufficientCollateral: true, belowMinimum: true, scriptFailed: true, stale: true,
      submitRejected: true,
    inputsSpent: true,
    txExpired: true, submitUnknown: true, notConfirmed: true, provider: true,
      blacklisted: true, notEnoughInWallet: true, notPending: true, intentNotFound: true,
      walletClosed: true, agentAddressMismatch: true, agentAddressUnknown: true, noUtxos: true,
      deploymentMismatch: true, unknown: true,
    };
    const policyErrors: Record<PolicyErrorCode, true> = {
      empty: true, invalid: true, wrongNetwork: true, scriptAddress: true, duplicate: true,
      tooMany: true, inBothLists: true, amount: true, window: true, date: true, dateInPast: true,
    };
    const causes: Record<RequestCause, true> = {
      blacklisted: true, toWallet: true, insufficient: true, paused: true, protocolPaused: true,
      expired: true, notWhitelisted: true, overPerTx: true, overWindow: true, withinPolicy: true,
    };
    const needed = [
      ...Object.keys(errorKeys).map((k) => `error.${k}`),
      ...Object.keys(policyErrors).map((k) => `policyError.${k}`),
      ...Object.keys(causes).map((k) => `cause.${k}`),
    ];
    for (const k of needed) expect(keys, k).toContain(k);
  });

  it("does not talk about a sample or a showcase", () => {
    for (const key of keys) {
      expect(`${messages.es[key]} ${messages.en[key]}`, key).not.toMatch(/\bdemo\b/i);
    }
  });
});
