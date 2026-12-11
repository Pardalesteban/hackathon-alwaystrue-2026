import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { parse as parseDotenv } from "dotenv";
import { MeshWallet, type NetworkInput, YaciProvider } from "@meshsdk/core";

import { AgentWallet, type AgentWalletDeployment } from "./agent-wallet.js";
import {
  createProvider,
  isPublicNetwork,
  NETWORK_IDS,
  type Network,
  type ProviderConfig,
  resolveNetwork,
  selectProvider,
} from "./providers.js";
import {
  chainTime,
  type ChainProvider,
  ProtocolSettings,
  type SettingsDeployment,
} from "./settings.js";

// The provider selection, construction and chain waits are browser-safe and
// live in ./providers.ts; re-exported here for existing importers.
export {
  createProvider,
  type Network,
  type ProviderConfig,
  resolveNetwork,
  waitForTx,
  waitUntil,
} from "./providers.js";

// Node-only helpers: configuration from the environment, deployment files,
// and wiring a provider + wallets. Importing this in a browser bundle would
// pull in `node:fs` (via dotenv); frontends import the package root, which
// already carries the bundled blueprint, and bring their own CIP-30 wallet.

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
  if (!isPublicNetwork(network)) {
    return { ok: false, missing: ["CARDANO_NETWORK (one of preview|preprod|mainnet)"] };
  }

  const provider = selectProvider(network, process.env);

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

/** A new 24-word mnemonic (a fresh key). Never log it. */
export function newMnemonic(): string[] {
  return MeshWallet.brew() as string[];
}

/** The base address of a mnemonic's first account on `networkId`; offline. */
export async function mnemonicAddress(mnemonic: string[], networkId: 0 | 1): Promise<string> {
  const wallet = new MeshWallet({ networkId, key: { type: "mnemonic", words: mnemonic } });
  await wallet.init();
  return wallet.getChangeAddress();
}

/**
 * Whether the configured provider answers: reads the chain's latest block
 * time. Returns it (POSIX ms), or throws the provider's error.
 */
export async function checkProvider(config: ProviderConfig): Promise<number> {
  return chainTime(createProvider(config));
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
