import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { isPublicNetwork, knownSettings, type SettingsDeployment } from "agent-wallet-sdk";
import { type AgentWalletEnv, loadEnv, loadEnvFiles, newMnemonic } from "agent-wallet-sdk/node";

import { type AgentKey, resolveAgentKey } from "./agent-key.js";
import { readWalletChoice, selectWallet, type WalletChoice, type WalletSelection } from "./wallet-choice.js";

export { parseDeployment } from "./deployment.js";

// Configuration of the MCP server. Nothing has to be configured by hand:
//
// - the network and the chain provider come from the environment, then
//   mcp/.env.local, then the project's shared ../.env (CARDANO_NETWORK,
//   BLOCKFROST_PROJECT_ID or DEMETER_API_KEY, and a local devnet's
//   INDEXER_URL); the network defaults to the selected wallet's, else preprod;
//   the provider follows the SDK (INDEXER_URL, Blockfrost, Demeter, else Koios);
// - the agent's key: AGENT_MNEMONIC, else mcp/.agent-key, else a new one
//   generated into that file (see ./agent-key.ts);
// - the Agent Wallet: AGENT_WALLET_DEPLOYMENT, else AGENT_WALLET_ID, else
//   mcp/.agent-wallet.json (see ./wallet-choice.ts), with the Settings
//   bundled in the SDK.
//
// On a serverless host (Vercel, or AGENT_WALLET_SERVERLESS=1) nothing can be
// saved: the key must come from AGENT_MNEMONIC (a generated one would be lost
// with the instance, and with it the agent's funds) and the wallet from
// AGENT_WALLET_ID or AGENT_WALLET_DEPLOYMENT.
//
// The files are found next to this package whatever the working directory the
// MCP client starts it in. AGENT_WALLET_MCP_HOME moves mcp/.env.local,
// .agent-key and .agent-wallet.json to another directory (e.g. a second agent).

export const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** The network when nothing sets it (the one the bundled Settings serve). */
export const DEFAULT_NETWORK = "preprod";

export type McpPaths = {
  home: string;
  envLocal: string;
  rootEnv: string;
  keyFile: string;
  choiceFile: string;
};

export function mcpPaths(home = process.env.AGENT_WALLET_MCP_HOME?.trim() || PACKAGE_DIR): McpPaths {
  return {
    home,
    envLocal: resolve(home, ".env.local"),
    rootEnv: resolve(PACKAGE_DIR, "..", ".env"),
    keyFile: resolve(home, ".agent-key"),
    choiceFile: resolve(home, ".agent-wallet.json"),
  };
}

/** True on a host without a persistent, writable disk. */
export function isServerless(env: NodeJS.ProcessEnv = process.env): boolean {
  const flag = (env.AGENT_WALLET_SERVERLESS ?? "").trim().toLowerCase();
  if (flag === "1" || flag === "true") return true;
  if (flag === "0" || flag === "false") return false;
  return (env.VERCEL ?? "").trim() !== "";
}

export const SERVERLESS_NEEDS_MNEMONIC =
  "This server runs on a serverless host, where a generated agent key would be lost: set " +
  "AGENT_MNEMONIC in the host's environment (see mcp/README.md).";

export type McpConfig = {
  env: AgentWalletEnv & { agentMnemonic: string[] };
  key: Omit<AgentKey, "words">;
  wallet: WalletSelection;
  /** The bundled protocol Settings of this network, if any. */
  settings: SettingsDeployment | null;
  paths: McpPaths;
  /** No persistent disk: nothing is saved (see isServerless). */
  serverless: boolean;
  /** Values never to show anyone (the mnemonic, provider keys). */
  secrets: string[];
};

export type ConfigResult = { ok: true; config: McpConfig } | { ok: false; problems: string[] };

export function loadConfig(
  options: { paths?: McpPaths; generate?: () => string[]; serverless?: boolean } = {},
): ConfigResult {
  const paths = options.paths ?? mcpPaths();
  const serverless = options.serverless ?? isServerless();
  const files = [paths.envLocal, paths.rootEnv];
  loadEnvFiles(files);

  let choice: WalletChoice | null | Error;
  try {
    choice = readWalletChoice(paths.choiceFile);
  } catch (error) {
    choice = error as Error;
  }
  if ((process.env.CARDANO_NETWORK ?? "").trim() === "") {
    const chosen = choice instanceof Error ? undefined : choice?.network;
    process.env.CARDANO_NETWORK = chosen && isPublicNetwork(chosen) ? chosen : DEFAULT_NETWORK;
  }
  const loaded = loadEnv(files);
  if (!loaded.ok) return { ok: false, problems: loaded.missing };

  let key: AgentKey;
  try {
    key = resolveAgentKey({
      envMnemonic: process.env.AGENT_MNEMONIC,
      file: paths.keyFile,
      generate: serverless
        ? () => {
            throw new Error(SERVERLESS_NEEDS_MNEMONIC);
          }
        : (options.generate ?? newMnemonic),
    });
  } catch (error) {
    return { ok: false, problems: [(error as Error).message] };
  }

  const env = loaded.env;
  const settings = env.provider.kind === "yaci" ? null : knownSettings(env.network);
  const wallet = selectWallet({
    envDeployment: process.env.AGENT_WALLET_DEPLOYMENT,
    envId: process.env.AGENT_WALLET_ID,
    choice,
    network: env.deploymentName,
    networkId: env.networkId,
    settings,
  });
  const secrets = [
    key.words.join(" "),
    process.env.AGENT_MNEMONIC ?? "",
    process.env.BLOCKFROST_PROJECT_ID ?? "",
    process.env.DEMETER_API_KEY ?? "",
    process.env.KOIOS_API_KEY ?? "",
    process.env.MCP_AUTH_TOKEN ?? "",
  ]
    .map((s) => s.trim())
    .filter((s) => s !== "");
  const { words, ...keyInfo } = key;
  return {
    ok: true,
    config: { env: { ...env, agentMnemonic: words }, key: keyInfo, wallet, settings, paths, serverless, secrets },
  };
}
