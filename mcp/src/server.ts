import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import {
  type AgentPort,
  type AgentWalletPort,
  getAgentAddress,
  errorOutput,
  getBalance,
  getHistory,
  getPolicy,
  HISTORY_INPUT,
  LIST_PENDING_INPUT,
  listPending,
  PAY_INPUT,
  pay,
  TOOL_DESCRIPTIONS,
  type ToolOutput,
  USE_WALLET_INPUT,
  useWallet,
} from "./tools.js";

export const SERVER_NAME = "agent-wallet";
export const SERVER_VERSION = "0.1.0";

/**
 * The MCP server. `getPort` opens the selected Agent Wallet on first use (and
 * throws why when it cannot, e.g. no wallet is selected); `getAgent` gives the
 * agent itself (its address, the wallet choice), for get_agent_address and
 * use_wallet, registered only when given. `secrets` are scrubbed from every
 * error the model sees.
 */
export function createServer(
  getPort: () => Promise<AgentWalletPort>,
  secrets: readonly string[] = [],
  getAgent?: () => Promise<AgentPort>,
): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });

  const reply = async (produce: () => Promise<ToolOutput>) => {
    let output: ToolOutput;
    try {
      output = await produce();
    } catch (error) {
      output = errorOutput(error, secrets);
    }
    return {
      content: [{ type: "text" as const, text: JSON.stringify(output.result, null, 2) }],
      ...(output.isError ? { isError: true } : {}),
    };
  };
  const run = (handler: (port: AgentWalletPort) => Promise<ToolOutput>) =>
    reply(async () => handler(await getPort()));

  if (getAgent) {
    server.registerTool(
      "get_agent_address",
      {
        title: "Agent address",
        description: TOOL_DESCRIPTIONS.get_agent_address,
        annotations: { readOnlyHint: true, openWorldHint: true },
      },
      () => reply(async () => getAgentAddress(await getAgent())),
    );
    server.registerTool(
      "use_wallet",
      {
        title: "Select the Agent Wallet",
        description: TOOL_DESCRIPTIONS.use_wallet,
        inputSchema: USE_WALLET_INPUT,
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      },
      (args) => reply(async () => useWallet(await getAgent(), args)),
    );
  }

  server.registerTool(
    "get_policy",
    {
      title: "Agent Wallet policy",
      description: TOOL_DESCRIPTIONS.get_policy,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    () => run(getPolicy),
  );
  server.registerTool(
    "get_balance",
    {
      title: "Agent Wallet balance",
      description: TOOL_DESCRIPTIONS.get_balance,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    () => run(getBalance),
  );
  server.registerTool(
    "pay",
    {
      title: "Pay from the Agent Wallet",
      description: TOOL_DESCRIPTIONS.pay,
      inputSchema: PAY_INPUT,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    (args) => run((port) => pay(port, args)),
  );
  server.registerTool(
    "list_pending",
    {
      title: "Payment requests",
      description: TOOL_DESCRIPTIONS.list_pending,
      inputSchema: LIST_PENDING_INPUT,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    (args) => run((port) => listPending(port, args)),
  );
  server.registerTool(
    "get_history",
    {
      title: "Agent Wallet history",
      description: TOOL_DESCRIPTIONS.get_history,
      inputSchema: HISTORY_INPUT,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    (args) => run((port) => getHistory(port, args)),
  );
  return server;
}
