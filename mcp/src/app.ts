import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { type ConfigResult, loadConfig } from "./config.js";
import { createServer } from "./server.js";
import { AgentRuntime } from "./wallet.js";

// The agent as every transport serves it (stdio, HTTP, serverless): the
// configuration is loaded once per process and the runtime (key, chain
// connection, selected wallet) is shared by every MCP session of it.

export type App = {
  loaded: ConfigResult;
  runtime: AgentRuntime | undefined;
  /** A new MCP server over the shared runtime (one per HTTP request). */
  newServer(): McpServer;
  /** Public facts for the HTTP /health (no secret, no chain call). */
  describe(): Promise<Record<string, unknown>>;
};

export function createApp(loaded: ConfigResult = loadConfig()): App {
  const runtime = loaded.ok ? new AgentRuntime(loaded.config) : undefined;
  const notConfigured = () =>
    new Error(
      `The Agent Wallet MCP server is not configured: ${loaded.ok ? "" : loaded.problems.join("; ")}. ` +
        "See mcp/README.md.",
    );
  const secrets = loaded.ok ? loaded.config.secrets : [];
  return {
    loaded,
    runtime,
    describe: async () => {
      if (!runtime) return { configured: false };
      const selection = runtime.walletSelection();
      return {
        configured: true,
        network: runtime.network,
        agent_address: await runtime.agentAddress(),
        wallet_id: "id" in selection ? selection.id : null,
      };
    },
    newServer: () =>
      createServer(
        () => (runtime ? runtime.getPort() : Promise.reject(notConfigured())),
        secrets,
        () => (runtime ? Promise.resolve(runtime) : Promise.reject(notConfigured())),
      ),
  };
}

/** One line about the configuration for the operator's console (stderr). */
export function startupNote(app: App): string | null {
  if (!app.loaded.ok) return `agent-wallet MCP: not configured (${app.loaded.problems.join("; ")})`;
  if (app.loaded.config.key.source === "generated") {
    return `agent-wallet MCP: generated a new agent key in ${app.loaded.config.key.file}`;
  }
  return null;
}
