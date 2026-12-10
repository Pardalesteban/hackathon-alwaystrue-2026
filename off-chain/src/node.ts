import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { parse as parseDotenv } from "dotenv";
import {
  BlockfrostProvider,
  customNetwork,
  KoiosProvider,
  MeshWallet,
  type NetworkInput,
  YaciProvider,
} from "@meshsdk/core";

import { AgentWallet, type AgentWalletDeployment } from "./agent-wallet.js";
import {
  chainTime,
  type ChainProvider,
  ProtocolSettings,
  type SettingsDeployment,
} from "./settings.js";

// Node-only helpers: configuration from the environment, deployment files,
// and wiring a provider + wallets. Importing this in a browser bundle would
// pull in `node:fs` (via dotenv); frontends import the package root, which
// already carries the bundled blueprint, and bring their own CIP-30 wallet.

const NETWORK_IDS = { preview: 0, preprod: 0, mainnet: 1 } as const;
export type Network = keyof typeof NETWORK_IDS;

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

export type AgentWalletEnv = {
  network: Network;
  networkId: 0 | 1;
  /** "devnet" on a local devnet, else the network name: names deployment files. */
  deploymentName: string;
  provider: ProviderConfig;
  /** OWNER_MNEMONIC (or MNEMONIC), when set. */
  ownerMnemonic?: string[];
  /** AGENT_MNEMONIC, when set. */
  agentMnemonic?: string[];
};

export type EnvResult = { ok: true; env: AgentWalletEnv } | { ok: false; missing: string[] };

const words = (raw: string | undefined) => {
  const trimmed = (raw ?? "").trim();
  return trimmed ? trimmed.split(/\s+/) : undefined;
};

/**
 * Load dotenv files into `process.env`: a key is taken from the first file
 * that gives it a non-empty value, and never replaces a non-empty value
 * already in the environment. Blank keys (as in .env.example) never mask a
 * value from a later file.
 */
export function loadEnvFiles(envFiles: string[]): void {
  for (const path of envFiles) {
    if (!existsSync(path)) continue;
    const parsed = parseDotenv(readFileSync(path));
    for (const [key, value] of Object.entries(parsed)) {
      if (value.trim() !== "" && (process.env[key] ?? "").trim() === "") process.env[key] = value;
    }
  }
}

/**
 * Load configuration from the environment and the dotenv files: the
 * gitignored `.env.local` (secrets, and CARDANO_NETWORK to target another
 * network) first, then the shared `../.env` (CARDANO_NETWORK and the local
 * devnet connection). CARDANO_NETWORK is preview | preprod | mainnet (default
 * preview). Mnemonics are optional here: commands that sign check for the one
 * they need.
 */
export function loadEnv(envFiles = [".env.local", ".env", "../.env"]): EnvResult {
  loadEnvFiles(envFiles);
  const network = (process.env.CARDANO_NETWORK ?? "preview").trim() as Network;
  if (!(network in NETWORK_IDS)) {
    return { ok: false, missing: ["CARDANO_NETWORK (one of preview|preprod|mainnet)"] };
  }

  const env = (key: string) => (process.env[key] ?? "").trim();
  let provider: ProviderConfig;
  if (env("INDEXER_URL")) {
    provider = { kind: "yaci", url: env("INDEXER_URL"), adminUrl: env("YACI_ADMIN_URL") || undefined };
  } else if (env("BLOCKFROST_PROJECT_ID")) {
    provider = { kind: "blockfrost", projectId: env("BLOCKFROST_PROJECT_ID") };
  } else if (env("DEMETER_API_KEY")) {
    provider = { kind: "demeter", url: demeterUrl(network, env("DEMETER_API_KEY")) };
  } else {
    provider = { kind: "koios", network, apiKey: env("KOIOS_API_KEY") || undefined };
  }

  return {
    ok: true,
    env: {
      network,
      networkId: NETWORK_IDS[network],
      deploymentName: provider.kind === "yaci" ? "devnet" : network,
      provider,
      ownerMnemonic: words(process.env.OWNER_MNEMONIC) ?? words(process.env.MNEMONIC),
      agentMnemonic: words(process.env.AGENT_MNEMONIC),
    },
  };
}

/** Construct the chain provider described by the resolved environment. */
export function createProvider(config: ProviderConfig): ChainProvider {
  switch (config.kind) {
    case "yaci":
      return config.adminUrl
        ? new YaciProvider(config.url, config.adminUrl)
        : new YaciProvider(config.url);
    case "blockfrost":
      // The project id's prefix (preprod..., preview..., mainnet...) selects the network.
      return new BlockfrostProvider(config.projectId);
    case "demeter":
      // A URL (not a project id) selects Mesh's custom-endpoint mode.
      return new BlockfrostProvider(config.url);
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
  env: Pick<AgentWalletEnv, "network" | "provider">,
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
// Deployment files
// ---------------------------------------------------------------------------

/**
 * What the CLI persists per network, in `deployments/<name>.json` (name:
 * "devnet" on a local devnet, else CARDANO_NETWORK): the Settings instance and
 * the Agent Wallet bound to it. Public chain data only (seed UTxOs, key
 * hashes, script hashes, addresses), so the preprod file can be committed;
 * the devnet one is gitignored, since a devnet restarts from a new genesis.
 */
export type DeploymentFile = {
  network: string;
  settings?: SettingsDeployment;
  wallet?: AgentWalletDeployment;
};

export const DEPLOYMENTS_DIR = "deployments";

export const deploymentPath = (name: string) => `${DEPLOYMENTS_DIR}/${name}.json`;

export function loadDeployment(name: string, path = deploymentPath(name)): DeploymentFile {
  if (!existsSync(path)) return { network: name };
  return JSON.parse(readFileSync(path, "utf-8")) as DeploymentFile;
}

export function saveDeployment(deployment: DeploymentFile, path = deploymentPath(deployment.network)): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(deployment, null, 2)}\n`);
}

// ---------------------------------------------------------------------------
// Wallets
// ---------------------------------------------------------------------------

/** A mnemonic-backed MeshWallet on `provider`, initialized. */
export async function walletFromMnemonic(
  mnemonic: string[],
  networkId: 0 | 1,
  provider: ChainProvider,
): Promise<MeshWallet> {
  // The wallets and the SDK share one provider object on purpose: MeshWallet
  // reads its UTxOs through the provider's shared cache (kept for 10 s), and a
  // submit clears it, so the next build sees spent UTxOs as gone.
  const wallet = new MeshWallet({
    networkId,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: mnemonic },
  });
  await wallet.init();
  return wallet;
}

/** Everything a command needs: provider, network, and the signer it asked for. */
export async function connect(
  env: AgentWalletEnv,
  role: "owner" | "agent",
): Promise<{ provider: ChainProvider; network: NetworkInput; wallet: MeshWallet }> {
  const mnemonic = role === "owner" ? env.ownerMnemonic : env.agentMnemonic;
  if (!mnemonic) {
    throw new Error(
      role === "owner"
        ? "OWNER_MNEMONIC is not set (see .env.example)."
        : "AGENT_MNEMONIC is not set (see .env.example).",
    );
  }
  const provider = createProvider(env.provider);
  const network = await resolveNetwork(env, provider);
  const wallet = await walletFromMnemonic(mnemonic, env.networkId, provider);
  return { provider, network, wallet };
}

/** The Settings instance and Agent Wallet of a deployment file, for one signer. */
export function openDeployment(
  deployment: DeploymentFile,
  input: { provider: ChainProvider; network: NetworkInput; wallet: MeshWallet },
): { settings?: ProtocolSettings; agentWallet?: AgentWallet } {
  return {
    settings: deployment.settings
      ? new ProtocolSettings({ ...input, deployment: deployment.settings })
      : undefined,
    agentWallet: deployment.wallet
      ? new AgentWallet({ ...input, deployment: deployment.wallet })
      : undefined,
  };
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

/**
 * On a local Yaci devnet, fund an address from the built-in faucet. No-op
 * elsewhere (use pre-funded wallets there). `ada` is in ADA, not lovelace.
 */
export async function topupOnDevnet(
  provider: ChainProvider,
  address: string,
  ada: string,
): Promise<boolean> {
  if (provider instanceof YaciProvider) {
    await provider.addressTopup(address, ada);
    return true;
  }
  return false;
}
