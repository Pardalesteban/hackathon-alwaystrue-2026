import {
  BlockfrostProvider,
  customNetwork,
  KoiosProvider,
  type NetworkInput,
  type UTxO,
  YaciProvider,
} from "@meshsdk/core";

import { chainTime, type ChainProvider } from "./settings.js";

// How this project reaches the chain: which provider to use (first match
// wins), constructing it, the network to build for, and waiting for the chain.
// No Node-only dependencies: safe in a browser bundle. ./node.ts reads the
// configuration from the environment and dotenv files and re-exports these.

export const NETWORK_IDS = { preview: 0, preprod: 0, mainnet: 1 } as const;
export type Network = keyof typeof NETWORK_IDS;

/** Whether `name` is a public network this project targets. */
export function isPublicNetwork(name: string): name is Network {
  return Object.prototype.hasOwnProperty.call(NETWORK_IDS, name);
}

// Demeter's Blockfrost-compatible API, authenticated by the key in the hostname.
const demeterUrl = (network: Network, apiKey: string) =>
  `https://${apiKey}.cardano-${network}.blockfrost-m1.demeter.run/api/v0`;

/**
 * How this project reaches the chain, first match wins:
 *
 *   1. INDEXER_URL (from the shared ../.env, written by a local devnet such
 *      as Yaci DevKit) → YaciProvider; its faucet (YACI_ADMIN_URL) can fund
 *      wallets.
 *   2. BLOCKFROST_PROJECT_ID → Blockfrost.
 *   3. DEMETER_API_KEY → Demeter's Blockfrost-compatible API.
 *   4. Koios, which needs no key (KOIOS_API_KEY is used when set).
 */
export type ProviderConfig =
  | { kind: "yaci"; url: string; adminUrl?: string }
  | { kind: "blockfrost"; projectId: string }
  | { kind: "demeter"; url: string }
  | { kind: "koios"; network: Network; apiKey?: string };

/** The provider keys `selectProvider` reads; blank or missing means unset. */
export type ProviderVars = {
  INDEXER_URL?: string;
  YACI_ADMIN_URL?: string;
  BLOCKFROST_PROJECT_ID?: string;
  DEMETER_API_KEY?: string;
  KOIOS_API_KEY?: string;
};

/** The provider the given keys select (see `ProviderConfig` for the order). Pure. */
export function selectProvider(network: Network, vars: ProviderVars): ProviderConfig {
  const get = (key: keyof ProviderVars) => (vars[key] ?? "").trim();
  if (get("INDEXER_URL")) {
    return { kind: "yaci", url: get("INDEXER_URL"), adminUrl: get("YACI_ADMIN_URL") || undefined };
  }
  if (get("BLOCKFROST_PROJECT_ID")) {
    return { kind: "blockfrost", projectId: get("BLOCKFROST_PROJECT_ID") };
  }
  if (get("DEMETER_API_KEY")) {
    return { kind: "demeter", url: demeterUrl(network, get("DEMETER_API_KEY")) };
  }
  return { kind: "koios", network, apiKey: get("KOIOS_API_KEY") || undefined };
}

type HttpResponse = { status: number; data: unknown };
type HttpError = { response?: { status?: number } };

/** Whether a failed request is worth retrying (rate limit, server, network). */
export function retryableStatus(status: number | undefined): boolean {
  return status === undefined || status === 429 || status >= 500;
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Mesh's BlockfrostProvider answers an empty list when listing an address's
 * UTxOs fails for any reason (a rate limit, a 5xx, the network), so a wallet
 * that exists looks gone. Here only a 404 (an address with no UTxOs) means
 * empty; a rate limit, server or network error is retried twice, then thrown.
 */
export class StrictBlockfrostProvider extends BlockfrostProvider {
  /** Delays before each retry, in ms (tests shorten them). */
  retryDelaysMs: number[] = [600, 1500];

  override async fetchAddressUTxOs(address: string, asset?: string): Promise<UTxO[]> {
    const self = this as unknown as {
      _axiosInstance: { get(url: string): Promise<HttpResponse> };
      toUTxO(utxo: unknown, txHash: string): Promise<UTxO>;
    };
    const url = `addresses/${address}/utxos${asset ? `/${asset}` : ""}`;
    const utxos: UTxO[] = [];
    for (let page = 1; ; page++) {
      let res: HttpResponse | null = null;
      for (let attempt = 0; res === null; attempt++) {
        try {
          res = await self._axiosInstance.get(`${url}?page=${page}`);
        } catch (error) {
          const status = (error as HttpError).response?.status;
          if (status === 404) return utxos;
          if (!retryableStatus(status) || attempt >= this.retryDelaysMs.length) {
            throw new Error(
              `Could not list the UTxOs of ${address} (${status ? `HTTP ${status}` : (error as Error).message}).`,
            );
          }
          await pause(this.retryDelaysMs[attempt]!);
        }
      }
      if (res.status !== 200 && res.status !== 202) {
        throw new Error(`Could not list the UTxOs of ${address} (HTTP ${res.status}).`);
      }
      const data = res.data as { tx_hash: string }[];
      if (!Array.isArray(data) || data.length === 0) return utxos;
      utxos.push(...(await Promise.all(data.map((u) => self.toUTxO(u, u.tx_hash)))));
    }
  }
}

/** Construct the chain provider described by the configuration. */
export function createProvider(config: ProviderConfig): ChainProvider {
  switch (config.kind) {
    case "yaci":
      return config.adminUrl
        ? new YaciProvider(config.url, config.adminUrl)
        : new YaciProvider(config.url);
    case "blockfrost":
      // The project id's prefix (preprod..., preview..., mainnet...) selects the network.
      return new StrictBlockfrostProvider(config.projectId);
    case "demeter":
      // A URL (not a project id) selects Mesh's custom-endpoint mode.
      return new StrictBlockfrostProvider(config.url);
    case "koios": {
      const name = config.network === "mainnet" ? "api" : config.network;
      // Without a key, pass none: the URL form would send an empty bearer token.
      return config.apiKey
        ? new KoiosProvider(name, config.apiKey)
        : new (KoiosProvider as unknown as new (network: string) => KoiosProvider)(name);
    }
  }
}

/**
 * The network to build for. A public network is known by name. A local devnet
 * is a `customNetwork` with its own slot clock (it restarts with a new
 * genesis): slot and epoch length from the indexer's `/genesis` when served
 * (else 1 s slots), start from the latest block's time and slot.
 */
export async function resolveNetwork(
  env: { network: Network; provider: ProviderConfig },
  provider: ChainProvider,
): Promise<NetworkInput> {
  if (env.provider.kind !== "yaci") return env.network;

  let slotLengthMs = 1000;
  let epochLength = 432000;
  let magic: number | undefined;
  try {
    const genesis = await provider.get("genesis");
    if (Number(genesis?.slot_length) > 0) slotLengthMs = Number(genesis.slot_length) * 1000;
    if (Number(genesis?.epoch_length) > 0) epochLength = Number(genesis.epoch_length);
    if (Number.isSafeInteger(genesis?.network_magic)) magic = genesis.network_magic;
  } catch {
    // No genesis endpoint (Yaci Store): keep the devnet default of 1 s slots.
  }
  const block = await provider.get("blocks/latest");
  const slot = Number(block?.slot);
  const time = Number(block?.time);
  if (!Number.isFinite(slot) || !Number.isFinite(time)) {
    throw new Error("The devnet returned no latest block to derive its slot timing");
  }
  return customNetwork({
    name: "devnet",
    magic,
    systemStart: time * 1000 - slot * slotLengthMs,
    slotLengthMs,
    epochLength,
  });
}

// ---------------------------------------------------------------------------
// Waiting for the chain
// ---------------------------------------------------------------------------

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Wait until a submitted tx is on chain (its outputs are queryable). Indexers
 * return 404 for a not-yet-included tx, so errors are retried. With `address`,
 * also wait until that address lists the tx's outputs: a public indexer can
 * serve a tx before its address index catches up.
 */
export async function waitForTx(
  provider: ChainProvider,
  txHash: string,
  address?: string,
  timeoutMs = 180_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (
        (await provider.fetchUTxOs(txHash)).length > 0 &&
        (address === undefined ||
          (await provider.fetchAddressUTxOs(address)).some((u) => u.input.txHash === txHash))
      )
        return;
    } catch {
      // not indexed yet
    }
    await wait(2000);
  }
  throw new Error(`tx ${txHash} was not confirmed in time`);
}

/**
 * Wait until the chain (its latest block) reaches `time` (POSIX ms), so a
 * validity range starting there is accepted.
 */
export async function waitUntil(
  provider: ChainProvider,
  time: number,
  timeoutMs = 600_000,
): Promise<void> {
  const ms = time - Date.now();
  if (ms > 0) await wait(ms);
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      if ((await chainTime(provider)) >= time) return;
    } catch (error) {
      // A transient provider failure: retry until the deadline.
      if (Date.now() > deadline) throw error;
    }
    if (Date.now() > deadline) throw new Error("the chain did not advance in time");
    await wait(2000);
  }
}
