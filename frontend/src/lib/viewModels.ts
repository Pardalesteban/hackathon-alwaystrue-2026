import {
  type HistoryEntry,
  type IntentRecord,
  isBlacklisted,
  isWhitelisted,
  nextWindow,
  paymentCredential,
  type WalletState,
} from "agent-wallet-sdk";

// What the screens show, computed from what the SDK reads from the chain.
// Pure functions: no fetching here.

// ---------------------------------------------------------------------------
// Spending window

export type WindowView = {
  /** Spent by the agent in the current window (0 once the window is over). */
  spent: bigint;
  limit: bigint;
  /** 0..100, rounded down. */
  percent: number;
  /** When the current window ends (POSIX ms); null when no window is running. */
  resetsAt: number | null;
};

export function windowView(
  state: Pick<WalletState, "windowStart" | "windowLength" | "spentInWindow" | "maxPerWindow">,
  now: number,
): WindowView {
  const end = state.windowStart + state.windowLength;
  const running = state.windowStart > 0 && now < end;
  const spent = running ? state.spentInWindow : 0n;
  const limit = state.maxPerWindow;
  const percent = limit > 0n ? Number((spent * 100n) / limit) : spent > 0n ? 100 : 0;
  return { spent, limit, percent: Math.min(100, percent), resetsAt: running ? end : null };
}

// ---------------------------------------------------------------------------
// Pending requests

/**
 * Why a request needs the owner, as things stand now (the agent stated its
 * own reason; this is the policy's), and whether it can be approved:
 * - blacklisted / toWallet / insufficient: approving would fail on-chain;
 * - the rest are the policy limits the owner's signature lifts.
 */
export type RequestCause =
  | "blacklisted"
  | "toWallet"
  | "insufficient"
  | "paused"
  | "protocolPaused"
  | "expired"
  | "notWhitelisted"
  | "overPerTx"
  | "overWindow"
  | "withinPolicy";

export type RequestView = {
  intent: IntentRecord;
  cause: RequestCause;
  canApprove: boolean;
};

export function requestCause(
  state: Pick<
    WalletState,
    | "blacklist"
    | "whitelist"
    | "lovelace"
    | "policyId"
    | "paused"
    | "agentValidUntil"
    | "maxPerTx"
    | "maxPerWindow"
    | "windowStart"
    | "windowLength"
    | "spentInWindow"
  >,
  intent: Pick<IntentRecord, "to" | "amount">,
  now: number,
  protocolPaused: boolean,
): RequestCause {
  let credential: string;
  try {
    credential = paymentCredential(intent.to);
  } catch {
    return "blacklisted";
  }
  if (isBlacklisted(intent.to, state.blacklist)) return "blacklisted";
  if (credential === state.policyId) return "toWallet";
  if (intent.amount >= state.lovelace) return "insufficient";
  if (state.paused) return "paused";
  if (protocolPaused) return "protocolPaused";
  if (now >= state.agentValidUntil) return "expired";
  if (!isWhitelisted(intent.to, state.whitelist)) return "notWhitelisted";
  if (intent.amount > state.maxPerTx) return "overPerTx";
  if (nextWindow(state, now, intent.amount) === null) return "overWindow";
  return "withinPolicy";
}

const BLOCKING: ReadonlySet<RequestCause> = new Set(["blacklisted", "toWallet", "insufficient"]);

/** The pending intents, newest first, with their cause. */
export function pendingRequests(
  state: Parameters<typeof requestCause>[0],
  intents: readonly IntentRecord[],
  now: number,
  protocolPaused: boolean,
): RequestView[] {
  return intents
    .filter((i) => i.status === "pending")
    .sort((a, b) => (b.blockTime || b.createdAt) - (a.blockTime || a.createdAt))
    .map((intent) => {
      const cause = requestCause(state, intent, now, protocolPaused);
      return { intent, cause, canApprove: !BLOCKING.has(cause) };
    });
}

/** The settled intents (approved / rejected), most recently settled first. */
export function settledRequests(intents: readonly IntentRecord[]): IntentRecord[] {
  return intents
    .filter((i) => i.status !== "pending")
    .sort((a, b) => (b.resolvedAt || b.blockTime) - (a.resolvedAt || a.blockTime));
}

// ---------------------------------------------------------------------------
// Activity

export type ActivityKind = "auto" | "approved" | "rejected" | "deposit" | "withdrawal" | "other";

export type ActivityItem = {
  key: string;
  kind: ActivityKind;
  txHash: string;
  /** POSIX ms (0 if unknown). */
  time: number;
  /** Lovelace moved: in for a deposit, out otherwise; the requested amount for a rejection. */
  amount: bigint;
  /** +1 into the wallet, -1 out of it, 0 nothing moved (a rejection). */
  direction: 1 | -1 | 0;
  /** The payee, when there is one. */
  to?: string;
  reason?: string;
  intentId?: string;
};

const KIND: Record<HistoryEntry["kind"], ActivityKind> = {
  agent_payment: "auto",
  approved_payment: "approved",
  deposit: "deposit",
  withdrawal: "withdrawal",
  other: "other",
};

/**
 * The wallet's activity: its history (agent payments, approved payments,
 * deposits, withdrawals) plus the agent's rejected requests, which move no
 * wallet funds and so are read from the intents. Newest first.
 */
export function activityItems(
  history: readonly HistoryEntry[],
  intents: readonly IntentRecord[],
): ActivityItem[] {
  const items: ActivityItem[] = history.map((e) => {
    const kind = KIND[e.kind];
    const amount = e.delta < 0n ? -e.delta : e.delta;
    return {
      key: e.txHash,
      kind,
      txHash: e.txHash,
      time: e.blockTime,
      amount,
      direction: e.delta > 0n ? 1 : -1,
      to: e.to[0]?.address,
      reason: e.reason,
      intentId: e.intent,
    };
  });
  for (const i of intents) {
    if (i.status !== "rejected" || !i.resolvedBy) continue;
    items.push({
      key: `${i.resolvedBy}:${i.id}`,
      kind: "rejected",
      txHash: i.resolvedBy,
      time: i.resolvedAt || i.blockTime,
      amount: i.amount,
      direction: 0,
      to: i.to,
      reason: i.reason,
      intentId: i.id,
    });
  }
  return items.sort((a, b) => b.time - a.time);
}
