#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { loadConfig } from "./config.js";
import { createServer } from "./server.js";
import type { AgentWalletPort } from "./tools.js";
import { openAgentWallet } from "./wallet.js";

// Agent Wallet MCP server over stdio. stdout carries the protocol, so any
// console output from libraries goes to stderr instead.
console.log = console.error;
console.info = console.error;
console.warn = console.error;
console.debug = console.error;

const loaded = loadConfig();
let port: Promise<AgentWalletPort> | undefined;

async function getPort(): Promise<AgentWalletPort> {
  if (!loaded.ok) {
    throw new Error(
      `The Agent Wallet MCP server is not configured: ${loaded.problems.join("; ")}. ` +
        "See mcp/README.md.",
    );
  }
  port ??= openAgentWallet(loaded.config).catch((error: unknown) => {
    port = undefined; // retry on the next call (e.g. the chain was not reachable)
    throw error;
  });
  return port;
}

const server = createServer(getPort, loaded.ok ? loaded.config.secrets : []);
await server.connect(new StdioServerTransport());
if (!loaded.ok) {
  console.error(`agent-wallet MCP: not configured (${loaded.problems.join("; ")})`);
}
