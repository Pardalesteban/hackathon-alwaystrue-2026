import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, describe, expect, it } from "vitest";

import { isServerless } from "./config.js";
import { authorized, createHttpHandler, resolveToken } from "./http.js";
import { createServer } from "./server.js";
import { confirmTimeoutMs } from "./wallet.js";

const TOKEN = "a".repeat(64);
const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

const FACTS = { configured: true, network: "preprod", agent_address: "addr_test1qagent", wallet_id: null };

async function serve(token: string | null, tokenProblem?: string): Promise<string> {
  const handler = createHttpHandler({
    describe: async () => FACTS,
    newServer: () => createServer(async () => Promise.reject(new Error("No Agent Wallet is selected."))),
    token,
    tokenProblem,
  });
  const http = createHttpServer((req, res) => void handler(req, res));
  servers.push(http);
  await new Promise<void>((done) => http.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
}

const rpc = (base: string, headers: Record<string, string> = {}, path = "/mcp") =>
  fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });

describe("HTTP transport", () => {
  it("serves MCP to a client with the token, on /mcp and /api/mcp", async () => {
    const base = await serve(TOKEN);
    for (const path of ["/mcp", "/api/mcp"]) {
      const client = new Client({ name: "test", version: "0.0.0" });
      await client.connect(
        new StreamableHTTPClientTransport(new URL(`${base}${path}`), {
          requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } },
        }),
      );
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toContain("pay");
      const res = await client.callTool({ name: "get_balance", arguments: {} });
      expect(res.isError).toBe(true);
      expect(JSON.stringify(res.content)).toMatch(/No Agent Wallet is selected/);
      await client.close();
    }
  });

  it("refuses /mcp without the right token", async () => {
    const base = await serve(TOKEN);
    expect((await rpc(base)).status).toBe(401);
    expect((await rpc(base, { authorization: `Bearer ${"b".repeat(64)}` })).status).toBe(401);
    const res = await rpc(base, { authorization: "Basic abc" });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toMatch(/Bearer/);
  });

  it("answers /health without the token and tells nothing else", async () => {
    const base = await serve(TOKEN);
    const res = await fetch(`${base}/health`, { headers: { origin: "http://localhost:5173" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    const body = await res.json();
    expect(body).toMatchObject({ ok: true, name: "agent-wallet", mcp: "/mcp", ...FACTS });
    expect(JSON.stringify(body)).not.toContain(TOKEN);
    expect((await fetch(`${base}/health`, { method: "OPTIONS" })).status).toBe(204);
    expect((await fetch(`${base}/other`)).status).toBe(404);
  });

  it("refuses GET on /mcp (stateless) and every request when it has no token", async () => {
    const base = await serve(TOKEN);
    expect((await fetch(`${base}/mcp`, { headers: { authorization: `Bearer ${TOKEN}` } })).status).toBe(405);
    const none = await serve(null, "Set MCP_AUTH_TOKEN.");
    const res = await rpc(none, { authorization: `Bearer ${TOKEN}` });
    expect(res.status).toBe(503);
    expect(JSON.stringify(await res.json())).toMatch(/MCP_AUTH_TOKEN/);
  });
});

describe("access token", () => {
  const dir = () => mkdtempSync(join(tmpdir(), "aw-token-"));

  it("compares the bearer header", () => {
    expect(authorized(`Bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(authorized(`bearer  ${TOKEN} `, TOKEN)).toBe(true);
    expect(authorized(TOKEN, TOKEN)).toBe(false);
    expect(authorized(undefined, TOKEN)).toBe(false);
    expect(authorized("Bearer x", TOKEN)).toBe(false);
  });

  it("takes MCP_AUTH_TOKEN first and refuses a short one", () => {
    const file = join(dir(), ".http-token");
    expect(resolveToken({ envToken: TOKEN, file, canGenerate: true })).toEqual({ source: "env", token: TOKEN });
    expect(() => resolveToken({ envToken: "short", file, canGenerate: true })).toThrow(/too short/);
  });

  it("generates a private token file once, then reuses it", () => {
    const file = join(dir(), ".http-token");
    const first = resolveToken({ envToken: undefined, file, canGenerate: true });
    expect(first.source).toBe("generated");
    expect(first.token).toMatch(/^[0-9a-f]{64}$/);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, "utf-8").trim()).toBe(first.token);
    expect(resolveToken({ envToken: "", file, canGenerate: true })).toEqual({ source: "file", token: first.token });
  });

  it("never generates one when it cannot be saved (serverless)", () => {
    const file = join(dir(), ".http-token");
    expect(() => resolveToken({ envToken: undefined, file, canGenerate: false })).toThrow(/MCP_AUTH_TOKEN/);
  });
});

describe("serverless host", () => {
  it("is detected on Vercel or by AGENT_WALLET_SERVERLESS", () => {
    expect(isServerless({})).toBe(false);
    expect(isServerless({ VERCEL: "1" })).toBe(true);
    expect(isServerless({ AGENT_WALLET_SERVERLESS: "true" })).toBe(true);
    expect(isServerless({ VERCEL: "1", AGENT_WALLET_SERVERLESS: "0" })).toBe(false);
  });

  it("waits less for a confirmation there, unless set", () => {
    expect(confirmTimeoutMs(false, {})).toBe(90_000);
    expect(confirmTimeoutMs(true, {})).toBe(40_000);
    expect(confirmTimeoutMs(true, { AGENT_CONFIRM_TIMEOUT_MS: "20000" })).toBe(20_000);
    expect(confirmTimeoutMs(true, { AGENT_CONFIRM_TIMEOUT_MS: "x" })).toBe(40_000);
  });
});
