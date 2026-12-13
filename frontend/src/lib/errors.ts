// Errors from the wallet, the transaction builder (Mesh TxError codes), the
// provider and the SDK, as a message key for the person plus the raw detail.
// Keys are under `error.` in ../i18n.ts.

export type ErrorKey =
  | "declined"
  | "walletFailed"
  | "wrongNetwork"
  | "insufficientFunds"
  | "insufficientCollateral"
  | "belowMinimum"
  | "scriptFailed"
  | "stale"
  | "submitRejected"
  | "inputsSpent"
  | "txExpired"
  | "submitUnknown"
  | "notConfirmed"
  | "provider"
  | "blacklisted"
  | "notEnoughInWallet"
  | "notPending"
  | "intentNotFound"
  | "walletClosed"
  | "agentAddressMismatch"
  | "agentAddressUnknown"
  | "noUtxos"
  | "deploymentMismatch"
  | "unknown";

export type DescribedError = { key: ErrorKey; code?: string; detail: string };

const SDK_MESSAGES: [RegExp, ErrorKey][] = [
  [/blacklisted/i, "blacklisted"],
  [/not enough to pay|Cannot withdraw/i, "notEnoughInWallet"],
  [/is already (approved|rejected)/i, "notPending"],
  [/No intent .* was found/i, "intentNotFound"],
  [/No Agent Wallet state UTxO/i, "walletClosed"],
  [/not the wallet's agent key|not an address of the policy's agent key/i, "agentAddressMismatch"],
  [/agent's address is unknown/i, "agentAddressUnknown"],
  [/No UTxOs found/i, "noUtxos"],
  [/does not match the bundled agent_wallet validator/i, "deploymentMismatch"],
  [/was not confirmed in time/i, "notConfirmed"],
  [/Network Error|Failed to fetch|status code (4|5)\d\d|ECONN|timeout/i, "provider"],
];

const TX_CODES: Record<string, ErrorKey> = {
  SIGN_DECLINED: "declined",
  SIGNER_FAILED: "walletFailed",
  WALLET_FAILED: "walletFailed",
  NETWORK_MISMATCH: "wrongNetwork",
  INSUFFICIENT_FUNDS: "insufficientFunds",
  INSUFFICIENT_COLLATERAL: "insufficientCollateral",
  OUTPUT_BELOW_MIN_COIN: "belowMinimum",
  EVALUATION_FAILED: "scriptFailed",
  SCRIPT_FAILED: "scriptFailed",
  UTXO_NOT_FOUND: "stale",
  REJECTED: "submitRejected",
  SUBMIT_FAILED: "submitUnknown",
  CONFIRM_TIMEOUT: "notConfirmed",
  PROVIDER_FAILED: "provider",
};

function message(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  if (error && typeof error === "object") {
    const e = error as { info?: unknown; message?: unknown };
    if (typeof e.info === "string") return e.info;
    if (typeof e.message === "string") return e.message;
    try {
      return JSON.stringify(error);
    } catch {
      return String(error);
    }
  }
  return String(error);
}

/** The causes chain, outermost first. */
function chain(error: unknown): unknown[] {
  const out: unknown[] = [];
  let e: unknown = error;
  for (let i = 0; e !== undefined && e !== null && i < 5; i++) {
    out.push(e);
    e = (e as { cause?: unknown }).cause;
  }
  return out;
}

/**
 * Why the ledger refused a submitted transaction, from its error text (the
 * node's reason travels in the cause): the cases a person can act on.
 */
const LEDGER_REASONS: [RegExp, ErrorKey][] = [
  [/BadInputsUTxO|BadInputs|UTxO.{0,20}(already )?spent|ValueNotConservedUTxO/i, "inputsSpent"],
  [/OutsideValidityInterval|OutsideValidityIntervalUTxO|validity interval/i, "txExpired"],
];

export function describeError(error: unknown): DescribedError {
  // Every message of the chain (the ledger's reason is usually in a cause).
  const messages = [...new Set(chain(error).map(message).filter((m) => m.trim() !== ""))];
  const detail = messages.join("\n← ");
  for (const [re, key] of LEDGER_REASONS) {
    if (re.test(detail)) {
      const code = chain(error)
        .map((e) => (e as { code?: unknown } | null)?.code)
        .find((c): c is string => typeof c === "string");
      return { key, code, detail };
    }
  }
  for (const e of chain(error)) {
    if (!e || typeof e !== "object") continue;
    const code = (e as { code?: unknown }).code;
    if (typeof code === "string" && code in TX_CODES) return { key: TX_CODES[code]!, code, detail };
    // CIP-30: TxSignError { code: 2 } (UserDeclined), APIError { code: -3 } (Refused).
    if (typeof code === "number" && (e as { info?: unknown }).info !== undefined) {
      if (code === 2 || code === -3) return { key: "declined", code: `CIP30_${code}`, detail };
      return { key: "walletFailed", code: `CIP30_${code}`, detail };
    }
  }
  for (const e of chain(error)) {
    const text = message(e);
    if (/user declined|declined|rejected by user|user rejected|cancel/i.test(text)) {
      return { key: "declined", detail };
    }
    for (const [re, key] of SDK_MESSAGES) if (re.test(text)) return { key, detail };
  }
  return { key: "unknown", detail };
}
