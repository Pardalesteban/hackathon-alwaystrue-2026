import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { AgentWalletDeployment } from "agent-wallet-sdk";
import { type AgentWalletEnv, loadEnv } from "agent-wallet-sdk/node";

// Configuration of the MCP server, from the environment and two dotenv files
// found next to this package whatever the working directory the MCP client
// starts it in: mcp/.env.local (secrets and the deployment; gitignored) and
// the project's shared ../.env (CARDANO_NETWORK and a local devnet's
// INDEXER_URL). The chain provider is chosen as in the off-chain SDK:
// INDEXER_URL, then BLOCKFROST_PROJECT_ID, DEMETER_API_KEY, else Koios.

const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const ENV_FILES = [resolve(packageDir, ".env.local"), resolve(packageDir, "..", ".env")];

export type McpConfig = {
  env: AgentWalletEnv & { agentMnemonic: string[] };
  deployment: AgentWalletDeployment;
  /** Values never to show the model (keys, the mnemonic). */
  secrets: string[];
};

export type ConfigResult = { ok: true; config: McpConfig } | { ok: false; problems: string[] };

/** Parse AGENT_WALLET_DEPLOYMENT (the JSON line `just mcp-env` prints in off-chain/). */
export function parseDeployment(raw: string | undefined): AgentWalletDeployment | string {
  if (!raw || raw.trim() === "") {
    return "AGENT_WALLET_DEPLOYMENT is not set (run `just mcp-env` in off-chain/ and copy its lines)";
  }
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return "AGENT_WALLET_DEPLOYMENT is not valid JSON";
  }
  const d = value as Partial<AgentWalletDeployment>;
  const hex = (v: unknown, n: number) => typeof v === "string" && new RegExp(`^[0-9a-f]{${n}}$`).test(v);
  if (
    !d ||
    typeof d !== "object" ||
    !d.seed ||
    !hex(d.seed.txHash, 64) ||
    !Number.isInteger(d.seed.outputIndex) ||
    !d.settings ||
    !hex(d.settings.policyId, 56) ||
    typeof d.settings.tokenName !== "string" ||
    typeof d.settings.address !== "string" ||
    !hex(d.policyId, 56) ||
    typeof d.nftName !== "string" ||
    typeof d.address !== "string"
  ) {
    return "AGENT_WALLET_DEPLOYMENT is missing fields (seed, settings, policyId, nftName, address)";
  }
  return d as AgentWalletDeployment;
}

export function loadConfig(files: string[] = ENV_FILES): ConfigResult {
  const loaded = loadEnv(files);
  if (!loaded.ok) return { ok: false, problems: loaded.missing };
  const problems: string[] = [];
  if (!loaded.env.agentMnemonic) problems.push("AGENT_MNEMONIC is not set");
  const deployment = parseDeployment(process.env.AGENT_WALLET_DEPLOYMENT);
  if (typeof deployment === "string") problems.push(deployment);
  if (problems.length > 0 || typeof deployment === "string" || !loaded.env.agentMnemonic) {
    return { ok: false, problems };
  }
  const secrets = [
    loaded.env.agentMnemonic.join(" "),
    process.env.AGENT_MNEMONIC ?? "",
    process.env.BLOCKFROST_PROJECT_ID ?? "",
    process.env.DEMETER_API_KEY ?? "",
    process.env.KOIOS_API_KEY ?? "",
  ]
    .map((s) => s.trim())
    .filter((s) => s !== "");
  return {
    ok: true,
    config: {
      env: { ...loaded.env, agentMnemonic: loaded.env.agentMnemonic },
      deployment,
      secrets,
    },
  };
}
