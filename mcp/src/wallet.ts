import { AgentWallet, type AgentWalletDeployment, formatWalletId, paymentKeyHash } from "agent-wallet-sdk";
import { type AgentWalletEnv, connect, mnemonicAddress, waitForTx } from "agent-wallet-sdk/node";

import type { McpConfig } from "./config.js";
import type { AgentPort, AgentWalletPort, WalletCheck } from "./tools.js";
import { deploymentFromId, type WalletSelection, writeWalletChoice } from "./wallet-choice.js";

/** How long `pay` waits for its transaction to reach a block. */
/**
 * How long a tool waits for its transaction to reach a block. A serverless
 * host cuts a request short (Vercel: 60 s by default), so it waits less there;
 * AGENT_CONFIRM_TIMEOUT_MS overrides either default.
 */
export function confirmTimeoutMs(serverless: boolean, env: NodeJS.ProcessEnv = process.env): number {
  const set = Number((env.AGENT_CONFIRM_TIMEOUT_MS ?? "").trim());
  if (Number.isFinite(set) && set > 0) return set;
  return serverless ? 40_000 : 90_000;
}

type Connection = Awaited<ReturnType<typeof connect>>;

const lovelaceOf = (utxos: { output: { amount: { unit: string; quantity: string }[] } }[]) =>
  utxos.reduce(
    (sum, u) => sum + BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0"),
    0n,
  );

/** The message when this server's key is not the wallet's agent. */
export const otherAgentMessage = (agentAddress: string) =>
  "This Agent Wallet's agent is another key, not this MCP server's. The owner must set this " +
  `server's agent address (${agentAddress}) as the agent in the web app (Política → Agente).`;

/**
 * The agent as this server runs it: its key, the chain connection (opened on
 * first use), the selected Agent Wallet (opened on first use, re-opened when
 * another one is selected).
 */
export class AgentRuntime implements AgentPort {
  readonly network: string;
  private readonly env: AgentWalletEnv & { agentMnemonic: string[] };
  private selection: WalletSelection;
  private conn?: Promise<Connection>;
  private port?: Promise<AgentWalletPort>;
  private address?: Promise<string>;

  constructor(private readonly config: McpConfig) {
    this.env = config.env;
    this.network = config.env.deploymentName;
    this.selection = config.wallet;
  }

  private connection(): Promise<Connection> {
    this.conn ??= connect(this.env, "agent").catch((error: unknown) => {
      this.conn = undefined; // retry on the next call (e.g. the chain was not reachable)
      throw error;
    });
    return this.conn;
  }

  /** Derived offline from the key: works without the chain. */
  agentAddress(): Promise<string> {
    this.address ??= mnemonicAddress(this.env.agentMnemonic, this.env.networkId);
    return this.address;
  }

  async agentKeyHash(): Promise<string> {
    return paymentKeyHash(await this.agentAddress());
  }

  async agentBalance(): Promise<bigint> {
    const { provider } = await this.connection();
    return lovelaceOf(await provider.fetchAddressUTxOs(await this.agentAddress()));
  }

  walletSelection(): WalletSelection {
    return this.selection;
  }

  async checkWallet(id: string): Promise<WalletCheck> {
    const deployment = deploymentFromId(id, this.network, this.env.networkId, this.config.settings);
    if (typeof deployment === "string") return { status: "underivable", problem: deployment };
    return this.inspect(deployment);
  }

  /** The wallet on chain: whether it is open and who its agent is. */
  async inspect(deployment: AgentWalletDeployment): Promise<WalletCheck> {
    const { provider, network, wallet } = await this.connection();
    const state = await new AgentWallet({ provider, network, wallet, deployment }).fetchState();
    if (state === null) return { status: "notFound", address: deployment.address };
    return {
      status: "found",
      address: deployment.address,
      agentKeyHash: state.agent,
      lovelace: state.lovelace,
      paused: state.paused,
    };
  }

  async selectWallet(id: string): Promise<void> {
    const deployment = deploymentFromId(id, this.network, this.env.networkId, this.config.settings);
    if (typeof deployment === "string") throw new Error(deployment);
    if (this.config.serverless) {
      throw new Error(
        "This server runs on a serverless host and cannot save the choice: set AGENT_WALLET_ID " +
          "to this id in the host's environment and redeploy.",
      );
    }
    const normal = formatWalletId(deployment.seed);
    writeWalletChoice(this.config.paths.choiceFile, { network: this.network, id: normal });
    this.selection = { source: "file", id: normal, deployment };
    this.port = undefined;
  }

  /** The selected Agent Wallet, as the agent; throws why when there is none. */
  getPort(): Promise<AgentWalletPort> {
    const selection = this.selection;
    if (!("deployment" in selection)) return Promise.reject(new Error(selection.problem));
    this.port ??= this.open(selection.deployment).catch((error: unknown) => {
      this.port = undefined;
      throw error;
    });
    return this.port;
  }

  private async open(deployment: AgentWalletDeployment): Promise<AgentWalletPort> {
    const { provider, network, wallet } = await this.connection();
    const agentAddress = await this.agentAddress();
    const serverless = this.config.serverless;
    const agentWallet = new AgentWallet({
      provider,
      network,
      wallet,
      // The agent's own address: its intents are read from there.
      deployment: { ...deployment, agentAddress },
    });
    const state = await agentWallet.getState();
    if (paymentKeyHash(agentAddress) !== state.agent) throw new Error(otherAgentMessage(agentAddress));
    return {
      network: this.network,
      walletAddress: deployment.address,
      agentAddress,
      getState: () => agentWallet.getState(),
      protocolPaused: () => agentWallet.protocolPaused(),
      now: () => agentWallet.now(),
      agentBalance: async () => lovelaceOf(await provider.fetchAddressUTxOs(agentAddress)),
      agentPay: (to, lovelace, reason) => agentWallet.agentPay(to, lovelace, reason),
      async waitForTx(txHash, address) {
        try {
          await waitForTx(provider, txHash, address, confirmTimeoutMs(serverless));
          return true;
        } catch {
          return false;
        }
      },
      listIntents: () => agentWallet.listIntents(),
      history: (limit) => agentWallet.history({ limit }),
    };
  }
}
