import type { AgentWalletDeployment } from "agent-wallet-sdk";

/** Parse AGENT_WALLET_DEPLOYMENT (the JSON line `just mcp-env` prints in off-chain/). */
export function parseDeployment(raw: string | undefined): AgentWalletDeployment | string {
  if (!raw || raw.trim() === "") {
    return "AGENT_WALLET_DEPLOYMENT is not set";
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

