import type { IncomingMessage, ServerResponse } from "node:http";

import { createApp } from "./app.js";
import { createHttpHandler, resolveToken } from "./http.js";

// Agent Wallet MCP server as a Vercel function (see deploy/vercel/). Vercel
// has no persistent disk, so everything comes from the project's environment:
// MCP_AUTH_TOKEN, AGENT_MNEMONIC, AGENT_WALLET_ID, CARDANO_NETWORK and the
// provider key (DEMETER_API_KEY or BLOCKFROST_PROJECT_ID). The configuration
// and the chain connection are kept while the instance lives.

process.env.AGENT_WALLET_SERVERLESS ??= "1";

const app = createApp();

let token: string | null = null;
let tokenProblem: string | undefined;
try {
  token = resolveToken({ envToken: process.env.MCP_AUTH_TOKEN, file: "/nonexistent/.http-token", canGenerate: false }).token;
} catch (error) {
  tokenProblem = (error as Error).message;
}

const handle = createHttpHandler({ newServer: app.newServer, describe: app.describe, token, tokenProblem });

export default async function handler(req: IncomingMessage & { body?: unknown }, res: ServerResponse): Promise<void> {
  await handle(req, res, req.body);
}
