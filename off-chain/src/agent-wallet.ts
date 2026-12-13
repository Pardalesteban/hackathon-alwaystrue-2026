import {
  applyParamsToScript,
  builtinByteString,
  type BuiltTx,
  type Data,
  deserializeAddress,
  deserializeDatum,
  guard,
  mConStr,
  mConStr0,
  mConStr1,
  mConStr2,
  mConStr3,
  message,
  metadata,
  mint,
  networkConfig,
  type NetworkInput,
  output,
  outputReference,
  type PlutusScript,
  referenceInput,
  resolveScriptHash,
  serializeAddressObj,
  serializePlutusScript,
  spend,
  TxBuilder,
  type TxPart,
  type TxWallet,
  type UTxO,
  validity,
} from "@meshsdk/core";
import { addressToData, nftNameFromRef, slotStart } from "@contracts-library/meshjs";

const cip20 = (text: string[]) => message({ text, label: "message" });

/** Lovelace as a decimal ADA string ("1.5"). */
export function lovelaceToAda(lovelace: bigint): string {
  const sign = lovelace < 0n ? "-" : "";
  const abs = lovelace < 0n ? -lovelace : lovelace;
  const frac = (abs % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return `${sign}${abs / 1_000_000n}${frac ? `.${frac}` : ""}`;
}

import { findValidator, LANGUAGE_VERSION, requireBlueprint, type Blueprint } from "./blueprint.js";
import {
  AGENT_WALLET_METADATA_LABEL,
  checkReason,
  classifyHistory,
  classifyIntents,
  encodeMessage,
  type AgentWalletMessage,
  type ChainTx,
  type ChainTxRef,
  type HistoryEntry,
  historyFor,
  type IntentContext,
  type IntentRecord,
  isAuthenticIntent,
  REJECT_TOPUP_LOVELACE,
  type TxHistorySource,
  walletMessage,
} from "./intents.js";
import {
  chainTime,
  type ChainProvider,
  decodeSettings,
  findSettingsUtxo,
  type SettingsRef,
} from "./settings.js";

// Agent Wallet SDK: the rule-bound spending account of an AI agent. The owner
// keeps using their own wallet and funds the Agent Wallet from it; the agent
// spends with its own key, within the policy the `agent_wallet` validator
// enforces (spec/agent_wallet.md).
//
// Framework-agnostic and browser-safe: no Node-only dependencies. The
// validator comes from the bundled blueprint; every builder returns the
// UNSIGNED BuiltTx (`await built.sign()` then `await built.submit()`), except
// `agentPay`, which signs and submits as the agent when the policy allows it.

// ---------------------------------------------------------------------------
// Constants (mirror on-chain/lib/agent_wallet/types.ak)
// ---------------------------------------------------------------------------

/** Maximum number of addresses in the whitelist and in the blacklist. */
export const MAX_LIST_LEN = 10;

/** Maximum width of an `AgentSpend` validity range, in ms (on-chain). */
export const MAX_VALIDITY_MS = 600_000;

/** Width of the validity range the SDK gives an `AgentSpend` (5 minutes). */
export const AGENT_TX_VALIDITY_MS = 300_000;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** A reference to a transaction output. */
export type OutRef = { txHash: string; outputIndex: number };

/**
 * The policy the owner sets. Amounts in lovelace, times in POSIX ms,
 * addresses in bech32. Key hashes are 28-byte hex payment key hashes.
 */
export type WalletPolicy = {
  owner: string;
  agent: string;
  agentValidUntil: number;
  whitelist: string[];
  blacklist: string[];
  maxPerTx: bigint;
  maxPerWindow: bigint;
  windowLength: number;
  paused: boolean;
};

/** The full on-chain `WalletDatum`: the policy plus the spending window. */
export type WalletDatum = WalletPolicy & {
  windowStart: number;
  spentInWindow: bigint;
};

/** The wallet as read from the chain. */
export type WalletState = WalletDatum & {
  /** Lovelace held by the state UTxO. */
  lovelace: bigint;
  /** The state UTxO (the one holding the wallet NFT). */
  utxo: UTxO;
  /** Policy id of the wallet NFT = script hash = payment credential. */
  policyId: string;
};

/**
 * Everything needed to re-derive a wallet: its one-shot seed, the Settings
 * instance it is bound to, and the derived identifiers. Public chain data,
 * safe to persist and share.
 */
export type AgentWalletDeployment = {
  seed: OutRef;
  settings: SettingsRef;
  /** Policy id of the wallet NFT = script hash = payment credential. */
  policyId: string;
  /** Hex asset name of the wallet NFT. */
  nftName: string;
  /** Bech32 address of the wallet. */
  address: string;
  /**
   * Bech32 address of the agent's own wallet (whose payment key is the
   * datum's `agent`): where its intents are read and rejects are sent.
   */
  agentAddress?: string;
};

/** A payment the agent asked for that needs the owner's signature. */
export type PaymentIntent = {
  /** The hash of the intent transaction (see ./intents.ts). */
  id: string;
  to: string;
  amount: bigint;
  reason: string;
  /** POSIX ms. */
  createdAt: number;
};

export type AgentPayResult =
  | { status: "executed"; txHash: string; to: string; amount: bigint }
  | { status: "rejected"; reason: string }
  | { status: "pending_approval"; reason: string; intent: PaymentIntent };

/** The outcome of checking a payment against the policy, off-chain. */
export type PolicyDecision =
  | { decision: "execute"; windowStart: number; spentInWindow: bigint }
  | { decision: "reject"; reason: string }
  | { decision: "approve"; reason: string };

// ---------------------------------------------------------------------------
// Codecs (match blueprint/plutus.json and agent_wallet/types.ak)
// ---------------------------------------------------------------------------

const bool = (value: boolean): Data => (value ? mConStr1([]) : mConStr0([]));

/** `WalletDatum` as Mesh Data: `Constr 0` with the 11 fields in order. */
export function walletDatumToData(datum: WalletDatum): Data {
  return mConStr0([
    datum.owner,
    datum.agent,
    BigInt(datum.agentValidUntil),
    datum.whitelist.map(addressToData),
    datum.blacklist.map(addressToData),
    datum.maxPerTx,
    datum.maxPerWindow,
    BigInt(datum.windowLength),
    BigInt(datum.windowStart),
    datum.spentInWindow,
    bool(datum.paused),
  ]);
}

type PlutusJson = {
  constructor?: number | bigint;
  fields?: PlutusJson[];
  int?: number | bigint;
  bytes?: string;
  list?: PlutusJson[];
};

function constrIndex(value: PlutusJson | undefined): number | null {
  const index = value?.constructor;
  return typeof index === "number" || typeof index === "bigint" ? Number(index) : null;
}

function asInt(value: PlutusJson | undefined, field: string): bigint {
  if (value?.int === undefined) throw new Error(`WalletDatum.${field} is not an integer`);
  return BigInt(value.int);
}

function asBytes(value: PlutusJson | undefined, field: string): string {
  if (typeof value?.bytes !== "string") throw new Error(`WalletDatum.${field} is not bytes`);
  return value.bytes;
}

function asList(value: PlutusJson | undefined, field: string): PlutusJson[] {
  if (!Array.isArray(value?.list)) throw new Error(`WalletDatum.${field} is not a list`);
  return value.list;
}

/** Decode an inline `WalletDatum` (CBOR hex). Addresses come back in bech32. */
export function decodeWalletDatum(cbor: string, networkId: number): WalletDatum {
  const json = deserializeDatum<PlutusJson>(cbor);
  const f = json.fields ?? [];
  if (constrIndex(json) !== 0 || f.length !== 11) {
    throw new Error("Datum is not a WalletDatum");
  }
  const address = (value: PlutusJson) =>
    // The JSON shape of an Address is what Mesh's serializer takes.
    serializeAddressObj(value as Parameters<typeof serializeAddressObj>[0], networkId);
  const paused = constrIndex(f[10]);
  if (paused !== 0 && paused !== 1) throw new Error("WalletDatum.paused is not a Bool");
  return {
    owner: asBytes(f[0], "owner"),
    agent: asBytes(f[1], "agent"),
    agentValidUntil: Number(asInt(f[2], "agent_valid_until")),
    whitelist: asList(f[3], "whitelist").map(address),
    blacklist: asList(f[4], "blacklist").map(address),
    maxPerTx: asInt(f[5], "max_per_tx"),
    maxPerWindow: asInt(f[6], "max_per_window"),
    windowLength: Number(asInt(f[7], "window_length")),
    windowStart: Number(asInt(f[8], "window_start")),
    spentInWindow: asInt(f[9], "spent_in_window"),
    paused: paused === 1,
  };
}

/** `SpendAction` redeemers (constructors 0 to 5). */
export const SpendAction = {
  agentSpend: (to: string, amount: bigint): Data => mConStr0([addressToData(to), amount]),
  approvedSpend: (to: string, amount: bigint): Data => mConStr1([addressToData(to), amount]),
  updatePolicy: (): Data => mConStr2([]),
  withdraw: (amount: bigint): Data => mConStr3([amount]),
  deposit: (): Data => mConStr(4, []),
  sweep: (): Data => mConStr(5, []),
};

/** `MintAction` redeemers (constructors 0 and 1). */
export const MintAction = {
  mintWallet: (): Data => mConStr0([]),
  burnWallet: (): Data => mConStr1([]),
};

// ---------------------------------------------------------------------------
// Script derivation
// ---------------------------------------------------------------------------

/** The unapplied `agent_wallet` code (mint and spend share it). */
export function agentWalletCode(blueprint: Blueprint = requireBlueprint()): string {
  return findValidator(blueprint, "agent_wallet.spend");
}

/** The wallet NFT name: `blake2b_256(serialise_data(seed))`, as on-chain. */
export function walletNftName(seed: OutRef): string {
  return nftNameFromRef(seed);
}

/**
 * The parameterised script of a wallet, its policy id (= script hash =
 * payment credential), NFT name and enterprise address. Pure.
 */
export function deriveWallet(
  seed: OutRef,
  settings: Pick<SettingsRef, "policyId" | "tokenName">,
  networkId: number,
  blueprint?: Blueprint,
): { script: PlutusScript; policyId: string; nftName: string; address: string } {
  const code = applyParamsToScript(
    agentWalletCode(blueprint),
    [
      outputReference(seed.txHash, seed.outputIndex),
      builtinByteString(settings.policyId),
      builtinByteString(settings.tokenName),
    ],
    "JSON",
  );
  const script: PlutusScript = { code, version: LANGUAGE_VERSION };
  return {
    script,
    policyId: resolveScriptHash(code, LANGUAGE_VERSION),
    nftName: walletNftName(seed),
    address: serializePlutusScript(script, undefined, networkId).address as string,
  };
}

/** The deployment record of a wallet seeded by `seed`. */
export function walletDeployment(
  seed: OutRef,
  settings: SettingsRef,
  networkId: number,
  blueprint?: Blueprint,
): AgentWalletDeployment {
  const { policyId, nftName, address } = deriveWallet(seed, settings, networkId, blueprint);
  return {
    seed: { txHash: seed.txHash, outputIndex: seed.outputIndex },
    settings,
    policyId,
    nftName,
    address,
  };
}

/**
 * An Agent Wallet id, as the web app shows it: its seed UTxO
 * `<tx hash>#<index>` (`.` or `:` also accepted). Null when malformed. Pure.
 */
export function parseWalletId(id: string): OutRef | null {
  const m = /^([0-9a-fA-F]{64})[#.:](\d{1,5})$/.exec(id.trim());
  if (!m) return null;
  return { txHash: m[1]!.toLowerCase(), outputIndex: Number(m[2]) };
}

/** The id of the wallet seeded by `seed`: `<tx hash>#<index>`. */
export function formatWalletId(seed: OutRef): string {
  return `${seed.txHash}#${seed.outputIndex}`;
}

// ---------------------------------------------------------------------------
// Pure policy logic (mirrors the validator)
// ---------------------------------------------------------------------------

/** The payment key or script hash of a bech32 address. */
export function paymentCredential(address: string): string {
  const { pubKeyHash, scriptHash } = deserializeAddress(address);
  const hash = scriptHash || pubKeyHash;
  if (!hash) throw new Error(`Cannot read the payment credential of ${address}`);
  return hash;
}

/** The payment key hash behind an address (e.g. a wallet's change address). */
export function paymentKeyHash(address: string): string {
  const { pubKeyHash } = deserializeAddress(address);
  if (!pubKeyHash) throw new Error(`${address} has no payment key`);
  return pubKeyHash;
}

/** Same Plutus `Address` (payment and stake part); the network is not compared. */
export function sameAddress(a: string, b: string): boolean {
  return JSON.stringify(addressToData(a)) === JSON.stringify(addressToData(b));
}

/** `to` is blacklisted: its payment credential is that of a blacklisted address. */
export function isBlacklisted(to: string, blacklist: readonly string[]): boolean {
  const credential = paymentCredential(to);
  return blacklist.some((denied) => paymentCredential(denied) === credential);
}

/** `to` is exactly (payment and stake part) a whitelisted address. */
export function isWhitelisted(to: string, whitelist: readonly string[]): boolean {
  return whitelist.some((allowed) => sameAddress(allowed, to));
}

/**
 * The spending window after the agent spends `amount` in a transaction whose
 * validity range starts at `lower`, or null when it exceeds `maxPerWindow`.
 * Identical to on-chain `next_window`.
 */
export function nextWindow(
  datum: Pick<WalletDatum, "windowStart" | "windowLength" | "spentInWindow" | "maxPerWindow">,
  lower: number,
  amount: bigint,
): { windowStart: number; spentInWindow: bigint } | null {
  if (lower >= datum.windowStart + datum.windowLength) {
    return amount <= datum.maxPerWindow ? { windowStart: lower, spentInWindow: amount } : null;
  }
  const spent = datum.spentInWindow + amount;
  return spent <= datum.maxPerWindow
    ? { windowStart: datum.windowStart, spentInWindow: spent }
    : null;
}

const PROTOCOL_PAUSED = "Agent spending is paused protocol-wide.";

/**
 * Check a payment of `amount` lovelace to `to` against the wallet policy, as
 * the validator would for an `AgentSpend` valid from `now` (POSIX ms; the
 * lower bound of its validity range). Pure.
 *
 * - `reject`: never payable from the wallet (blacklisted, invalid, the wallet
 *   itself, more than the balance);
 * - `approve`: payable only with the owner's signature (paused, kill switch,
 *   agent expired, not whitelisted, over a limit);
 * - `execute`: the agent may pay it alone; carries the new window.
 */
export function evaluatePolicy(
  state: Pick<
    WalletState,
    | "agentValidUntil"
    | "whitelist"
    | "blacklist"
    | "maxPerTx"
    | "maxPerWindow"
    | "windowLength"
    | "windowStart"
    | "spentInWindow"
    | "paused"
    | "lovelace"
    | "policyId"
  >,
  to: string,
  amount: bigint,
  now: number,
  settingsPaused: boolean,
): PolicyDecision {
  if (amount <= 0n) return { decision: "reject", reason: "The amount must be positive." };
  let credential: string;
  try {
    credential = paymentCredential(to);
  } catch {
    return { decision: "reject", reason: `Invalid destination address: ${to}` };
  }
  if (isBlacklisted(to, state.blacklist)) {
    return { decision: "reject", reason: "The destination is blacklisted." };
  }
  if (credential === state.policyId) {
    return { decision: "reject", reason: "The destination is the Agent Wallet itself." };
  }
  if (amount >= state.lovelace) {
    return {
      decision: "reject",
      reason: `The Agent Wallet holds ${state.lovelace} lovelace, not enough to pay ${amount}.`,
    };
  }
  if (state.paused) {
    return { decision: "approve", reason: "The owner paused this Agent Wallet." };
  }
  if (settingsPaused) {
    return { decision: "approve", reason: PROTOCOL_PAUSED };
  }
  if (now >= state.agentValidUntil) {
    return { decision: "approve", reason: "The agent's authorization has expired." };
  }
  if (!isWhitelisted(to, state.whitelist)) {
    return { decision: "approve", reason: "The destination is not in the whitelist." };
  }
  if (amount > state.maxPerTx) {
    return {
      decision: "approve",
      reason: `The amount exceeds the per-transaction limit (${state.maxPerTx} lovelace).`,
    };
  }
  const window = nextWindow(state, now, amount);
  if (window === null) {
    return {
      decision: "approve",
      reason: `The amount exceeds the per-window limit (${state.maxPerWindow} lovelace).`,
    };
  }
  return { decision: "execute", ...window };
}

/** A policy the validator accepts (`valid_datum`); throws with the reason otherwise. */
export function validatePolicy(policy: WalletPolicy): void {
  const hex28 = /^[0-9a-f]{56}$/i;
  if (!hex28.test(policy.owner)) throw new Error("owner must be a 28-byte key hash (hex)");
  if (!hex28.test(policy.agent)) throw new Error("agent must be a 28-byte key hash (hex)");
  if (policy.maxPerTx < 0n || policy.maxPerWindow < 0n || policy.windowLength < 0) {
    throw new Error("maxPerTx, maxPerWindow and windowLength must be >= 0");
  }
  if (!Number.isSafeInteger(policy.agentValidUntil) || !Number.isSafeInteger(policy.windowLength)) {
    throw new Error("agentValidUntil and windowLength must be integers (ms)");
  }
  if (policy.whitelist.length > MAX_LIST_LEN || policy.blacklist.length > MAX_LIST_LEN) {
    throw new Error(`whitelist and blacklist hold at most ${MAX_LIST_LEN} addresses`);
  }
  for (const address of [...policy.whitelist, ...policy.blacklist]) addressToData(address);
}

// ---------------------------------------------------------------------------
// Transactions
// ---------------------------------------------------------------------------

export type AgentWalletInput = {
  /**
   * Reads chain state and submits. Give the wallet the same provider object
   * (see `ChainProvider`).
   */
  provider: ChainProvider;
  /**
   * "preview", "preprod", "mainnet", or a devnet's `customNetwork(...)` (see
   * `resolveNetwork` in ./node.ts).
   */
  network: NetworkInput;
  /** The wallet that pays the fee, gets the change and signs (owner or agent). */
  wallet: TxWallet;
  /**
   * Reads address histories and transactions for intents and history.
   * Default: `historyFor(provider)` (Koios or a Blockfrost-compatible API).
   */
  history?: TxHistorySource;
  /** The agent's own address; overrides the deployment's `agentAddress`. */
  agentAddress?: string;
  /**
   * The on-chain blueprint to derive the validator from. Default: the one
   * bundled into this package at build time (`requireBlueprint`).
   */
  blueprint?: Blueprint;
};

/** How far back `listIntents` and `history` read an address's transactions. */
export type HistoryOptions = {
  /** Pages of the newest transactions per address (default 3). */
  pages?: number;
  /** Transactions per page (default 50). */
  pageSize?: number;
};

const stateValue = (deployment: AgentWalletDeployment, lovelace: bigint) => ({
  lovelace,
  [deployment.policyId + deployment.nftName]: 1n,
});

/**
 * Build the transaction that creates an Agent Wallet: spends one of the
 * paying wallet's UTxOs as the one-shot seed, mints the wallet NFT and locks
 * `initialLovelace` with the policy as inline datum (`spent_in_window = 0`).
 * `policy.owner` defaults to the paying wallet's key. Returns the UNSIGNED
 * transaction and the deployment to persist once it is submitted.
 */
export async function createWallet(
  input: AgentWalletInput & {
    settings: SettingsRef;
    /** The agent's own address, recorded in the deployment (see `agentAddress`). */
    agentAddress?: string;
  },
  policy: Omit<WalletPolicy, "owner"> & { owner?: string },
  initialLovelace: bigint,
): Promise<{ built: BuiltTx; deployment: AgentWalletDeployment }> {
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const { utxos, changeAddress } = await builder.readPayer(input.wallet);
  const seed = utxos[0];
  if (seed === undefined) throw new Error("No UTxOs found in the paying wallet");

  const full: WalletPolicy = { ...policy, owner: policy.owner ?? paymentKeyHash(changeAddress) };
  validatePolicy(full);
  const networkId = builder.network.networkId;
  const seedRef = { txHash: seed.txHash, outputIndex: seed.outputIndex };
  const { script } = deriveWallet(seedRef, input.settings, networkId, input.blueprint);
  const deployment: AgentWalletDeployment = walletDeployment(
    seedRef,
    input.settings,
    networkId,
    input.blueprint,
  );
  if (input.agentAddress !== undefined) {
    if (paymentCredential(input.agentAddress) !== full.agent) {
      throw new Error("agentAddress is not an address of the policy's agent key");
    }
    deployment.agentAddress = input.agentAddress;
  }

  const built = await builder.build(
    [
      spend.pubKey({ utxo: seed, label: "seed" }),
      mint.plutus({
        script,
        redeemer: { data: MintAction.mintWallet() },
        assets: { [deployment.nftName]: 1n },
      }),
      output({
        address: deployment.address,
        value: stateValue(deployment, initialLovelace),
        datum: {
          type: "inline",
          data: walletDatumToData({ ...full, windowStart: 0, spentInWindow: 0n }),
        },
        label: "state",
      }),
    ],
    { payer: input.wallet },
  );
  return { built, deployment };
}

/** One Agent Wallet, driven by one signer (the owner's wallet or the agent's). */
export class AgentWallet {
  readonly deployment: AgentWalletDeployment;
  readonly builder: TxBuilder;
  private readonly input: AgentWalletInput;
  private readonly script: PlutusScript;
  private readonly networkId: number;
  private readonly chainHistory: TxHistorySource;

  constructor(input: AgentWalletInput & { deployment: AgentWalletDeployment }) {
    this.input = input;
    this.deployment = input.deployment;
    this.chainHistory = input.history ?? historyFor(input.provider);
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
    this.networkId = networkConfig(input.network).networkId;
    const derived = deriveWallet(
      input.deployment.seed,
      input.deployment.settings,
      this.networkId,
      input.blueprint,
    );
    if (
      derived.policyId !== input.deployment.policyId ||
      derived.address !== input.deployment.address
    ) {
      throw new Error(
        "The deployment does not match the bundled agent_wallet validator " +
          "(rebuilt on-chain code or another network).",
      );
    }
    this.script = derived.script;
  }

  /** The state UTxO and decoded datum, or null when the wallet is closed. */
  async fetchState(): Promise<WalletState | null> {
    const { address, policyId, nftName } = this.deployment;
    const utxos = await this.input.provider.fetchAddressUTxOs(address, policyId + nftName);
    const utxo = utxos.find((u) =>
      u.output.amount.some((a) => a.unit === policyId + nftName && BigInt(a.quantity) === 1n),
    );
    if (utxo === undefined) return null;
    if (!utxo.output.plutusData) throw new Error("The wallet state UTxO has no inline datum");
    const lovelace = BigInt(
      utxo.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0",
    );
    return {
      ...decodeWalletDatum(utxo.output.plutusData, this.networkId),
      lovelace,
      utxo,
      policyId,
    };
  }

  /** The wallet state; throws when the wallet does not exist (or was closed). */
  async getState(): Promise<WalletState> {
    const state = await this.fetchState();
    if (state === null) {
      throw new Error(`No Agent Wallet state UTxO at ${this.deployment.address} (closed?)`);
    }
    return state;
  }

  /** Whether the global kill switch (Settings `pause_protocol`) is on; null if not found. */
  async protocolPaused(): Promise<boolean | null> {
    const utxo = await findSettingsUtxo(this.input.provider, this.deployment.settings);
    if (utxo?.output.plutusData === undefined) return null;
    return decodeSettings(utxo.output.plutusData).state.paused;
  }

  /** UTxOs at the wallet address without the NFT (recoverable with `sweep`). */
  async looseUtxos(): Promise<UTxO[]> {
    const unit = this.deployment.policyId + this.deployment.nftName;
    const utxos = await this.input.provider.fetchAddressUTxOs(this.deployment.address);
    return utxos.filter((u) => !u.output.amount.some((a) => a.unit === unit));
  }

  /** The start of the slot holding the chain's latest block (POSIX ms). */
  async now(): Promise<number> {
    return slotStart(this.builder, await chainTime(this.input.provider));
  }

  private spendState(state: WalletState, redeemer: Data): TxPart {
    return spend.plutus({
      utxo: state.utxo,
      script: this.script,
      redeemer: { data: redeemer },
      datum: "inline",
      label: "state",
    });
  }

  private continuation(lovelace: bigint, datum: Data | string): TxPart {
    return output({
      address: this.deployment.address,
      value: stateValue(this.deployment, lovelace),
      datum: {
        type: "inline",
        data: typeof datum === "string" ? { type: "CBOR", content: datum } : datum,
      },
      label: "state",
    });
  }

  private build(parts: TxPart[]): Promise<BuiltTx> {
    return this.builder.build(parts, { payer: this.input.wallet });
  }

  /** Deposit: anyone adds `lovelace` to the wallet. UNSIGNED. */
  async deposit(lovelace: bigint): Promise<BuiltTx> {
    if (lovelace <= 0n) throw new Error("A deposit must be positive");
    const state = await this.getState();
    return this.build([
      this.spendState(state, SpendAction.deposit()),
      this.continuation(state.lovelace + lovelace, state.utxo.output.plutusData!),
    ]);
  }

  /**
   * Build an `AgentSpend` of `amount` to `to`, signed by the agent, WITHOUT
   * checking the policy off-chain: the validator alone decides. The validity
   * range starts at `now` (default: the chain's, slot-aligned) and lasts
   * `AGENT_TX_VALIDITY_MS`, capped at `agent_valid_until` (or ends at
   * `until`). The continuation carries the window `nextWindow` computes (or
   * `window`, when given). With `reason`, the tx carries the `agent_pay`
   * metadata and a CIP-20 message. UNSIGNED. Prefer `agentPay`.
   */
  async buildAgentSpend(
    to: string,
    amount: bigint,
    options: {
      /** Lower bound of the validity range (default: the chain's now). */
      now?: number;
      /** Upper bound (default: 5 minutes later, capped at `agent_valid_until`). */
      until?: number;
      window?: { windowStart: number; spentInWindow: bigint };
      state?: WalletState;
      reason?: string;
    } = {},
  ): Promise<BuiltTx> {
    const state = options.state ?? (await this.getState());
    const lower = slotStart(this.builder, options.now ?? (await this.now()));
    const upper = slotStart(
      this.builder,
      options.until ?? Math.min(lower + AGENT_TX_VALIDITY_MS, state.agentValidUntil),
    );
    if (upper <= lower) throw new Error("No validity range fits before agent_valid_until");
    const window = options.window ??
      nextWindow(state, lower, amount) ?? {
        windowStart: state.windowStart,
        spentInWindow: state.spentInWindow + amount,
      };
    const settingsUtxo = await findSettingsUtxo(this.input.provider, this.deployment.settings);
    if (settingsUtxo === undefined) {
      throw new Error(`Settings UTxO not found at ${this.deployment.settings.address}`);
    }
    const reason = options.reason === undefined ? undefined : checkReason(options.reason);
    return this.build([
      this.spendState(state, SpendAction.agentSpend(to, amount)),
      output({ address: to, value: { lovelace: amount }, label: "payment" }),
      this.continuation(state.lovelace - amount, walletDatumToData({ ...state, ...window })),
      referenceInput({ utxo: settingsUtxo, label: "settings" }),
      validity({ from: lower, until: upper }),
      guard.pubKey({ keyHash: state.agent }),
      ...(reason === undefined
        ? []
        : this.messageParts(
            { type: "agent_pay", wallet: this.deployment.policyId, reason },
            `Agent Wallet payment: ${reason}`,
          )),
    ]);
  }

  /** The label-16727 metadata of `message` and a CIP-20 message. */
  private messageParts(message: AgentWalletMessage, text: string | string[]): TxPart[] {
    return [
      metadata({
        metadataLabel: AGENT_WALLET_METADATA_LABEL,
        value: encodeMessage(message),
        label: "intent-protocol",
      }),
      Array.isArray(text) ? cip20(text) : cip20([text]),
    ];
  }

  /**
   * The agent asks to pay `amount` lovelace to `to`, for `reason` (e.g. an
   * invoice number; required). Checks the policy first (`evaluatePolicy`):
   * - within it: builds, signs (with this instance's wallet, which must be the
   *   agent's) and submits an `AgentSpend` carrying the reason → `executed`;
   * - blacklisted or invalid → `rejected`, nothing is submitted;
   * - anything else → `pending_approval`: publishes an intent on-chain
   *   (`requestApproval`; skipped with `requestApproval: false`, then the
   *   intent id is empty) for the owner to approve or reject.
   * Returns once submitted; it does not wait for the block.
   */
  async agentPay(
    to: string,
    amount: bigint,
    reason: string,
    options: { requestApproval?: boolean } = {},
  ): Promise<AgentPayResult> {
    let checked: string;
    try {
      checked = checkReason(reason);
    } catch (error) {
      return { status: "rejected", reason: (error as Error).message };
    }
    const [state, now, protocolPaused] = await Promise.all([
      this.getState(),
      this.now(),
      this.protocolPaused(),
    ]);
    const decision = evaluatePolicy(state, to, amount, now, protocolPaused !== false);
    if (decision.decision === "reject") return { status: "rejected", reason: decision.reason };
    if (decision.decision === "approve") {
      const why =
        protocolPaused === null && decision.reason === PROTOCOL_PAUSED
          ? "The Settings UTxO was not found, so the agent cannot spend."
          : decision.reason;
      const intent =
        options.requestApproval === false
          ? { id: "", to, amount, reason: checked, createdAt: Date.now() }
          : await this.requestApproval(to, amount, checked, state);
      return { status: "pending_approval", reason: why, intent };
    }
    const built = await this.buildAgentSpend(to, amount, {
      now,
      state,
      window: { windowStart: decision.windowStart, spentInWindow: decision.spentInWindow },
      reason: checked,
    });
    await built.sign();
    await built.submit();
    return { status: "executed", txHash: built.txHash, to, amount };
  }

  /**
   * Build the agent's intent transaction: no output but the agent's change,
   * the agent key as required signer, the `intent` metadata and a CIP-20
   * message. Paid from this instance's wallet, which must be the agent's.
   * UNSIGNED.
   */
  async buildIntent(
    to: string,
    amount: bigint,
    reason: string,
    state?: WalletState,
  ): Promise<{ built: BuiltTx; intent: Omit<PaymentIntent, "id"> }> {
    const current = state ?? (await this.getState());
    const checked = checkReason(reason);
    if (amount <= 0n) throw new Error("The amount must be positive");
    paymentCredential(to); // a valid address
    const { changeAddress } = await this.builder.readPayer(this.input.wallet);
    if (paymentKeyHash(changeAddress) !== current.agent) {
      throw new Error("Only the wallet's agent can request an approval");
    }
    const intent = { to, amount, reason: checked, createdAt: Date.now() };
    const built = await this.build([
      guard.pubKey({ keyHash: current.agent }),
      ...this.messageParts(
        { type: "intent", wallet: this.deployment.policyId, ...intent },
        [`Agent Wallet: approval requested for ${lovelaceToAda(amount)} ADA`, `Reason: ${checked}`],
      ),
    ]);
    return { built, intent };
  }

  /**
   * The agent publishes an intent (see `buildIntent`), signed and submitted
   * with this instance's wallet. The intent id is the tx hash.
   */
  async requestApproval(
    to: string,
    amount: bigint,
    reason: string,
    state?: WalletState,
  ): Promise<PaymentIntent> {
    const { built, intent } = await this.buildIntent(to, amount, reason, state);
    await built.sign();
    await built.submit();
    return { id: built.txHash, ...intent };
  }

  // -------------------------------------------------------------------------
  // Owner: approve / reject

  /**
   * The owner approves a payment with an `ApprovedSpend`, outside the
   * whitelist and limits but never to a blacklisted address; the window
   * counter is not touched. Signed by the owner. UNSIGNED.
   *
   * - `intentId`: the agent's intent, looked up on-chain (it must be
   *   authentic and still pending); pays exactly its `to` and `amount`, and
   *   the tx carries the `approve` metadata naming it.
   * - `{ to, amount }`: a payment of the owner's own, with no intent.
   */
  async ownerApprove(
    intent: string | Pick<PaymentIntent, "to" | "amount">,
    options: HistoryOptions = {},
  ): Promise<BuiltTx> {
    const state = await this.getState();
    let to: string;
    let amount: bigint;
    let extra: TxPart[] = [];
    if (typeof intent === "string") {
      const found = await this.pendingIntent(intent, options);
      to = found.to;
      amount = found.amount;
      extra = this.messageParts(
        { type: "approve", wallet: this.deployment.policyId, intent: found.id },
        ["Agent Wallet: request approved by the owner", found.id],
      );
    } else {
      ({ to, amount } = intent);
    }
    if (amount <= 0n) throw new Error("The amount must be positive");
    if (isBlacklisted(to, state.blacklist)) throw new Error("The destination is blacklisted");
    if (paymentCredential(to) === state.policyId) {
      throw new Error("The destination is the Agent Wallet itself");
    }
    if (amount >= state.lovelace) {
      throw new Error(`The Agent Wallet holds ${state.lovelace} lovelace, not enough to pay ${amount}`);
    }
    return this.build([
      this.spendState(state, SpendAction.approvedSpend(to, amount)),
      output({ address: to, value: { lovelace: amount }, label: "payment" }),
      this.continuation(state.lovelace - amount, state.utxo.output.plutusData!),
      guard.pubKey({ keyHash: state.owner }),
      ...extra,
    ]);
  }

  /**
   * The owner rejects a pending intent: a tx from the owner's wallet that
   * sends `REJECT_TOPUP_LOVELACE` (1 ADA) to the agent's address (it tops up
   * the agent's fee balance) with the `reject` metadata naming the intent.
   * UNSIGNED.
   */
  async ownerReject(intentId: string, options: HistoryOptions = {}): Promise<BuiltTx> {
    const state = await this.getState();
    const found = await this.pendingIntent(intentId, options);
    const agentAddress = await this.agentAddress(state);
    return this.build([
      output({ address: agentAddress, value: { lovelace: REJECT_TOPUP_LOVELACE }, label: "agent" }),
      guard.pubKey({ keyHash: state.owner }),
      ...this.messageParts(
        { type: "reject", wallet: this.deployment.policyId, intent: found.id },
        ["Agent Wallet: request rejected by the owner", found.id],
      ),
    ]);
  }

  // -------------------------------------------------------------------------
  // Reading intents and history

  /**
   * The agent's address: the one given to this instance or recorded in the
   * deployment, else this instance's own wallet when it is the agent's. Its
   * payment key must be the datum's `agent`.
   */
  async agentAddress(state?: WalletState): Promise<string> {
    const current = state ?? (await this.getState());
    const given = this.input.agentAddress ?? this.deployment.agentAddress;
    if (given !== undefined) {
      if (paymentCredential(given) !== current.agent) {
        throw new Error(
          `The agent address ${given} is not the wallet's agent key (${current.agent}); ` +
            "the policy's agent changed: record the new agent's address in the deployment.",
        );
      }
      return given;
    }
    const { changeAddress } = await this.builder.readPayer(this.input.wallet);
    if (paymentKeyHash(changeAddress) === current.agent) return changeAddress;
    throw new Error("The agent's address is unknown: record it in the deployment (agentAddress).");
  }

  private context(state: WalletState): IntentContext {
    return {
      policyId: this.deployment.policyId,
      nftUnit: this.deployment.policyId + this.deployment.nftName,
      agent: state.agent,
      owner: state.owner,
    };
  }

  private async readTxs(refs: ChainTxRef[], withMetadataOnly: boolean): Promise<ChainTx[]> {
    const out: ChainTx[] = [];
    // A few at a time: public providers rate-limit.
    for (let i = 0; i < refs.length; i += 5) {
      const batch = refs.slice(i, i + 5);
      const txs = await Promise.all(
        batch.map(async (ref) => {
          if (withMetadataOnly) {
            const meta = await this.chainHistory.txMetadata(ref.txHash);
            if (walletMessage(meta, this.deployment.policyId) === null) return null;
          }
          const tx = await this.chainHistory.tx(ref.txHash);
          return { ...tx, blockTime: tx.blockTime || ref.blockTime };
        }),
      );
      for (const tx of txs) if (tx !== null) out.push(tx);
    }
    return out;
  }

  private async addressTxs(address: string, options: HistoryOptions): Promise<ChainTxRef[]> {
    const refs = await this.chainHistory.addressTxs(address, {
      pages: options.pages ?? 3,
      pageSize: options.pageSize ?? 50,
    });
    const seen = new Set<string>();
    return refs.filter((r) => !seen.has(r.txHash) && seen.add(r.txHash));
  }

  /**
   * The agent's intents with their status (pending / approved / rejected),
   * read from the chain: the newest transactions of the agent's address and
   * of the wallet's address. Only authentic records count (./intents.ts).
   * Newest first.
   */
  async listIntents(options: HistoryOptions = {}): Promise<IntentRecord[]> {
    const state = await this.getState();
    const agentAddress = await this.agentAddress(state);
    const [agentRefs, walletRefs] = await Promise.all([
      this.addressTxs(agentAddress, options),
      this.addressTxs(this.deployment.address, options),
    ]);
    const [agentTxs, walletTxs] = await Promise.all([
      this.readTxs(agentRefs, true),
      this.readTxs(walletRefs, true),
    ]);
    return classifyIntents(this.context(state), agentTxs, walletTxs);
  }

  /**
   * One intent by id, from the recent history (`listIntents`) or, beyond it,
   * read directly (then its status is unknown and reported as pending).
   * Null when it is not an authentic intent of this wallet's agent.
   */
  async findIntent(id: string, options: HistoryOptions = {}): Promise<IntentRecord | null> {
    const intentId = id.trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(intentId)) throw new Error("An intent id is a 64-hex tx hash");
    const listed = (await this.listIntents(options)).find((i) => i.id === intentId);
    if (listed !== undefined) return listed;
    const state = await this.getState();
    let tx: ChainTx;
    try {
      tx = await this.chainHistory.tx(intentId);
    } catch {
      return null;
    }
    const message = walletMessage(tx.metadata, this.deployment.policyId);
    if (message?.type !== "intent" || !isAuthenticIntent(tx, this.context(state))) return null;
    return {
      id: intentId,
      to: message.to,
      amount: message.amount,
      reason: message.reason,
      createdAt: message.createdAt,
      blockTime: tx.blockTime,
      status: "pending",
    };
  }

  private async pendingIntent(id: string, options: HistoryOptions): Promise<IntentRecord> {
    const found = await this.findIntent(id, options);
    if (found === null) {
      throw new Error(`No intent ${id} from this wallet's agent was found on-chain`);
    }
    if (found.status !== "pending") {
      throw new Error(`Intent ${id} is already ${found.status} (tx ${found.resolvedBy})`);
    }
    return found;
  }

  /**
   * The wallet's recent history, read from the chain: agent payments with
   * their reason, approved payments with their intent's reason, deposits and
   * withdrawals, each with its tx hash. Newest first.
   */
  async history(options: HistoryOptions & { limit?: number } = {}): Promise<HistoryEntry[]> {
    const state = await this.getState();
    const walletRefs = (await this.addressTxs(this.deployment.address, options)).slice(
      0,
      options.limit ?? 20,
    );
    const walletTxs = await this.readTxs(walletRefs, false);
    let intents: IntentRecord[] = [];
    if (walletTxs.some((tx) => walletMessage(tx.metadata, state.policyId)?.type === "approve")) {
      try {
        intents = await this.listIntents(options);
      } catch {
        // The agent's address is unknown: approved payments show no reason.
      }
    }
    return classifyHistory(this.context(state), walletTxs, intents);
  }

  /**
   * The owner replaces the policy (fields not given are kept; the spending
   * window is kept). Also the way to pause and unpause. UNSIGNED.
   */
  async updatePolicy(changes: Partial<WalletPolicy>): Promise<BuiltTx> {
    const state = await this.getState();
    const next: WalletDatum = {
      owner: changes.owner ?? state.owner,
      agent: changes.agent ?? state.agent,
      agentValidUntil: changes.agentValidUntil ?? state.agentValidUntil,
      whitelist: changes.whitelist ?? state.whitelist,
      blacklist: changes.blacklist ?? state.blacklist,
      maxPerTx: changes.maxPerTx ?? state.maxPerTx,
      maxPerWindow: changes.maxPerWindow ?? state.maxPerWindow,
      windowLength: changes.windowLength ?? state.windowLength,
      paused: changes.paused ?? state.paused,
      windowStart: state.windowStart,
      spentInWindow: state.spentInWindow,
    };
    validatePolicy(next);
    return this.build([
      this.spendState(state, SpendAction.updatePolicy()),
      this.continuation(state.lovelace, walletDatumToData(next)),
      guard.pubKey({ keyHash: state.owner }),
    ]);
  }

  /** Pause the agent (per wallet, immediate). UNSIGNED; signed by the owner. */
  pause(): Promise<BuiltTx> {
    return this.updatePolicy({ paused: true });
  }

  /** Let the agent spend again. UNSIGNED; signed by the owner. */
  unpause(): Promise<BuiltTx> {
    return this.updatePolicy({ paused: false });
  }

  /**
   * The owner takes lovelace out to their own wallet (the change), or with
   * `to` to that address (e.g. the agent's own address, to pay its fees:
   * the collateral and fee of a script transaction cannot come from the
   * script). "all" (or the whole balance) closes the wallet and burns its NFT.
   * UNSIGNED.
   */
  async withdraw(amount: bigint | "all", options: { to?: string } = {}): Promise<BuiltTx> {
    const state = await this.getState();
    const total = amount === "all" || amount === state.lovelace;
    const value = amount === "all" ? state.lovelace : amount;
    if (value <= 0n || value > state.lovelace) {
      throw new Error(`Cannot withdraw ${value} of ${state.lovelace} lovelace`);
    }
    const parts: TxPart[] = [
      this.spendState(state, SpendAction.withdraw(value)),
      guard.pubKey({ keyHash: state.owner }),
    ];
    if (total) {
      parts.push(
        mint.plutus({
          script: this.script,
          redeemer: { data: MintAction.burnWallet() },
          assets: { [this.deployment.nftName]: -1n },
        }),
      );
    } else {
      parts.push(this.continuation(state.lovelace - value, state.utxo.output.plutusData!));
    }
    if (options.to !== undefined) {
      parts.push(output({ address: options.to, value: { lovelace: value }, label: "withdrawal" }));
    }
    return this.build(parts);
  }

  /**
   * The owner recovers a loose UTxO at the wallet address (one without the
   * NFT), with the state UTxO as reference input. UNSIGNED.
   */
  async sweep(utxo: UTxO): Promise<BuiltTx> {
    const state = await this.getState();
    if (utxo.output.amount.some((a) => a.unit === this.deployment.policyId + this.deployment.nftName)) {
      throw new Error("That is the state UTxO; use withdraw");
    }
    return this.build([
      spend.plutus({
        utxo,
        script: this.script,
        redeemer: { data: SpendAction.sweep() },
        ...(utxo.output.plutusData === undefined && utxo.output.dataHash === undefined
          ? { datum: "none" as const }
          : {}),
        label: "loose",
      }),
      referenceInput({ utxo: state.utxo, label: "state" }),
      guard.pubKey({ keyHash: state.owner }),
    ]);
  }
}
