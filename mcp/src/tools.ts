import { z } from "zod";
import type {
  AgentPayResult,
  HistoryEntry,
  IntentRecord,
  WalletState,
} from "agent-wallet-sdk";

// The MCP tools of the Agent Wallet: thin handlers over the SDK, reached
// through `AgentWalletPort` so they can be exercised without a chain.
// Every value comes from the chain at call time. Amounts go in as ADA decimal
// strings and come out both as ADA and lovelace strings (no JSON bigints).

/** What the tools need from the Agent Wallet, as the agent. */
export interface AgentWalletPort {
  /** "preview" | "preprod" | "mainnet", or "devnet" for a local devnet. */
  readonly network: string;
  readonly walletAddress: string;
  readonly agentAddress: string;
  getState(): Promise<WalletState>;
  /** Settings `pause_protocol`; null when the Settings UTxO is not found. */
  protocolPaused(): Promise<boolean | null>;
  /** The chain's current time (POSIX ms). */
  now(): Promise<number>;
  /** Lovelace held by the agent's own address (for its fees). */
  agentBalance(): Promise<bigint>;
  agentPay(to: string, lovelace: bigint, reason: string): Promise<AgentPayResult>;
  /** Wait for a submitted tx; false when it is not seen in time. */
  waitForTx(txHash: string, address?: string): Promise<boolean>;
  listIntents(): Promise<IntentRecord[]>;
  history(limit: number): Promise<HistoryEntry[]>;
}

/** An Agent Wallet looked up on chain by id (see `AgentPort.checkWallet`). */
export type WalletCheck =
  | { status: "underivable"; problem: string }
  | { status: "notFound"; address: string }
  | { status: "found"; address: string; agentKeyHash: string; lovelace: bigint; paused: boolean };

/** The wallet in use, as `AgentPort.walletSelection` reports it. */
export type SelectionView =
  | { source: "env" | "file"; id: string; deployment: { address: string } }
  | { source: "env" | "file" | "none"; problem: string };

/** The agent itself (its key and which wallet it uses), with or without a wallet. */
export interface AgentPort {
  readonly network: string;
  agentAddress(): Promise<string>;
  agentKeyHash(): Promise<string>;
  /** Lovelace held by the agent's own address (for its fees). */
  agentBalance(): Promise<bigint>;
  walletSelection(): SelectionView;
  /** Derive the wallet with this id and read it from the chain. */
  checkWallet(id: string): Promise<WalletCheck>;
  /** Persist the choice (mcp/.agent-wallet.json) and use it from now on. */
  selectWallet(id: string): Promise<void>;
}

/** Whether a wallet looked up by id can be used by this agent. Pure. */
export type WalletVerdict = "ok" | "underivable" | "notFound" | "otherAgent";

export function walletVerdict(check: WalletCheck, agentKeyHash: string): WalletVerdict {
  if (check.status !== "found") return check.status;
  return check.agentKeyHash === agentKeyHash ? "ok" : "otherAgent";
}

/** What a handler returns: the JSON the model reads, and whether it is an error. */
export type ToolOutput = { result: Record<string, unknown>; isError?: boolean };

/** Below this, the agent's own balance may not cover fees and collateral. */
export const LOW_AGENT_BALANCE = 5_000_000n;

// ---------------------------------------------------------------------------
// Amounts
// ---------------------------------------------------------------------------

const ADA_PATTERN = /^\d{1,11}(\.\d{1,6})?$/;

/** "12.5" ADA → 12500000n lovelace; exact, at most 6 decimals. */
export function adaToLovelace(ada: string): bigint {
  const text = ada.trim();
  if (!ADA_PATTERN.test(text)) {
    throw new Error(`"${ada}" is not an ADA amount (a decimal with up to 6 decimals, e.g. "12.5")`);
  }
  const [whole, frac = ""] = text.split(".");
  return BigInt(whole!) * 1_000_000n + BigInt(frac.padEnd(6, "0"));
}

/** 12500000n → "12.5" */
export function lovelaceToAda(lovelace: bigint): string {
  const sign = lovelace < 0n ? "-" : "";
  const abs = lovelace < 0n ? -lovelace : lovelace;
  const frac = (abs % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return `${sign}${abs / 1_000_000n}${frac ? `.${frac}` : ""}`;
}

const amount = (lovelace: bigint) => ({ ada: lovelaceToAda(lovelace), lovelace: lovelace.toString() });

const iso = (ms: number) => (ms > 0 ? new Date(ms).toISOString() : null);

/** A link to the tx on a public explorer; null on a local devnet. */
export function explorerLink(network: string, txHash: string): string | null {
  switch (network) {
    case "mainnet":
      return `https://cardanoscan.io/transaction/${txHash}`;
    case "preprod":
    case "preview":
      return `https://${network}.cardanoscan.io/transaction/${txHash}`;
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Tool descriptions (read by the AI agent)
// ---------------------------------------------------------------------------

const POLICY_SUMMARY =
  "You pay from an Agent Wallet: a spending account your owner funds and controls on the " +
  "Cardano blockchain. A smart contract enforces your owner's policy, not you: you can pay " +
  "addresses on the whitelist by yourself, up to a limit per payment and a limit per time " +
  "window, while your authorization has not expired and spending is not paused. Any other " +
  "payment (an address not on the whitelist, an amount over a limit, while paused or expired) " +
  "becomes a request your owner must approve. Payments to blacklisted addresses are always " +
  "refused. Amounts are in ADA.";

export const TOOL_DESCRIPTIONS = {
  get_policy:
    `${POLICY_SUMMARY} This tool reads the current policy from the chain: whitelist, ` +
    "blacklist, per-payment and per-window limits, the current window (spent and remaining), " +
    "whether the wallet or all agents are paused, and when your authorization expires. " +
    "Check it before paying when you are unsure a payment fits.",
  get_balance:
    "Reads from the chain how much ADA the Agent Wallet holds, and how much your own agent " +
    "address holds for transaction fees (each payment or request costs about 0.2-0.4 ADA in " +
    "fees, paid by you). Warns when your fee balance is low.",
  pay:
    `${POLICY_SUMMARY} Pays \`amount_ada\` ADA to the Cardano address \`to\`. Always give a real ` +
    "reason that identifies the payment, such as an invoice or order number and what it is for; " +
    "it is published on-chain with the payment and is visible to anyone, so never include " +
    "secrets or personal data. The result has a `status`: `executed` (paid; includes the " +
    "transaction hash), `pending_approval` (outside your policy: a request was published " +
    "on-chain and your owner must approve or reject it in their app; tell the user, do not " +
    "retry, and check it later with list_pending), or `rejected` (refused, e.g. a blacklisted " +
    "address; do not try to get around it).",
  list_pending:
    "Lists your payment requests that needed your owner's approval, read from the chain, " +
    "each with its status: `pending` (waiting for the owner), `approved` (the owner paid it) " +
    "or `rejected` (the owner declined it).",
  get_agent_address:
    "Your own agent address on Cardano (its key is held by this server, never shown) and how " +
    "much ADA it holds for transaction fees, and which Agent Wallet you use, if any. Your owner " +
    "makes you the agent of an Agent Wallet by setting this address as its agent in the web app; " +
    "then select that wallet with use_wallet.",
  use_wallet:
    "Selects the Agent Wallet you pay from, by its id (`<tx hash>#<index>`, the id your owner " +
    "sees in the Agent Wallet web app). It is checked on the chain first: the wallet must exist " +
    "and your agent address must be its agent; otherwise nothing changes and the reason is " +
    "returned. The choice is remembered.",
  get_history:
    "Lists the Agent Wallet's recent transactions read from the chain: your payments with " +
    "their reason, payments the owner approved for you, deposits and withdrawals, each with " +
    "its transaction hash.",
} as const;

// ---------------------------------------------------------------------------
// Input schemas
// ---------------------------------------------------------------------------

export const PAY_INPUT = {
  to: z
    .string()
    .trim()
    .min(10)
    .max(200)
    .describe("The payee's Cardano address (bech32, e.g. addr1... or addr_test1...)."),
  amount_ada: z
    .string()
    .trim()
    .regex(ADA_PATTERN, "a decimal ADA amount with up to 6 decimals, e.g. \"12.5\"")
    .describe('The amount in ADA as a decimal string, e.g. "12.5" (1 ADA = 1,000,000 lovelace).'),
  reason: z
    .string()
    .trim()
    .min(3)
    .max(256)
    .describe(
      "Why you are paying: an invoice or order number and what it is for. Public on-chain.",
    ),
};

export const USE_WALLET_INPUT = {
  id: z
    .string()
    .trim()
    .min(66)
    .max(72)
    .describe("The Agent Wallet id: its seed UTxO, `<64 hex tx hash>#<index>`."),
};

export const LIST_PENDING_INPUT = {
  status: z
    .enum(["pending", "approved", "rejected", "all"])
    .optional()
    .describe('Only requests with this status (default "all").'),
};

export const HISTORY_INPUT = {
  limit: z
    .number()
    .int()
    .min(1)
    .max(50)
    .optional()
    .describe("How many recent transactions to read (default 20, at most 50)."),
};

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

export async function getPolicy(port: AgentWalletPort): Promise<ToolOutput> {
  const [state, protocolPaused, now] = await Promise.all([
    port.getState(),
    port.protocolPaused(),
    port.now(),
  ]);
  const windowOver = now >= state.windowStart + state.windowLength;
  const spent = windowOver ? 0n : state.spentInWindow;
  const remaining = state.maxPerWindow > spent ? state.maxPerWindow - spent : 0n;
  const expired = now >= state.agentValidUntil;
  const blockers = [
    state.paused && "the owner paused this Agent Wallet",
    protocolPaused !== false &&
      (protocolPaused === null
        ? "the global Settings could not be found"
        : "agent spending is paused protocol-wide"),
    expired && "your authorization has expired",
  ].filter(Boolean) as string[];
  return {
    result: {
      wallet_address: port.walletAddress,
      network: port.network,
      whitelist: state.whitelist,
      blacklist: state.blacklist,
      max_per_payment: amount(state.maxPerTx),
      max_per_window: amount(state.maxPerWindow),
      window_length_hours: state.windowLength / 3_600_000,
      window_started_at: windowOver ? null : iso(state.windowStart),
      window_resets_at: windowOver ? null : iso(state.windowStart + state.windowLength),
      spent_in_window: amount(spent),
      remaining_in_window: amount(remaining),
      wallet_paused: state.paused,
      protocol_paused: protocolPaused,
      agent_valid_until: iso(state.agentValidUntil),
      agent_expired: expired,
      can_pay_alone: blockers.length === 0,
      message:
        blockers.length === 0
          ? `You can pay whitelisted addresses up to ${lovelaceToAda(state.maxPerTx)} ADA per ` +
            `payment; ${lovelaceToAda(remaining)} ADA remain in the current window. Anything ` +
            "else needs your owner's approval."
          : `You cannot pay by yourself right now (${blockers.join("; ")}): every payment ` +
            "becomes a request for your owner.",
    },
  };
}

export async function getBalance(port: AgentWalletPort): Promise<ToolOutput> {
  const [state, agentLovelace] = await Promise.all([port.getState(), port.agentBalance()]);
  const low = agentLovelace < LOW_AGENT_BALANCE;
  return {
    result: {
      wallet_address: port.walletAddress,
      wallet_balance: amount(state.lovelace),
      agent_address: port.agentAddress,
      agent_fee_balance: amount(agentLovelace),
      agent_fee_balance_low: low,
      message: low
        ? `Your own address holds ${lovelaceToAda(agentLovelace)} ADA for fees, which may not ` +
          "be enough to pay or to request approvals. Ask your owner to send ADA to " +
          `${port.agentAddress}.`
        : `The Agent Wallet holds ${lovelaceToAda(state.lovelace)} ADA.`,
    },
  };
}

export async function pay(
  port: AgentWalletPort,
  input: { to: string; amount_ada: string; reason: string },
): Promise<ToolOutput> {
  const lovelace = adaToLovelace(input.amount_ada);
  const outcome = await port.agentPay(input.to, lovelace, input.reason);
  switch (outcome.status) {
    case "executed": {
      const confirmed = await port.waitForTx(outcome.txHash, port.walletAddress);
      return {
        result: {
          status: "executed",
          to: input.to,
          amount: amount(lovelace),
          reason: input.reason,
          tx_hash: outcome.txHash,
          explorer_url: explorerLink(port.network, outcome.txHash),
          confirmed,
          message: confirmed
            ? `Paid ${lovelaceToAda(lovelace)} ADA to ${input.to}.`
            : `Payment of ${lovelaceToAda(lovelace)} ADA submitted; it was not yet in a block ` +
              "when checked. Do not pay again: check get_history in a minute.",
        },
      };
    }
    case "pending_approval": {
      const confirmed = await port.waitForTx(outcome.intent.id);
      return {
        result: {
          status: "pending_approval",
          intent_id: outcome.intent.id,
          to: input.to,
          amount: amount(lovelace),
          reason: input.reason,
          why: outcome.reason,
          explorer_url: explorerLink(port.network, outcome.intent.id),
          confirmed,
          message:
            `Not paid yet: ${outcome.reason} A payment request (id ${outcome.intent.id}) was ` +
            "published on-chain. Your owner must approve it in the Agent Wallet web app; they " +
            "may also reject it. Tell the user it awaits the owner's approval, do not retry, " +
            "and check it later with list_pending.",
        },
      };
    }
    case "rejected":
      return {
        result: {
          status: "rejected",
          to: input.to,
          amount: amount(lovelace),
          why: outcome.reason,
          message: `Refused: ${outcome.reason} Nothing was paid and no request was made.`,
        },
      };
  }
}

const intentJson = (i: IntentRecord) => ({
  intent_id: i.id,
  status: i.status,
  to: i.to,
  amount: amount(i.amount),
  reason: i.reason,
  requested_at: iso(i.blockTime || i.createdAt),
  settled_by_tx: i.resolvedBy ?? null,
  settled_at: i.resolvedAt ? iso(i.resolvedAt) : null,
});

export async function listPending(
  port: AgentWalletPort,
  input: { status?: "pending" | "approved" | "rejected" | "all" },
): Promise<ToolOutput> {
  const all = await port.listIntents();
  const wanted = input.status ?? "all";
  const intents = wanted === "all" ? all : all.filter((i) => i.status === wanted);
  const pending = all.filter((i) => i.status === "pending").length;
  return {
    result: {
      count: intents.length,
      pending,
      intents: intents.map(intentJson),
      message:
        all.length === 0
          ? "You have made no payment requests."
          : `${pending} request(s) await your owner's decision.`,
    },
  };
}

export async function getHistory(
  port: AgentWalletPort,
  input: { limit?: number },
): Promise<ToolOutput> {
  const entries = await port.history(input.limit ?? 20);
  return {
    result: {
      count: entries.length,
      transactions: entries.map((e) => ({
        tx_hash: e.txHash,
        time: iso(e.blockTime),
        kind: e.kind,
        change: amount(e.delta),
        to: e.to.map((t) => ({ address: t.address, amount: amount(t.lovelace) })),
        reason: e.reason ?? null,
        intent_id: e.intent ?? null,
        explorer_url: explorerLink(port.network, e.txHash),
      })),
    },
  };
}

export async function getAgentAddress(agent: AgentPort): Promise<ToolOutput> {
  const address = await agent.agentAddress();
  let balance: bigint | null = null;
  let balanceError: string | null = null;
  try {
    balance = await agent.agentBalance();
  } catch (error) {
    balanceError = error instanceof Error ? error.message : String(error);
  }
  const selection = agent.walletSelection();
  const selected = "deployment" in selection;
  const low = balance !== null && balance < LOW_AGENT_BALANCE;
  return {
    result: {
      network: agent.network,
      agent_address: address,
      agent_fee_balance: balance === null ? null : amount(balance),
      agent_fee_balance_low: balance === null ? null : low,
      ...(balanceError ? { balance_error: balanceError } : {}),
      wallet_selected: selected,
      wallet: selected
        ? { id: selection.id, address: selection.deployment.address, source: selection.source }
        : null,
      message: [
        selected
          ? `You use the Agent Wallet ${selection.id}.`
          : selection.source === "none"
            ? `No Agent Wallet is selected. Your owner must set ${address} as the agent of their ` +
              "Agent Wallet in the web app (Política → Agente), then give you its id for use_wallet."
            : selection.problem,
        balance === null
          ? "Your fee balance could not be read."
          : low
            ? `Your address holds ${lovelaceToAda(balance)} ADA for fees, which may not be ` +
              `enough: ask your owner to send ADA to ${address}.`
            : "",
      ]
        .filter((m) => m !== "")
        .join(" "),
    },
  };
}

export async function useWallet(agent: AgentPort, input: { id: string }): Promise<ToolOutput> {
  const current = agent.walletSelection();
  if (current.source === "env") {
    return {
      result: {
        status: "not_changed",
        message:
          "AGENT_WALLET_DEPLOYMENT or AGENT_WALLET_ID is set in this server's configuration and " +
          "takes precedence: change it there (mcp/.env.local, the MCP client's env or the host's " +
          "environment) to use another wallet.",
      },
      isError: true,
    };
  }
  const [check, keyHash, address] = await Promise.all([
    agent.checkWallet(input.id),
    agent.agentKeyHash(),
    agent.agentAddress(),
  ]);
  const verdict = walletVerdict(check, keyHash);
  const refuse = (message: string) => ({
    result: { status: "not_changed", id: input.id, reason: verdict, message },
    isError: true,
  });
  switch (verdict) {
    case "underivable":
      return refuse((check as { problem: string }).problem);
    case "notFound":
      return refuse(
        `No open Agent Wallet with id ${input.id} on ${agent.network} (address ` +
          `${(check as { address: string }).address}). Check the id with your owner.`,
      );
    case "otherAgent":
      return refuse(
        "This wallet's agent is another key: your owner must set your address " +
          `${address} as its agent in the web app (Política → Agente), then try again.`,
      );
    case "ok": {
      await agent.selectWallet(input.id);
      const found = check as Extract<WalletCheck, { status: "found" }>;
      return {
        result: {
          status: "selected",
          id: input.id,
          wallet_address: found.address,
          wallet_balance: amount(found.lovelace),
          wallet_paused: found.paused,
          message: `You now pay from the Agent Wallet ${input.id}. Read its rules with get_policy.`,
        },
      };
    }
  }
}

/** An error as the model sees it: short, and with every secret removed. */
export function errorOutput(error: unknown, secrets: readonly string[]): ToolOutput {
  let text = error instanceof Error ? error.message : String(error);
  for (const secret of secrets) {
    if (secret.length >= 8) text = text.split(secret).join("[redacted]");
  }
  if (text.length > 600) text = `${text.slice(0, 600)}...`;
  return { result: { status: "error", message: text }, isError: true };
}
