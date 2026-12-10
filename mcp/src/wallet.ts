import { AgentWallet, paymentKeyHash } from "agent-wallet-sdk";
import { connect, waitForTx } from "agent-wallet-sdk/node";

import type { McpConfig } from "./config.js";
import type { AgentWalletPort } from "./tools.js";

/** How long `pay` waits for its transaction to reach a block. */
const CONFIRM_TIMEOUT_MS = 90_000;

/** The Agent Wallet as the agent, on the configured chain. */
export async function openAgentWallet(config: McpConfig): Promise<AgentWalletPort> {
  const { provider, network, wallet } = await connect(config.env, "agent");
  const agentAddress = await wallet.getChangeAddress();
  const agentWallet = new AgentWallet({
    provider,
    network,
    wallet,
    // The agent's own address: its intents are read from there.
    deployment: { ...config.deployment, agentAddress },
  });
  const state = await agentWallet.getState();
  if (paymentKeyHash(agentAddress) !== state.agent) {
    throw new Error(
      "AGENT_MNEMONIC is not the agent key of this Agent Wallet (the owner may have changed the agent).",
    );
  }
  return {
    network: config.env.deploymentName,
    walletAddress: config.deployment.address,
    agentAddress,
    getState: () => agentWallet.getState(),
    protocolPaused: () => agentWallet.protocolPaused(),
    now: () => agentWallet.now(),
    async agentBalance() {
      const utxos = await provider.fetchAddressUTxOs(agentAddress);
      return utxos.reduce(
        (sum, u) => sum + BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0"),
        0n,
      );
    },
    agentPay: (to, lovelace, reason) => agentWallet.agentPay(to, lovelace, reason),
    async waitForTx(txHash, address) {
      try {
        await waitForTx(provider, txHash, address, CONFIRM_TIMEOUT_MS);
        return true;
      } catch {
        return false;
      }
    },
    listIntents: () => agentWallet.listIntents(),
    history: (limit) => agentWallet.history({ limit }),
  };
}
