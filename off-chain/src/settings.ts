import {
  type BuiltTx,
  type Data,
  deserializeAddress,
  deserializeDatum,
  type IFetcher,
  type ISubmitter,
  mConStr0,
  mConStr1,
  networkConfig,
  type NetworkInput,
  resolveScriptHash,
  toMeshUtxo,
  TxBuilder,
  type TxWallet,
  type UTxO,
} from "@meshsdk/core";
import {
  applyParts,
  launchParts,
  proposalTiming,
  proposeParts,
  SETTINGS_TOKEN_NAME,
  type SettingsDatum,
  type SettingsParams,
  settingsScriptAddress,
  settingsTypedScript,
} from "@contracts-library/meshjs";

// Version note: @contracts-library/meshjs (package.json) ships the Settings
// validator that the on-chain code reads through contracts-library-aiken
// (../on-chain/aiken.toml). Bump the two together.
//
// The protocol's Settings instance, driven through @contracts-library/meshjs
// (beta). It holds one value, `{ pause_protocol: Bool }`, that the agent
// wallet's `AgentSpend` reads as a global kill switch for agents. Changing it
// takes two transactions: `propose` writes the new value as pending, and
// `apply` makes it current once `applyDelay` ms have passed since the
// proposal's validity window closed. The library gives each transaction as
// Mesh `TxBuilder` parts; this module builds them.
//
// No Node-only dependencies: safe in a browser bundle.

/**
 * Where the SDK reads the chain and sends transactions. Every Mesh provider
 * (BlockfrostProvider, YaciProvider, KoiosProvider, ...) is both. Give a
 * MeshWallet the same provider object: its UTxO reads are cached for 10 s, and
 * a submit clears that cache.
 */
export type ChainProvider = IFetcher & ISubmitter;

/**
 * The Settings instance a wallet is bound to: the settings NFT (policy id +
 * hex token name) and the address of the UTxO holding it. See
 * `settingsRefFor`.
 */
export type SettingsRef = {
  policyId: string;
  tokenName: string;
  address: string;
};

/** The UTxO holding the settings NFT, or undefined if it isn't on chain. */
export async function findSettingsUtxo(
  fetcher: IFetcher,
  settings: SettingsRef,
): Promise<UTxO | undefined> {
  const utxos = await fetcher.fetchAddressUTxOs(
    settings.address,
    settings.policyId + settings.tokenName,
  );
  return utxos.find((u) => u.output.plutusData !== undefined);
}

/**
 * How long a propose transaction stays valid. It must outlast block production
 * (about 20 s on public networks) plus submission; apply waits for it to end.
 */
export const PROPOSE_TTL_MS = 180_000;

/**
 * The chain's "now": the latest block's time (POSIX ms). Validity ranges built
 * from it never start ahead of the slot the node checks them against, as the
 * local clock can while the next block is pending. Reads the
 * Blockfrost-compatible `blocks/latest` (Blockfrost, Demeter, Yaci) and falls
 * back to Koios' `tip`.
 */
export async function chainTime(fetcher: IFetcher): Promise<number> {
  let blockError: unknown;
  try {
    const block = await fetcher.get("blocks/latest");
    const time = Number(block?.time);
    if (Number.isFinite(time) && time > 0) return time * 1000;
  } catch (error) {
    // not a Blockfrost-compatible API, or a transient failure
    blockError = error;
  }
  let tip: unknown;
  try {
    tip = await fetcher.get("tip");
  } catch (error) {
    // Not Koios either: report the Blockfrost-style failure, which is the
    // meaningful one for Blockfrost, Demeter and Yaci.
    throw blockError ?? error;
  }
  const time = Number((Array.isArray(tip) ? tip[0] : (tip as { block_time?: unknown }))?.block_time);
  if (!Number.isFinite(time) || time <= 0) {
    throw new Error("The provider returned no latest block time");
  }
  return time * 1000;
}

/**
 * Everything needed to re-derive a Settings instance: its one-shot seed UTxO,
 * the key that may propose and apply changes, and the apply delay. Persist it
 * (see `saveDeployment` in ./node.ts); agent wallets are bound to it.
 */
export type SettingsDeployment = {
  seedUtxo: { txHash: string; outputIndex: number };
  /** Payment key hash allowed to propose and apply changes. */
  authKeyHash: string;
  /** Minimum ms between a proposal's validity window and its apply. */
  applyDelay: number;
};

/** The current value and any pending proposal. */
export type SettingsState = {
  paused: boolean;
  pending: { paused: boolean; applyAfter: number } | null;
};

/** The contracts-library parameters of a deployment. */
export function settingsParams(deployment: SettingsDeployment): SettingsParams {
  const auth = { kind: "key", hash: deployment.authKeyHash } as const;
  return {
    seedUtxo: deployment.seedUtxo,
    proposeAuth: auth,
    applyAuth: auth,
    applyDelay: deployment.applyDelay,
    settingsTokenName: SETTINGS_TOKEN_NAME,
  };
}

/**
 * The parameterised settings script. The typed variant only accepts values
 * shaped `Constr(0, [_])`, which `ProtocolSettings` is.
 */
export function settingsScriptFor(deployment: SettingsDeployment) {
  return settingsTypedScript(settingsParams(deployment));
}

/** The settings NFT and address the agent wallet's `AgentSpend` reads. */
export function settingsRefFor(
  deployment: SettingsDeployment,
  networkId: number,
): SettingsRef {
  const script = settingsScriptFor(deployment);
  return {
    policyId: resolveScriptHash(script.code, script.version),
    tokenName: SETTINGS_TOKEN_NAME,
    address: settingsScriptAddress(script, networkId),
  };
}

/**
 * `ProtocolSettings { pause_protocol }` as Plutus data: `Constr 0 [Bool]`,
 * where `False` is `Constr 0 []` and `True` is `Constr 1 []`.
 */
export function protocolSettingsData(paused: boolean): Data {
  return mConStr0([paused ? mConStr1([]) : mConStr0([])]);
}

type PlutusJson = {
  constructor?: number | bigint;
  fields?: PlutusJson[];
  int?: number | bigint;
};

/**
 * A Plutus constructor index, or null for any other value. Every JS object
 * inherits a `constructor` property, so check its type, not its presence.
 */
function constrIndex(value: PlutusJson | undefined): number | null {
  const index = value?.constructor;
  return typeof index === "number" || typeof index === "bigint" ? Number(index) : null;
}

function decodePaused(value: PlutusJson | undefined): boolean {
  const flag = constrIndex(value?.fields?.[0]);
  if (constrIndex(value) !== 0 || (flag !== 0 && flag !== 1)) {
    throw new Error("Settings value is not a ProtocolSettings record");
  }
  return flag === 1;
}

/** Plutus `Option`: `Constr 0 [x]` is Some(x), `Constr 1 []` is None. */
function decodeOption(value: PlutusJson | undefined): PlutusJson | null {
  return constrIndex(value) === 0 ? (value?.fields?.[0] ?? null) : null;
}

/** Decode the Settings UTxO's inline datum. */
export function decodeSettings(datumCbor: string): {
  state: SettingsState;
  datum: SettingsDatum;
} {
  const json = deserializeDatum<PlutusJson>(datumCbor);
  const [current, next, nextApply] = json.fields ?? [];
  const paused = decodePaused(current);
  const nextValue = decodeOption(next);
  const nextApplyValue = decodeOption(nextApply);
  const pending =
    nextValue && nextApplyValue?.int !== undefined
      ? { paused: decodePaused(nextValue), applyAfter: Number(nextApplyValue.int) }
      : null;
  return {
    state: { paused, pending },
    datum: {
      current: protocolSettingsData(paused),
      next: pending ? protocolSettingsData(pending.paused) : null,
      nextApply: pending ? pending.applyAfter : null,
    },
  };
}

/** The payment key hash behind a change address. */
function paymentKeyHash(address: string): string {
  const { pubKeyHash } = deserializeAddress(address);
  if (!pubKeyHash) throw new Error("The wallet's change address has no payment key");
  return pubKeyHash;
}

export type SettingsInput = {
  /**
   * Reads chain state (UTxOs, protocol parameters, cost models) and submits.
   * Give the wallet the same provider object (see `ChainProvider`).
   */
  provider: ChainProvider;
  /** The wallet that pays, signs, and holds the key that may change Settings. */
  wallet: TxWallet;
  /**
   * "preview", "preprod", "mainnet", or a devnet's `customNetwork(...)` (see
   * `resolveNetwork` in ./node.ts). Its slot clock turns the propose/apply
   * validity ranges into slots, and the local evaluator runs the scripts on it.
   */
  network: NetworkInput;
};

/**
 * Build the transaction that launches a new Settings instance owned by the
 * wallet's key: it spends a wallet UTxO as the one-shot seed, mints the settings
 * NFT and locks it with `{ pause_protocol: paused }`. Returns the built, UNSIGNED
 * transaction (`await built.sign()` then `await built.submit()`) and the
 * deployment to persist once it is submitted.
 */
export async function launchSettings(
  input: SettingsInput & { applyDelay?: number; paused?: boolean },
): Promise<{ built: BuiltTx; deployment: SettingsDeployment }> {
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const { utxos, changeAddress } = await builder.readPayer(input.wallet);
  const seed = utxos[0];
  if (seed === undefined) throw new Error("No UTxOs found in wallet");

  const authKeyHash = paymentKeyHash(changeAddress);
  const deployment: SettingsDeployment = {
    seedUtxo: { txHash: seed.txHash, outputIndex: seed.outputIndex },
    authKeyHash,
    applyDelay: input.applyDelay ?? 0,
  };

  const parts = launchParts({
    script: settingsScriptFor(deployment),
    seedUtxo: toMeshUtxo(seed),
    datum: {
      current: protocolSettingsData(input.paused ?? false),
      next: null,
      nextApply: null,
    },
    applyAuth: { kind: "key", hash: authKeyHash },
    networkId: networkConfig(input.network).networkId === 1 ? 1 : 0,
  });
  const built = await builder.build(parts, { payer: input.wallet });
  return { built, deployment };
}

/** How long propose and apply look for a Settings UTxO that was just replaced. */
export const SETTINGS_REINDEX_WAIT_MS = 30_000;

/** A launched Settings instance: read it, propose a change, apply it. */
export class ProtocolSettings {
  readonly ref: SettingsRef;
  private readonly input: SettingsInput;
  private readonly deployment: SettingsDeployment;
  private readonly builder: TxBuilder;

  constructor(input: SettingsInput & { deployment: SettingsDeployment }) {
    this.input = input;
    this.deployment = input.deployment;
    this.ref = settingsRefFor(input.deployment, networkConfig(input.network).networkId);
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
  }

  /**
   * The Settings UTxO and its decoded datum. With `waitMs`, a missing UTxO is
   * looked for again until then: right after a propose or apply spends it, an
   * indexer can list the address before it has indexed the new output.
   */
  async fetch(
    waitMs = 0,
  ): Promise<{ utxo: UTxO; state: SettingsState; datum: SettingsDatum }> {
    const deadline = Date.now() + waitMs;
    let utxo = await findSettingsUtxo(this.input.provider, this.ref);
    while (utxo === undefined && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 2000));
      utxo = await findSettingsUtxo(this.input.provider, this.ref);
    }
    if (utxo === undefined) {
      throw new Error(
        `Settings UTxO not found at ${this.ref.address}. ` +
          "Launch it first (`just settings-init`).",
      );
    }
    return { utxo, ...decodeSettings(utxo.output.plutusData!) };
  }

  /** The current value and any pending proposal. */
  async read(): Promise<SettingsState> {
    return (await this.fetch()).state;
  }

  /**
   * Build the transaction that proposes `{ pause_protocol: paused }`, valid
   * from `now` (default: the chain's) for `ttlMs` (default `PROPOSE_TTL_MS`;
   * a local devnet with fast blocks can use less). Returns the built, UNSIGNED
   * transaction and the earliest time (POSIX ms) it can be applied.
   */
  async proposePaused(
    paused: boolean,
    now?: number,
    ttlMs: number = PROPOSE_TTL_MS,
  ): Promise<{ built: BuiltTx; applyAfter: number }> {
    const validFrom = now ?? (await chainTime(this.input.provider));
    const { utxo, datum } = await this.fetch(SETTINGS_REINDEX_WAIT_MS);
    const timing = {
      validFrom,
      applyDelay: this.deployment.applyDelay,
      ttlMs,
    };
    const parts = proposeParts({
      ...timing,
      script: settingsScriptFor(this.deployment),
      settingsUtxo: utxo,
      datum,
      newValue: protocolSettingsData(paused),
      proposeAuth: { kind: "key", hash: this.deployment.authKeyHash },
    });
    const built = await this.builder.build(parts, { payer: this.input.wallet });
    return { built, applyAfter: proposalTiming(timing).nextApply };
  }

  /**
   * Build the transaction that makes the pending proposal current, valid from
   * `now` (default: the chain's). Fails if there is none, or if that time has
   * not reached its `applyAfter`. Returns the built, UNSIGNED transaction.
   */
  async apply(now?: number): Promise<BuiltTx> {
    const validFrom = now ?? (await chainTime(this.input.provider));
    const { utxo, datum } = await this.fetch(SETTINGS_REINDEX_WAIT_MS);
    const parts = applyParts({
      script: settingsScriptFor(this.deployment),
      settingsUtxo: utxo,
      datum,
      validFrom,
      applyAuth: { kind: "key", hash: this.deployment.authKeyHash },
    });
    return this.builder.build(parts, { payer: this.input.wallet });
  }
}
