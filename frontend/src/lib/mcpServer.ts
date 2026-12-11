// The Agent Wallet MCP server when it runs over HTTP (another machine, Docker,
// Vercel): however it is deployed, it is reached the same way, an IP or a
// domain, at <base>/mcp with `Authorization: Bearer <token>`. Its /health
// tells, without the token, the network, the agent's address and the wallet in
// use (public chain data), which is how the web app finds it.

/** The port `just agent-http` and the Docker image listen on. */
export const DEFAULT_MCP_PORT = 8787;

export const TOKEN_PLACEHOLDER = "<TOKEN>";

export type McpAddress = { base: string; mcp: string; health: string };

const IPV4 = /^(\d{1,3}\.){3}\d{1,3}$/;

/** Hosts reached over plain HTTP on the default port when written bare. */
function isLocalHost(host: string): boolean {
  const h = host.toLowerCase();
  return IPV4.test(h) || h === "localhost" || h.endsWith(".local") || h.startsWith("[");
}

/**
 * The server's URLs from what the user typed: `192.168.1.20`, `mi-mac.local`,
 * `mcp.example.com`, `https://x.vercel.app/mcp`, `10.0.0.5:9000`... A bare IP,
 * localhost or .local name means http on port 8787; a bare domain, https.
 * Null when it is not an address. Pure.
 */
export function mcpAddress(input: string): McpAddress | null {
  let raw = input.trim();
  if (raw === "" || /\s/.test(raw)) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    const hostPort = raw.split("/")[0]!;
    const portMatch = /:(\d+)$/.exec(hostPort);
    const host = portMatch ? hostPort.slice(0, -portMatch[0].length) : hostPort;
    if (host === "") return null;
    if (isLocalHost(host)) {
      raw = `http://${portMatch ? hostPort : `${host}:${DEFAULT_MCP_PORT}`}${raw.slice(hostPort.length)}`;
    } else {
      raw = `${portMatch ? "http" : "https"}://${raw}`;
    }
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (!url.hostname.includes(".") && url.hostname !== "localhost" && !url.hostname.startsWith("[")) return null;
  const prefix = url.pathname.replace(/\/+$/, "").replace(/\/(api\/)?(mcp|health)$/, "");
  const base = `${url.origin}${prefix}`;
  return { base, mcp: `${base}/mcp`, health: `${base}/health` };
}

export type McpHealth = {
  version: string | null;
  configured: boolean;
  network: string | null;
  agentAddress: string | null;
  walletId: string | null;
};

/** The /health answer of an Agent Wallet MCP server, or null if it is not one. Pure. */
export function parseHealth(body: unknown): McpHealth | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  if (b.ok !== true || b.name !== "agent-wallet") return null;
  const str = (v: unknown) => (typeof v === "string" && v.trim() !== "" ? v : null);
  return {
    version: str(b.version),
    configured: b.configured !== false,
    network: str(b.network),
    agentAddress: str(b.agent_address),
    walletId: str(b.wallet_id),
  };
}

export type FindResult =
  | { ok: true; address: McpAddress; health: McpHealth }
  | { ok: false; reason: "invalid" | "mixedContent" | "unreachable" | "notMcp" | "timeout" };

/** Looks for the server at what the user typed. */
export async function findMcpServer(
  input: string,
  options: { fetch?: typeof fetch; pageProtocol?: string; timeoutMs?: number } = {},
): Promise<FindResult> {
  const address = mcpAddress(input);
  if (!address) return { ok: false, reason: "invalid" };
  const pageProtocol = options.pageProtocol ?? globalThis.location?.protocol ?? "http:";
  if (pageProtocol === "https:" && address.base.startsWith("http:")) return { ok: false, reason: "mixedContent" };
  const doFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 8000);
  try {
    const res = await doFetch(address.health, { signal: controller.signal, cache: "no-store" });
    if (!res.ok) return { ok: false, reason: "notMcp" };
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      return { ok: false, reason: "notMcp" };
    }
    const health = parseHealth(body);
    return health ? { ok: true, address, health } : { ok: false, reason: "notMcp" };
  } catch {
    return { ok: false, reason: controller.signal.aborted ? "timeout" : "unreachable" };
  } finally {
    clearTimeout(timer);
  }
}

export type RemoteClient = "claudeCode" | "claudeDesktop" | "codex" | "cursor" | "gemini" | "other";

/** How each AI client registers the server at `url`. Pure. */
export function remoteSnippet(client: RemoteClient, url: string): { file?: string; text: string } {
  const bearer = `Bearer ${TOKEN_PLACEHOLDER}`;
  const json = (entry: Record<string, unknown>) =>
    JSON.stringify({ mcpServers: { "agent-wallet": entry } }, null, 2);
  switch (client) {
    case "claudeCode":
      return { text: `claude mcp add -s user --transport http agent-wallet ${url} --header "Authorization: ${bearer}"` };
    case "claudeDesktop": {
      const insecure = url.startsWith("http:") && !/^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(url);
      const args = ["-y", "mcp-remote", url, "--header", `Authorization: ${bearer}`, ...(insecure ? ["--allow-http"] : [])];
      return { file: "~/Library/Application Support/Claude/claude_desktop_config.json", text: json({ command: "npx", args }) };
    }
    case "codex":
      return {
        file: "~/.codex/config.toml",
        text: `[mcp_servers.agent-wallet]\nurl = "${url}"\nhttp_headers = { "Authorization" = "${bearer}" }`,
      };
    case "cursor":
      return { file: "~/.cursor/mcp.json", text: json({ url, headers: { Authorization: bearer } }) };
    case "gemini":
      return { file: "~/.gemini/settings.json", text: json({ httpUrl: url, headers: { Authorization: bearer } }) };
    case "other":
      return { text: json({ url, headers: { Authorization: bearer } }) };
  }
}
