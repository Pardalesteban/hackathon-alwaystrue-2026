#!/usr/bin/env node
import { createServer } from "node:http";
import { resolve } from "node:path";

import { createApp, startupNote } from "./app.js";
import { mcpPaths } from "./config.js";
import { createHttpHandler, resolveToken } from "./http.js";

// Agent Wallet MCP server over HTTP, as a long-running process: another
// machine (`just agent-http`) or a Docker container. HOST (default 127.0.0.1;
// 0.0.0.0 to serve the network) and PORT (default 8787). The bearer token is
// MCP_AUTH_TOKEN, else <home>/.http-token, generated on first start.

const app = createApp();
const home = mcpPaths().home;
const tokenFile = resolve(home, ".http-token");

let token: string | null = null;
let tokenProblem: string | undefined;
let tokenSource = "";
try {
  const t = resolveToken({ envToken: process.env.MCP_AUTH_TOKEN, file: tokenFile, canGenerate: true });
  token = t.token;
  tokenSource = t.source;
} catch (error) {
  tokenProblem = (error as Error).message;
}

const host = (process.env.HOST ?? "").trim() || "127.0.0.1";
const port = Number((process.env.PORT ?? "").trim() || 8787);
const handler = createHttpHandler({ newServer: app.newServer, describe: app.describe, token, tokenProblem });
const http = createServer((req, res) => void handler(req, res));

http.listen(port, host, () => {
  const note = startupNote(app);
  if (note) console.error(note);
  if (token === null) {
    console.error(`agent-wallet MCP: refusing /mcp requests: ${tokenProblem}`);
  } else if (tokenSource === "generated") {
    console.error(`agent-wallet MCP: generated the access token in ${tokenFile}`);
  }
  const shown = host === "0.0.0.0" || host === "::" ? "<this machine's address>" : host;
  console.error(`agent-wallet MCP: listening on http://${shown}:${port}/mcp`);
  console.error(
    tokenSource === "env"
      ? "agent-wallet MCP: the access token is MCP_AUTH_TOKEN."
      : `agent-wallet MCP: the access token is in ${tokenFile} (print it with: just -f mcp/Justfile http-command).`,
  );
});

const stop = () => http.close(() => process.exit(0));
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
