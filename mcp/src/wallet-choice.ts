import { readFileSync, writeFileSync } from "node:fs";

import {
  type AgentWalletDeployment,
  formatWalletId,
  parseWalletId,
  type SettingsDeployment,
  settingsRefFor,
  walletDeployment,
} from "agent-wallet-sdk";

import { parseDeployment } from "./deployment.js";

// Which Agent Wallet this MCP server spends from:
//
//   1. AGENT_WALLET_DEPLOYMENT (process environment, then mcp/.env.local):
//      the full deployment JSON, an override;
//   2. AGENT_WALLET_ID (same places): the wallet's id, for hosts without a
//      writable disk (a serverless deploy), where use_wallet cannot save;
//   3. mcp/.agent-wallet.json ({ network, id }; gitignored): the wallet chosen
//      by its id (`just use-wallet <id>` or the `use_wallet` tool). The
//      deployment is derived from the id and the protocol Settings bundled in
//      the SDK (`knownSettings`).
//
// Either way the server checks on chain, before spending, that the wallet's
// agent is this server's key.

export type WalletChoice = { network: string; id: string };

export type WalletSelection =
  | { source: "env" | "file"; id: string; deployment: AgentWalletDeployment }
  | { source: "env" | "file" | "none"; problem: string };

export const NO_WALLET_SELECTED =
  "No Agent Wallet is selected. Ask your owner for the wallet's id (<tx hash>#<index>, shown " +
  "in the Agent Wallet web app) and call use_wallet with it (or run `just use-wallet <id>`). " +
  "The owner must first set your agent address (see get_agent_address) as the wallet's agent " +
  "in the web app (Política → Agente).";

/** The saved choice, null when there is none; throws when the file is malformed. */
export function readWalletChoice(file: string): WalletChoice | null {
  let raw: string;
  try {
    raw = readFileSync(file, "utf-8");
  } catch {
    return null;
  }
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error(`${file} is not valid JSON (expected {"network", "id"}).`);
  }
  const c = value as Partial<WalletChoice> | null;
  if (!c || typeof c.network !== "string" || typeof c.id !== "string" || !parseWalletId(c.id)) {
    throw new Error(`${file} is malformed (expected {"network", "id": "<tx hash>#<index>"}).`);
  }
  return { network: c.network, id: formatWalletId(parseWalletId(c.id)!) };
}

export function writeWalletChoice(file: string, choice: WalletChoice): void {
  writeFileSync(file, `${JSON.stringify(choice, null, 2)}\n`, { mode: 0o600 });
}

/**
 * The deployment of the wallet with this id under `settings` (the network's
 * protocol Settings), or why it cannot be derived. Pure.
 */
export function deploymentFromId(
  id: string,
  network: string,
  networkId: 0 | 1,
  settings: SettingsDeployment | null,
): AgentWalletDeployment | string {
  const seed = parseWalletId(id);
  if (!seed) return `"${id.slice(0, 80)}" is not an Agent Wallet id (expected <tx hash>#<index>).`;
  if (!settings) {
    return (
      `This build knows no protocol Settings for ${network}, so a wallet cannot be found by its ` +
      "id (set AGENT_WALLET_DEPLOYMENT instead; see mcp/README.md)."
    );
  }
  return walletDeployment(seed, settingsRefFor(settings, networkId), networkId);
}

/** The wallet in use, by the precedence above. Pure (given the inputs). */
export function selectWallet(input: {
  envDeployment: string | undefined;
  envId?: string | undefined;
  choice: WalletChoice | null | Error;
  network: string;
  networkId: 0 | 1;
  settings: SettingsDeployment | null;
}): WalletSelection {
  if ((input.envDeployment ?? "").trim() !== "") {
    const d = parseDeployment(input.envDeployment);
    if (typeof d === "string") return { source: "env", problem: d };
    return { source: "env", id: formatWalletId(d.seed), deployment: d };
  }
  const envId = (input.envId ?? "").trim();
  if (envId !== "") {
    const d = deploymentFromId(envId, input.network, input.networkId, input.settings);
    if (typeof d === "string") return { source: "env", problem: `AGENT_WALLET_ID: ${d}` };
    return { source: "env", id: formatWalletId(d.seed), deployment: d };
  }
  const choice = input.choice;
  if (choice instanceof Error) return { source: "file", problem: choice.message };
  if (choice === null) return { source: "none", problem: NO_WALLET_SELECTED };
  if (choice.network !== input.network) {
    return {
      source: "file",
      problem:
        `The selected Agent Wallet (${choice.id}) is on ${choice.network}, but this server is on ` +
        `${input.network}. Select a wallet of ${input.network} with use_wallet.`,
    };
  }
  const d = deploymentFromId(choice.id, input.network, input.networkId, input.settings);
  if (typeof d === "string") return { source: "file", problem: d };
  return { source: "file", id: choice.id, deployment: d };
}
