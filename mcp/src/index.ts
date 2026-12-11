#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { createApp, startupNote } from "./app.js";

// Agent Wallet MCP server over stdio. stdout carries the protocol, so any
// console output from libraries goes to stderr instead. It starts with no
// configuration at all: the agent's key is generated on first start (see
// ./config.ts) and the Agent Wallet is chosen with the use_wallet tool.
// Over HTTP (another machine, Docker, Vercel), see ./http-main.ts.
console.log = console.error;
console.info = console.error;
console.warn = console.error;
console.debug = console.error;

const app = createApp();
await app.newServer().connect(new StdioServerTransport());
const note = startupNote(app);
if (note) console.error(note);
