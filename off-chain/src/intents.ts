import { deserializeAddress, type IFetcher, KoiosProvider } from "@meshsdk/core";

// Off-chain intent protocol of the Agent Wallet (spec/agent_wallet.md,
// "Off-chain intent protocol"): payments the agent may not make alone are
// published on-chain as transaction metadata, so the owner can act on them
// even while the agent is offline, with no server in between.
//
//   intent    the agent's own tx (agent inputs only, agent signs, change back
//             to the agent): "please pay `amount` to `to` because `reason`".
//             Its tx hash is the intent id.
//   approve   the owner's ApprovedSpend of the wallet, naming the intent.
//   reject    an owner tx that sends REJECT_TOPUP_LOVELACE to the agent's
//             address, naming the intent.
//   agent_pay an executed AgentSpend, with the agent's reason.
//
// Anyone can send a tx with any metadata to any address, so nothing here is
// trusted for what it says: `classifyIntents` and `classifyHistory` keep a
// record only when the transaction's inputs prove who signed it.
//
// Browser-safe: no Node-only dependencies.

/**
 * The transaction metadata label of the protocol: 16727 (0x4157, "AW"),
 * not in the CIP-10 registry.
 */
export const AGENT_WALLET_METADATA_LABEL = 16727;

/** CIP-20 transaction message label. */
export const CIP20_LABEL = 674;

/** Payload version. */
export const METADATA_VERSION = 1;

/** Metadata strings hold at most 64 bytes. */
export const METADATA_CHUNK_BYTES = 64;

/** Longest reason accepted, in UTF-8 bytes. Metadata is public: keep it short. */
export const MAX_REASON_BYTES = 512;

/** What a reject sends to the agent's address (it tops up its fee balance). */
export const REJECT_TOPUP_LOVELACE = 1_000_000n;

// ---------------------------------------------------------------------------
// Chunked strings
// ---------------------------------------------------------------------------

const utf8 = new TextEncoder();

/**
 * Split `text` into strings of at most `maxBytes` UTF-8 bytes each, never
 * inside a code point. The empty string is one empty chunk.
 */
export function chunkUtf8(text: string, maxBytes = METADATA_CHUNK_BYTES): string[] {
  const chunks: string[] = [];
  let current = "";
  let size = 0;
  for (const char of text) {
    const bytes = utf8.encode(char).length;
    if (size + bytes > maxBytes && current !== "") {
      chunks.push(current);
      current = "";
      size = 0;
    }
    current += char;
    size += bytes;
  }
  chunks.push(current);
  return chunks;
}

/** A metadata string or list of strings, joined back; null for anything else. */
export function joinChunks(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && value.every((v) => typeof v === "string")) return value.join("");
  return null;
}

/** A reason the protocol accepts; throws with the problem otherwise. */
export function checkReason(reason: string): string {
  const trimmed = reason.trim();
  if (trimmed === "") throw new Error("A payment needs a reason (e.g. an invoice number).");
  if (utf8.encode(trimmed).length > MAX_REASON_BYTES) {
    throw new Error(`The reason is longer than ${MAX_REASON_BYTES} bytes.`);
  }
  return trimmed;
}

// ---------------------------------------------------------------------------
// Payloads
// ---------------------------------------------------------------------------

export type IntentMessage = {
  type: "intent";
  wallet: string;
  to: string;
  amount: bigint;
  reason: string;
  createdAt: number;
};
export type ApproveMessage = { type: "approve"; wallet: string; intent: string };
export type RejectMessage = { type: "reject"; wallet: string; intent: string };
export type AgentPayMessage = { type: "agent_pay"; wallet: string; reason: string };
export type AgentWalletMessage = IntentMessage | ApproveMessage | RejectMessage | AgentPayMessage;

/** A metadata value as Mesh's `metadata` part takes it. */
export type MetadataObject = { [key: string]: bigint | number | string | string[] };

/** The label-16727 value of a message (strings over 64 bytes chunked). */
export function encodeMessage(message: AgentWalletMessage): MetadataObject {
  const base = { v: METADATA_VERSION, type: message.type, wallet: message.wallet };
  switch (message.type) {
    case "intent":
      return {
        ...base,
        to: chunkUtf8(message.to),
        amount: message.amount,
        reason: chunkUtf8(message.reason),
        created_at: message.createdAt,
      };
    case "approve":
    case "reject":
      return { ...base, intent: message.intent };
    case "agent_pay":
      return { ...base, reason: chunkUtf8(message.reason) };
  }
}

const HEX28 = /^[0-9a-f]{56}$/;
const HEX32 = /^[0-9a-f]{64}$/;

function asInteger(value: unknown): bigint | null {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value === "string" && /^-?\d+$/.test(value)) return BigInt(value);
  return null;
}

/**
 * Decode the label-16727 value of a transaction (as JSON, e.g. Blockfrost's
 * `json_metadata`). Null when it is not a well-formed version-1 message.
 * Says nothing about who sent it: see `classifyIntents`.
 */
export function decodeMessage(value: unknown): AgentWalletMessage | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const m = value as Record<string, unknown>;
  if (asInteger(m.v) !== BigInt(METADATA_VERSION)) return null;
  const wallet = typeof m.wallet === "string" ? m.wallet.toLowerCase() : "";
  if (!HEX28.test(wallet)) return null;
  switch (m.type) {
    case "intent": {
      const to = joinChunks(m.to);
      const amount = asInteger(m.amount);
      const reason = joinChunks(m.reason);
      const createdAt = asInteger(m.created_at);
      if (!to || amount === null || amount <= 0n || reason === null || createdAt === null) {
        return null;
      }
      return { type: "intent", wallet, to, amount, reason, createdAt: Number(createdAt) };
    }
    case "approve":
    case "reject": {
      const intent = typeof m.intent === "string" ? m.intent.toLowerCase() : "";
      if (!HEX32.test(intent)) return null;
      return { type: m.type, wallet, intent };
    }
    case "agent_pay": {
      const reason = joinChunks(m.reason);
      if (reason === null) return null;
      return { type: "agent_pay", wallet, reason };
    }
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Chain data
// ---------------------------------------------------------------------------

/** A transaction in an address's history. `blockTime` in POSIX ms. */
export type ChainTxRef = { txHash: string; blockTime: number };

/** An input or output of a transaction. */
export type ChainTxIo = {
  address: string;
  txHash: string;
  outputIndex: number;
  amount: { unit: string; quantity: string }[];
};

/** What the intent protocol reads of a transaction. */
export type ChainTx = {
  txHash: string;
  /** POSIX ms; 0 when the provider does not say. */
  blockTime: number;
  /** False when a script failed and only the collateral was taken; undefined when unknown. */
  validContract?: boolean;
  /** Spent inputs (no collateral, no reference inputs). */
  inputs: ChainTxIo[];
  outputs: ChainTxIo[];
  /** Metadata by label (decimal string), as JSON. */
  metadata: Record<string, unknown>;
};

/** How the SDK reads address histories and transactions. */
export interface TxHistorySource {
  /** The latest transactions touching `address`, newest first. */
  addressTxs(address: string, options: { pages: number; pageSize: number }): Promise<ChainTxRef[]>;
  /** A transaction's metadata by label (empty when it has none). */
  txMetadata(txHash: string): Promise<Record<string, unknown>>;
  /** The transaction with its inputs, outputs and metadata. */
  tx(txHash: string): Promise<ChainTx>;
}

/**
 * `source` with every transaction it reads kept in memory: a transaction in a
 * block never changes, so re-reading the history (every refresh of the web
 * app) only asks the provider for the address's newest transactions and the
 * new ones. Failed reads are not kept. At most `max` transactions (oldest
 * forgotten first).
 */
export function cachedHistory(source: TxHistorySource, max = 2000): TxHistorySource {
  const metadata = new Map<string, Promise<Record<string, unknown>>>();
  const txs = new Map<string, Promise<ChainTx>>();
  const remember = <T>(map: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> => {
    const known = map.get(key);
    if (known) return known;
    const loading = load().catch((error: unknown) => {
      map.delete(key);
      throw error;
    });
    map.set(key, loading);
    if (map.size > max) map.delete(map.keys().next().value as string);
    return loading;
  };
  return {
    addressTxs: (address, options) => source.addressTxs(address, options),
    txMetadata: (txHash) => {
      const tx = txs.get(txHash);
      if (tx) return tx.then((t) => t.metadata);
      return remember(metadata, txHash, () => source.txMetadata(txHash));
    },
    tx: (txHash) => remember(txs, txHash, () => source.tx(txHash)),
  };
}

const isNotFound = (error: unknown) => /"status":\s*404/.test(String(error));

type BfAmount = { unit: string; quantity: string };
type BfIo = {
  address: string;
  tx_hash?: string;
  output_index: number;
  amount: BfAmount[];
  collateral?: boolean;
  reference?: boolean;
};

/**
 * Blockfrost's API and the APIs compatible with it (Demeter, Yaci Store on a
 * local devnet), through the provider's generic `get`:
 * `addresses/{a}/transactions`, `txs/{h}/metadata`, `txs/{h}/utxos`, `txs/{h}`.
 */
export function blockfrostHistory(fetcher: Pick<IFetcher, "get">): TxHistorySource {
  return {
    async addressTxs(address, { pages, pageSize }) {
      const refs: ChainTxRef[] = [];
      for (let page = 1; page <= pages; page++) {
        let rows: { tx_hash: string; block_time: number }[];
        try {
          rows = await fetcher.get(
            `addresses/${address}/transactions?page=${page}&count=${pageSize}&order=desc`,
          );
        } catch (error) {
          if (isNotFound(error)) break; // an address with no history
          throw error;
        }
        if (!Array.isArray(rows)) break;
        for (const row of rows) {
          refs.push({ txHash: row.tx_hash, blockTime: Number(row.block_time ?? 0) * 1000 });
        }
        if (rows.length < pageSize) break;
      }
      return refs;
    },
    async txMetadata(txHash) {
      let rows: { label: string; json_metadata: unknown }[];
      try {
        rows = await fetcher.get(`txs/${txHash}/metadata`);
      } catch (error) {
        if (isNotFound(error)) return {};
        throw error;
      }
      const out: Record<string, unknown> = {};
      for (const row of Array.isArray(rows) ? rows : []) out[String(row.label)] = row.json_metadata;
      return out;
    },
    async tx(txHash) {
      const [info, utxos, metadataRows] = await Promise.all([
        fetcher.get(`txs/${txHash}`) as Promise<Record<string, unknown>>,
        fetcher.get(`txs/${txHash}/utxos`) as Promise<{ inputs: BfIo[]; outputs: BfIo[] }>,
        fetcher.get(`txs/${txHash}/metadata`).catch((error: unknown) => {
          if (isNotFound(error)) return [];
          throw error;
        }) as Promise<{ label: string; json_metadata: unknown; block_time?: number }[]>,
      ]);
      const metadata: Record<string, unknown> = {};
      for (const row of metadataRows) metadata[String(row.label)] = row.json_metadata;
      // Blockfrost: block_time and valid_contract; Yaci Store: `invalid`, and
      // the block time only on the metadata rows.
      const blockTime = Number(info.block_time ?? metadataRows[0]?.block_time ?? 0) * 1000;
      const validContract =
        typeof info.valid_contract === "boolean"
          ? info.valid_contract
          : typeof info.invalid === "boolean"
            ? !info.invalid
            : undefined;
      const io = (row: BfIo, fallbackHash: string): ChainTxIo => ({
        address: row.address,
        txHash: row.tx_hash ?? fallbackHash,
        outputIndex: Number(row.output_index),
        amount: row.amount.map((a) => ({ unit: a.unit, quantity: String(a.quantity) })),
      });
      return {
        txHash,
        blockTime,
        validContract,
        inputs: utxos.inputs.filter((i) => !i.collateral && !i.reference).map((i) => io(i, "")),
        outputs: utxos.outputs.filter((o) => !o.collateral).map((o) => io(o, txHash)),
        metadata,
      };
    },
  };
}

type KoiosPoster = { post(url: string, body: unknown): Promise<any> };
type KoiosIo = {
  payment_addr: { bech32: string };
  tx_hash: string;
  tx_index: number;
  value: string;
  asset_list?: { policy_id: string; asset_name: string | null; quantity: string }[];
};

/**
 * Koios, through the provider's generic `post`: `address_txs`, `tx_metadata`
 * and `tx_info`.
 */
export function koiosHistory(koios: KoiosPoster): TxHistorySource {
  const io = (row: KoiosIo): ChainTxIo => ({
    address: row.payment_addr.bech32,
    txHash: row.tx_hash,
    outputIndex: Number(row.tx_index),
    amount: [
      { unit: "lovelace", quantity: String(row.value) },
      ...(row.asset_list ?? []).map((a) => ({
        unit: a.policy_id + (a.asset_name ?? ""),
        quantity: String(a.quantity),
      })),
    ],
  });
  return {
    async addressTxs(address, { pages, pageSize }) {
      const refs: ChainTxRef[] = [];
      for (let page = 0; page < pages; page++) {
        const rows: { tx_hash: string; block_time: number }[] = await koios.post(
          `address_txs?order=block_height.desc&limit=${pageSize}&offset=${page * pageSize}`,
          { _addresses: [address] },
        );
        if (!Array.isArray(rows)) break;
        for (const row of rows) {
          refs.push({ txHash: row.tx_hash, blockTime: Number(row.block_time ?? 0) * 1000 });
        }
        if (rows.length < pageSize) break;
      }
      return refs;
    },
    async txMetadata(txHash) {
      const rows: { metadata: Record<string, unknown> | null }[] = await koios.post("tx_metadata", {
        _tx_hashes: [txHash],
      });
      return (Array.isArray(rows) ? rows[0]?.metadata : null) ?? {};
    },
    async tx(txHash) {
      const rows: Record<string, any>[] = await koios.post("tx_info", {
        _tx_hashes: [txHash],
        _inputs: true,
        _metadata: true,
        _assets: true,
        _scripts: true,
      });
      const info = Array.isArray(rows) ? rows[0] : undefined;
      if (!info) throw new Error(`Transaction ${txHash} not found`);
      const contracts: { valid_contract?: boolean }[] = info.plutus_contracts ?? [];
      return {
        txHash,
        blockTime: Number(info.tx_timestamp ?? 0) * 1000,
        validContract:
          contracts.length === 0 ? undefined : contracts.every((c) => c.valid_contract !== false),
        inputs: (info.inputs ?? []).map(io),
        outputs: (info.outputs ?? []).map(io),
        metadata: info.metadata ?? {},
      };
    },
  };
}

/** The history source for a provider: Koios, else the Blockfrost-compatible API. */
export function historyFor(provider: IFetcher): TxHistorySource {
  if (provider instanceof KoiosProvider) return koiosHistory(provider as unknown as KoiosPoster);
  return blockfrostHistory(provider);
}

// ---------------------------------------------------------------------------
// Authentication and classification (pure)
// ---------------------------------------------------------------------------

/** The payment key or script hash of an address; null when it has none (Byron). */
export function paymentCredentialOf(address: string): string | null {
  try {
    const { pubKeyHash, scriptHash } = deserializeAddress(address);
    return scriptHash || pubKeyHash || null;
  } catch {
    return null;
  }
}

const spentBy = (tx: ChainTx, credential: string) =>
  tx.inputs.some((i) => paymentCredentialOf(i.address) === credential);

const lovelaceOf = (io: ChainTxIo) =>
  BigInt(io.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0");

/** The wallet the records are read for: who may sign what. */
export type IntentContext = {
  /** Wallet policy id = script hash = payment credential. */
  policyId: string;
  /** Unit (policy id + asset name) of the wallet NFT. */
  nftUnit: string;
  /** Current agent and owner payment key hashes (from the wallet datum). */
  agent: string;
  owner: string;
};

/** The label-16727 message of a tx for this wallet, or null. */
export function walletMessage(
  metadata: Record<string, unknown>,
  policyId: string,
): AgentWalletMessage | null {
  const message = decodeMessage(metadata[String(AGENT_WALLET_METADATA_LABEL)]);
  return message !== null && message.wallet === policyId.toLowerCase() ? message : null;
}

/**
 * An intent is authentic when every spent input belongs to the agent's
 * payment key (so the agent signed it), and there is at least one.
 */
export function isAuthenticIntent(tx: ChainTx, ctx: IntentContext): boolean {
  return (
    tx.inputs.length > 0 && tx.inputs.every((i) => paymentCredentialOf(i.address) === ctx.agent)
  );
}

/** A reject is authentic when the owner's key spent one of its inputs. */
export function isAuthenticReject(tx: ChainTx, ctx: IntentContext): boolean {
  return spentBy(tx, ctx.owner);
}

/** The tx spends the wallet's state UTxO (the one holding the NFT). */
export function spendsWalletState(tx: ChainTx, ctx: IntentContext): boolean {
  return tx.inputs.some(
    (i) =>
      paymentCredentialOf(i.address) === ctx.policyId &&
      i.amount.some((a) => a.unit === ctx.nftUnit && BigInt(a.quantity) === 1n),
  );
}

/**
 * An approve (or an agent payment) is authentic when it spends the wallet's
 * state UTxO, did not fail its scripts, and the owner's (agent's) key spent
 * one of its inputs: the validator only lets the state go with an
 * `ApprovedSpend` signed by the owner or an `AgentSpend` signed by the agent,
 * and spending a key's input proves that key signed.
 */
export function isAuthenticWalletSpend(tx: ChainTx, ctx: IntentContext, signer: string): boolean {
  return tx.validContract !== false && spendsWalletState(tx, ctx) && spentBy(tx, signer);
}

/** Lovelace of the outputs at exactly `address`. */
export function paidTo(tx: ChainTx, address: string): bigint {
  return tx.outputs.filter((o) => o.address === address).reduce((s, o) => s + lovelaceOf(o), 0n);
}

export type IntentStatus = "pending" | "approved" | "rejected";

/** A payment request of the agent, as read from the chain. */
export type IntentRecord = {
  /** The intent tx hash. */
  id: string;
  to: string;
  amount: bigint;
  reason: string;
  /** POSIX ms, as the agent stated it. */
  createdAt: number;
  /** POSIX ms of the block holding the intent (0 if unknown). */
  blockTime: number;
  status: IntentStatus;
  /** The approve or reject tx, once resolved. */
  resolvedBy?: string;
  resolvedAt?: number;
};

/**
 * The agent's intents and their status, from the transactions of the agent's
 * address (intents, rejects) and of the wallet's address (approves). Only
 * authentic records count (see `isAuthenticIntent`, `isAuthenticReject`,
 * `isAuthenticWalletSpend`); an approve counts only if it pays the intent's
 * `to` at least its `amount`. The first resolution wins. Newest first.
 */
export function classifyIntents(
  ctx: IntentContext,
  agentTxs: readonly ChainTx[],
  walletTxs: readonly ChainTx[],
): IntentRecord[] {
  const intents = new Map<string, IntentRecord>();
  const resolutions: { intent: string; status: IntentStatus; tx: ChainTx }[] = [];

  for (const tx of agentTxs) {
    const message = walletMessage(tx.metadata, ctx.policyId);
    if (message?.type === "intent" && isAuthenticIntent(tx, ctx)) {
      intents.set(tx.txHash, {
        id: tx.txHash,
        to: message.to,
        amount: message.amount,
        reason: message.reason,
        createdAt: message.createdAt,
        blockTime: tx.blockTime,
        status: "pending",
      });
    } else if (message?.type === "reject" && isAuthenticReject(tx, ctx)) {
      resolutions.push({ intent: message.intent, status: "rejected", tx });
    }
  }
  for (const tx of walletTxs) {
    const message = walletMessage(tx.metadata, ctx.policyId);
    if (message?.type === "approve" && isAuthenticWalletSpend(tx, ctx, ctx.owner)) {
      resolutions.push({ intent: message.intent, status: "approved", tx });
    }
  }

  resolutions.sort((a, b) => a.tx.blockTime - b.tx.blockTime);
  for (const { intent, status, tx } of resolutions) {
    const record = intents.get(intent);
    if (record === undefined || record.status !== "pending") continue;
    if (status === "approved" && paidTo(tx, record.to) < record.amount) continue;
    record.status = status;
    record.resolvedBy = tx.txHash;
    record.resolvedAt = tx.blockTime;
  }
  return [...intents.values()].sort((a, b) => b.blockTime - a.blockTime);
}

export type HistoryKind = "agent_payment" | "approved_payment" | "deposit" | "withdrawal" | "other";

/** A transaction that moved the wallet's lovelace, as read from the chain. */
export type HistoryEntry = {
  txHash: string;
  /** POSIX ms (0 if unknown). */
  blockTime: number;
  kind: HistoryKind;
  /** Lovelace the wallet gained (positive) or paid out (negative). */
  delta: bigint;
  /**
   * Payees: outputs that are neither the wallet nor the signer's change. For
   * an approved payment, the intent's `to`; none for a deposit.
   */
  to: { address: string; lovelace: bigint }[];
  /** The agent's reason (agent payments) or the intent's (approved payments). */
  reason?: string;
  /** The intent an approved payment settles. */
  intent?: string;
};

/**
 * The wallet's history from the transactions of its address: each tx that
 * spent or created a wallet UTxO, newest first. A reason is shown only for an
 * authentic agent payment (`isAuthenticWalletSpend` with the agent) or an
 * authentic approve; `intents` gives the reasons of approved payments.
 */
export function classifyHistory(
  ctx: IntentContext,
  walletTxs: readonly ChainTx[],
  intents: readonly IntentRecord[] = [],
): HistoryEntry[] {
  const byId = new Map(intents.map((i) => [i.id, i]));
  const entries: HistoryEntry[] = [];
  for (const tx of walletTxs) {
    if (tx.validContract === false) continue;
    const atWallet = (io: ChainTxIo) => paymentCredentialOf(io.address) === ctx.policyId;
    const delta =
      tx.outputs.filter(atWallet).reduce((s, o) => s + lovelaceOf(o), 0n) -
      tx.inputs.filter(atWallet).reduce((s, i) => s + lovelaceOf(i), 0n);
    if (delta === 0n) continue;

    const message = walletMessage(tx.metadata, ctx.policyId);
    let kind: HistoryKind;
    let reason: string | undefined;
    let intent: string | undefined;
    let signer: string | undefined;
    if (message?.type === "agent_pay" && isAuthenticWalletSpend(tx, ctx, ctx.agent)) {
      kind = "agent_payment";
      reason = message.reason;
      signer = ctx.agent;
    } else if (message?.type === "approve" && isAuthenticWalletSpend(tx, ctx, ctx.owner)) {
      kind = "approved_payment";
      intent = message.intent;
      reason = byId.get(message.intent)?.reason;
      signer = ctx.owner;
    } else if (delta > 0n) {
      kind = "deposit";
    } else if (spendsWalletState(tx, ctx) && spentBy(tx, ctx.agent)) {
      kind = "agent_payment";
      signer = ctx.agent;
    } else if (spendsWalletState(tx, ctx) && spentBy(tx, ctx.owner)) {
      kind = "withdrawal";
      signer = ctx.owner;
    } else {
      kind = "other";
    }

    const approvedTo = intent !== undefined ? byId.get(intent)?.to : undefined;
    const to = kind === "deposit" ? [] : tx.outputs
      .filter((o) => !atWallet(o))
      .filter((o) => (approvedTo !== undefined ? o.address === approvedTo : true))
      .filter((o) => signer === undefined || paymentCredentialOf(o.address) !== signer)
      .map((o) => ({ address: o.address, lovelace: lovelaceOf(o) }));
    entries.push({ txHash: tx.txHash, blockTime: tx.blockTime, kind, delta, to, reason, intent });
  }
  return entries.sort((a, b) => b.blockTime - a.blockTime);
}
