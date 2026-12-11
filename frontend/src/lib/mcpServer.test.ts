import { describe, expect, it } from "vitest";

import { findMcpServer, mcpAddress, parseHealth, remoteSnippet } from "./mcpServer";

describe("mcpAddress", () => {
  it("reads an IP, a .local name or localhost as http on port 8787", () => {
    expect(mcpAddress("192.168.1.20")).toEqual({
      base: "http://192.168.1.20:8787",
      mcp: "http://192.168.1.20:8787/mcp",
      health: "http://192.168.1.20:8787/health",
    });
    expect(mcpAddress(" mi-mac.local ")?.mcp).toBe("http://mi-mac.local:8787/mcp");
    expect(mcpAddress("localhost")?.mcp).toBe("http://localhost:8787/mcp");
    expect(mcpAddress("10.0.0.5:9000")?.mcp).toBe("http://10.0.0.5:9000/mcp");
  });

  it("reads a bare domain as https, and keeps a written scheme and port", () => {
    expect(mcpAddress("agent.vercel.app")?.mcp).toBe("https://agent.vercel.app/mcp");
    expect(mcpAddress("mcp.example.com:8443")?.mcp).toBe("http://mcp.example.com:8443/mcp");
    expect(mcpAddress("http://mcp.example.com")?.mcp).toBe("http://mcp.example.com/mcp");
  });

  it("is the same server whether /mcp, /health or a slash is pasted", () => {
    const want = "https://agent.vercel.app/mcp";
    for (const s of ["https://agent.vercel.app/mcp", "https://agent.vercel.app/health", "https://agent.vercel.app/", "https://agent.vercel.app/api/mcp"]) {
      expect(mcpAddress(s)?.mcp).toBe(want);
    }
    expect(mcpAddress("https://example.com/agent/mcp")?.mcp).toBe("https://example.com/agent/mcp");
  });

  it("refuses what is not an address", () => {
    for (const s of ["", "  ", "hola mundo", "ftp://x.com", "nombre", "https://"]) expect(mcpAddress(s)).toBeNull();
  });
});

describe("parseHealth", () => {
  it("reads the public facts", () => {
    expect(
      parseHealth({ ok: true, name: "agent-wallet", version: "0.1.0", configured: true, network: "preprod", agent_address: "addr_test1q", wallet_id: null }),
    ).toEqual({ version: "0.1.0", configured: true, network: "preprod", agentAddress: "addr_test1q", walletId: null });
  });

  it("is null for another server", () => {
    expect(parseHealth({ ok: true, name: "other" })).toBeNull();
    expect(parseHealth("ok")).toBeNull();
    expect(parseHealth(null)).toBeNull();
  });
});

describe("findMcpServer", () => {
  const answer = (body: unknown, status = 200) =>
    (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

  it("finds the server and asks its /health", async () => {
    let asked = "";
    const fetch = (async (url: string) => {
      asked = url;
      return new Response(JSON.stringify({ ok: true, name: "agent-wallet", network: "preprod" }));
    }) as unknown as typeof globalThis.fetch;
    const r = await findMcpServer("192.168.1.20", { fetch, pageProtocol: "http:" });
    expect(asked).toBe("http://192.168.1.20:8787/health");
    expect(r).toMatchObject({ ok: true, health: { network: "preprod" } });
  });

  it("explains why it is not found", async () => {
    expect(await findMcpServer("nope", { fetch: answer({}) })).toEqual({ ok: false, reason: "invalid" });
    expect(await findMcpServer("192.168.1.20", { fetch: answer({}), pageProtocol: "https:" })).toEqual({ ok: false, reason: "mixedContent" });
    expect(await findMcpServer("x.example.com", { fetch: answer({ hello: 1 }), pageProtocol: "https:" })).toEqual({ ok: false, reason: "notMcp" });
    expect(await findMcpServer("x.example.com", { fetch: answer({}, 404) })).toEqual({ ok: false, reason: "notMcp" });
    const down = (async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    expect(await findMcpServer("x.example.com", { fetch: down })).toEqual({ ok: false, reason: "unreachable" });
    const slow = ((_: string, init: RequestInit) =>
      new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(new Error("aborted"))))) as unknown as typeof fetch;
    expect(await findMcpServer("x.example.com", { fetch: slow, timeoutMs: 10 })).toEqual({ ok: false, reason: "timeout" });
  });
});

describe("remoteSnippet", () => {
  const url = "https://agent.vercel.app/mcp";
  it("uses the same URL and bearer header for every client", () => {
    expect(remoteSnippet("claudeCode", url).text).toBe(
      'claude mcp add -s user --transport http agent-wallet https://agent.vercel.app/mcp --header "Authorization: Bearer <TOKEN>"',
    );
    expect(JSON.parse(remoteSnippet("cursor", url).text).mcpServers["agent-wallet"]).toEqual({
      url,
      headers: { Authorization: "Bearer <TOKEN>" },
    });
    expect(JSON.parse(remoteSnippet("gemini", url).text).mcpServers["agent-wallet"].httpUrl).toBe(url);
    expect(remoteSnippet("codex", url).text).toContain(`url = "${url}"`);
  });

  it("lets Claude Desktop's bridge use plain http only when it has to", () => {
    expect(remoteSnippet("claudeDesktop", url).text).not.toContain("--allow-http");
    expect(remoteSnippet("claudeDesktop", "http://192.168.1.20:8787/mcp").text).toContain("--allow-http");
  });
});
