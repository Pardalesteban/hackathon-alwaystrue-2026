import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import {
  type AgentWalletPort,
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
} from "./tools.js";

export const SERVER_NAME = "agent-wallet";
export const SERVER_VERSION = "0.1.0";

/**
 * The MCP server. `getPort` opens the Agent Wallet on first use (and throws
 * with the configuration problem when it cannot); `secrets` are scrubbed from
 * every error the model sees.
 */
export function createServer(
  getPort: () => Promise<AgentWalletPort>,
  secrets: readonly string[] = [],
): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });

  const run = async (handler: (port: AgentWalletPort) => Promise<ToolOutput>) => {
    let output: ToolOutput;
    try {
      output = await handler(await getPort());
    } catch (error) {
      output = errorOutput(error, secrets);
    }
    return {
      content: [{ type: "text" as const, text: JSON.stringify(output.result, null, 2) }],
      ...(output.isError ? { isError: true } : {}),
    };
  };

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
