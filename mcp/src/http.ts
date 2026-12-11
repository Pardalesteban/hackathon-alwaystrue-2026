import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

import { SERVER_NAME, SERVER_VERSION } from "./server.js";

// The MCP server over Streamable HTTP, for an agent that runs somewhere else
// than its AI client: another machine, a Docker container, Vercel. Stateless:
// every POST /mcp gets a fresh MCP server over the shared runtime, so any
// instance can answer any request.
//
// Every /mcp request must carry `Authorization: Bearer <token>`: whoever holds
// the token makes the agent pay (always within the wallet's on-chain policy).
// GET /health answers without it, to any origin (the web app finds the server
// with it), and tells only public chain data: the network, the agent's
// address and the id of the wallet in use. Never the token nor the key.

/** The shortest token accepted (32 bytes as hex). */
export const MIN_TOKEN_LENGTH = 32;

export const MCP_PATHS = new Set(["/mcp", "/api/mcp"]);

export type TokenSource = "env" | "file" | "generated";

/**
 * The bearer token: MCP_AUTH_TOKEN, else the token file, else (unless
 * `canGenerate` is false, e.g. serverless) a new one saved to that file (0600).
 */
export function resolveToken(input: {
  envToken: string | undefined;
  file: string;
  canGenerate: boolean;
}): { source: TokenSource; token: string } {
  const env = (input.envToken ?? "").trim();
  if (env !== "") {
    if (env.length < MIN_TOKEN_LENGTH) {
      throw new Error(`MCP_AUTH_TOKEN is too short (at least ${MIN_TOKEN_LENGTH} characters; try: openssl rand -hex 32).`);
    }
    return { source: "env", token: env };
  }
  try {
    const saved = readFileSync(input.file, "utf-8").trim();
    if (saved.length >= MIN_TOKEN_LENGTH) return { source: "file", token: saved };
  } catch {
    // none yet
  }
  if (!input.canGenerate) {
    throw new Error("Set MCP_AUTH_TOKEN in the host's environment (at least 32 characters; try: openssl rand -hex 32).");
  }
  const token = randomBytes(32).toString("hex");
  writeFileSync(input.file, `${token}\n`, { mode: 0o600 });
  chmodSync(input.file, 0o600);
  return { source: "generated", token };
}

const digest = (s: string) => createHash("sha256").update(s).digest();

/** Whether the Authorization header carries this token (constant time). */
export function authorized(header: string | string[] | undefined, token: string): boolean {
  const value = Array.isArray(header) ? header[0] : header;
  const match = /^Bearer\s+(.+)$/i.exec((value ?? "").trim());
  if (!match) return false;
  return timingSafeEqual(digest(match[1].trim()), digest(token));
}

const sendJson = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
  if (res.headersSent) return;
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
};

const rpcError = (code: number, message: string) => ({ jsonrpc: "2.0", error: { code, message }, id: null });

/**
 * The request handler. `token` is null when the server could not get one (it
 * then refuses every /mcp request with `tokenProblem`). `parsedBody` is the
 * JSON body when the host has already read it (Vercel does).
 */
export function createHttpHandler(options: {
  newServer: () => McpServer;
  /** Public facts for /health (network, agent address, wallet id). */
  describe?: () => Promise<Record<string, unknown>>;
  token: string | null;
  tokenProblem?: string;
}) {
  return async (req: IncomingMessage, res: ServerResponse, parsedBody?: unknown): Promise<void> => {
    const path = new URL(req.url ?? "/", "http://localhost").pathname.replace(/\/+$/, "") || "/";
    if (path === "/" || path === "/health" || path === "/api/health") {
      const cors = { "access-control-allow-origin": "*", "cache-control": "no-store" };
      if (req.method === "OPTIONS") {
        res.writeHead(204, { ...cors, "access-control-allow-methods": "GET", "access-control-max-age": "600" });
        res.end();
        return;
      }
      let facts: Record<string, unknown> = {};
      try {
        facts = (await options.describe?.()) ?? {};
      } catch {
        facts = { configured: false };
      }
      sendJson(
        res,
        200,
        { ok: true, name: SERVER_NAME, version: SERVER_VERSION, mcp: "/mcp", auth: "bearer", ...facts },
        cors,
      );
      return;
    }
    if (!MCP_PATHS.has(path)) {
      sendJson(res, 404, { error: "not found" });
      return;
    }
    if (options.token === null) {
      sendJson(res, 503, rpcError(-32000, options.tokenProblem ?? "The server has no auth token."));
      return;
    }
    if (!authorized(req.headers.authorization, options.token)) {
      sendJson(res, 401, rpcError(-32001, "Unauthorized: send Authorization: Bearer <token>."), {
        "www-authenticate": 'Bearer realm="agent-wallet"',
      });
      return;
    }
    if (req.method !== "POST") {
      // Stateless: no server-initiated stream (GET) nor session to end (DELETE).
      sendJson(res, 405, rpcError(-32000, "Method not allowed."), { allow: "POST" });
      return;
    }
    const server = options.newServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, parsedBody);
    } catch (error) {
      console.error("agent-wallet MCP: request failed:", (error as Error).message);
      sendJson(res, 500, rpcError(-32603, "Internal server error."));
    }
  };
}
