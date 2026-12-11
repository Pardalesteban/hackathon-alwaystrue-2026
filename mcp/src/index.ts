#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { loadConfig } from "./config.js";
import { createServer } from "./server.js";
import { AgentRuntime } from "./wallet.js";

// Agent Wallet MCP server over stdio. stdout carries the protocol, so any
// console output from libraries goes to stderr instead. It starts with no
// configuration at all: the agent's key is generated on first start (see
// ./config.ts) and the Agent Wallet is chosen with the use_wallet tool.
console.log = console.error;
console.info = console.error;
console.warn = console.error;
console.debug = console.error;

const loaded = loadConfig();
const runtime = loaded.ok ? new AgentRuntime(loaded.config) : undefined;

const notConfigured = () =>
  new Error(
    `The Agent Wallet MCP server is not configured: ${loaded.ok ? "" : loaded.problems.join("; ")}. ` +
      "See mcp/README.md.",
  );

const server = createServer(
  () => (runtime ? runtime.getPort() : Promise.reject(notConfigured())),
  loaded.ok ? loaded.config.secrets : [],
  () => (runtime ? Promise.resolve(runtime) : Promise.reject(notConfigured())),
);
await server.connect(new StdioServerTransport());
if (!loaded.ok) {
  console.error(`agent-wallet MCP: not configured (${loaded.problems.join("; ")})`);
} else if (loaded.config.key.source === "generated") {
  console.error(`agent-wallet MCP: generated a new agent key in ${loaded.config.key.file}`);
}
