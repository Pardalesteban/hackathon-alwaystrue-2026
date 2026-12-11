# Agent Wallet MCP server

A [Model Context Protocol](https://modelcontextprotocol.io) server, over stdio
or HTTP (see [Run it on another machine](#run-it-on-another-machine-docker-or-vercel)),
that lets an AI agent pay from its **Agent Wallet**: the rule-bound spending
account its owner funds from their own wallet. The agent signs with its own
key; the `agent_wallet` validator enforces the owner's policy on-chain
(see [`../spec/agent_wallet.md`](../spec/agent_wallet.md)).

- Payments to whitelisted addresses within the limits are executed directly.
- Anything else becomes a payment request (an *intent*) published on-chain;
  the owner approves or rejects it from their own wallet.
- Payments to blacklisted addresses are refused.

The server holds the agent's key. The AI model never sees it, and you bring
your own MCP client (Claude Code, Claude Desktop, any other): there is no LLM
API key in this project.

Everything the tools return is read from the chain at call time.

## Tools

| Tool | Input | What it does |
|------|-------|--------------|
| `get_agent_address` | none | The agent's own address and fee balance, and the Agent Wallet in use (if any). |
| `use_wallet` | `id` (`<tx hash>#<index>`) | Selects the Agent Wallet by its id, after checking on chain that it exists and that its agent is this server's key. Remembered in `.agent-wallet.json`. |
| `get_policy` | none | The current policy: whitelist, blacklist, limit per payment and per window, spent and remaining in the window, wallet and global pause, agent expiry. |
| `get_balance` | none | The Agent Wallet's balance, and the agent's own fee balance (with a warning when low). |
| `pay` | `to` (address), `amount_ada` (decimal string, e.g. `"12.5"`), `reason` | Returns `status`: `executed` (tx hash, explorer link on public networks), `pending_approval` (intent id; the owner must approve), or `rejected` (why). |
| `list_pending` | `status` (optional: `pending`, `approved`, `rejected`, `all`) | The agent's payment requests and their status. |
| `get_history` | `limit` (optional, 1 to 50) | Recent wallet transactions: payments with their reason, approved payments, deposits, withdrawals. |

With no Agent Wallet selected, the wallet tools return an error that says how
to select one.

Amounts go in as ADA decimal strings and come out as `{ ada, lovelace }`
strings (1 ADA = 1,000,000 lovelace).

Reasons are published on-chain with each payment and request: anyone can read
them. Each payment or request costs the agent a transaction fee (about 0.2 to
0.4 ADA) from its own address.

## Set it up

No `.env` file and no seed words to copy. From the project root:

1. Once per machine, the network and a chain provider key (Demeter or
   Blockfrost; blank means public Koios), written to the root `.env`:

   ```bash
   just setup
   just build
   ```

2. The agent's key and address:

   ```bash
   just agent
   ```

   The first run creates the agent's key in `mcp/.agent-key` (mode 0600,
   gitignored; keep a backup, it is never printed). It prints the agent's
   address, its tADA balance for fees (fund it from the
   [faucet](https://docs.cardano.org/cardano-testnets/tools/faucet)), the
   Agent Wallet in use, and the command that registers the server in Claude
   Code (once):

   ```bash
   claude mcp add agent-wallet -- node /absolute/path/to/hackathon-alwaystrue-2026/mcp/dist/index.js
   ```

3. In the web app (`just frontend`), paste that address as the agent: when
   creating an Agent Wallet, or in an existing one under **Política → Agente**.

4. Select the wallet by the id the web app shows (`<tx hash>#<index>`):

   ```bash
   just use-wallet <id>
   ```

   or ask the agent: "use the wallet <id>" (the `use_wallet` tool). Either way
   it is checked on chain: the wallet must exist and its agent must be this
   server's key; otherwise it says what to do (e.g. set this address as the
   agent in Política → Agente). The choice is kept in `mcp/.agent-wallet.json`
   (`{ network, id }`, gitignored); the wallet's full deployment is derived
   from the id and the protocol Settings bundled in the SDK.

**Key made in the web app instead.** The create wizard can generate the
agent's key in the browser ("Create a wallet for my agent") and gives one
command, `just mcp-register "<words>" [id]`, to run from the project root: it
registers the server in Claude Code with that key as `AGENT_MNEMONIC` in the
client's env (which wins over `mcp/.agent-key`) and, given the id, selects the
wallet. The command contains the key: treat it like a password.

### Where each setting comes from

| Setting | First match wins |
|---------|------------------|
| Network | `CARDANO_NETWORK` (environment, `mcp/.env.local`, root `.env`), else the network of `.agent-wallet.json`, else `preprod` |
| Provider | `INDEXER_URL` (a local devnet), `BLOCKFROST_PROJECT_ID`, `DEMETER_API_KEY`, else Koios (same sources as the network) |
| Agent key | `AGENT_MNEMONIC` (environment, then `mcp/.env.local`), else `mcp/.agent-key`, else a new key generated into it |
| Agent Wallet | `AGENT_WALLET_DEPLOYMENT` (environment, then `mcp/.env.local`; the JSON line `just -f off-chain/Justfile mcp-env` prints), else `AGENT_WALLET_ID` (the wallet's id), else `mcp/.agent-wallet.json` |
| HTTP access token | `MCP_AUTH_TOKEN` (at least 32 characters), else `mcp/.http-token`, else a new one generated into it (HTTP only) |

`AGENT_MNEMONIC` and `AGENT_WALLET_DEPLOYMENT` are optional overrides (see
`.env.example`); while `AGENT_WALLET_DEPLOYMENT` is set, `use_wallet` does not
change the wallet. `AGENT_WALLET_MCP_HOME` moves `.env.local`, `.agent-key` and
`.agent-wallet.json` to another directory (e.g. a second agent). The server
reads its files by path, so it works whatever directory the MCP client starts
it in. The protocol Settings bundled in the SDK cover the networks with a
`settings` entry in `off-chain/deployments/<network>.json` (preprod); on other
networks or a local devnet, use `AGENT_WALLET_DEPLOYMENT`.

Then ask the agent, for example: "What can you spend? Pay 5 ADA to addr_test1...
for invoice 2026-0042."

## Run it on another machine, Docker or Vercel

Over stdio the AI client starts the server on its own machine. Over HTTP the
server runs somewhere else (a Mac on the network, a container, Vercel) and the
client connects to its URL. The agent's key then lives on that host, never on
the client's machine.

Every request to `/mcp` must carry `Authorization: Bearer <token>`. Whoever
holds the token can make the agent pay, always within the wallet's on-chain
policy (limits, whitelist, blacklist, expiry); the owner can pause it from the
web app at any time. Keep the token secret and serve the internet over HTTPS
only.

However it is hosted, it is reached the same way: an IP or a domain, at
`<base>/mcp` (`http://<ip>:8787/mcp` on a machine or a container,
`https://<domain>/mcp` behind HTTPS or on Vercel). `GET /health` answers
without the token, to any origin, with public chain data only: the network, the
agent's address and the id of the wallet in use. The web app's "Connect your
AI" guide (On a server) finds the server from its IP or domain with it, and
writes each client's registration with that URL.

The server is stateless: each request gets a fresh MCP session over the same
agent, so any instance can answer any request.

### Another machine

On that machine, clone the project and run:

```bash
just setup                                    # network and provider key
just build
just -f mcp/Justfile agent-http 0.0.0.0       # serve the network (default: this machine only)
just -f mcp/Justfile http-command http://<its-ip>:8787/mcp
```

The first start generates the agent's key (`mcp/.agent-key`) and the access
token (`mcp/.http-token`). `http-command` prints the registration line, token
included; run it in the machine with the AI client:

```bash
claude mcp add -s user --transport http agent-wallet http://<its-ip>:8787/mcp \
  --header "Authorization: Bearer <token>"
```

Plain HTTP is fine inside a trusted network. Across the internet, put HTTPS in
front (a reverse proxy such as Caddy, or a tunnel such as Tailscale).

### Docker

Build the image (it carries the SDK with the blueprint and the Settings, so it
needs neither Aiken nor the repository at run time):

```bash
just build
just -f mcp/Justfile docker-build
docker run -d --name agent-wallet-mcp --restart unless-stopped -p 8787:8787 \
  -v agent-wallet-data:/data \
  -e CARDANO_NETWORK=preprod -e DEMETER_API_KEY=<key> \
  agent-wallet-mcp
docker exec agent-wallet-mcp node dist/cli.js agent        # its address and fee balance
docker exec agent-wallet-mcp cat /data/.http-token         # the access token
```

The key, the chosen wallet and the token live in the `/data` volume: without
`-v` they are lost with the container. `AGENT_MNEMONIC`, `AGENT_WALLET_ID` and
`MCP_AUTH_TOKEN` can be passed with `-e` instead. To move the image to another
host: `docker save agent-wallet-mcp | gzip > agent-wallet-mcp.tar.gz`, then
`docker load` there.

### Vercel

Vercel runs the server as a function with no persistent disk, so it cannot
generate nor save anything: everything comes from the project's environment.
In the Vercel project (Settings → Environment Variables, marked Sensitive):

| Variable | Value |
|----------|-------|
| `MCP_AUTH_TOKEN` | `openssl rand -hex 32` |
| `AGENT_MNEMONIC` | the agent's words (e.g. those of `mcp/.agent-key`) |
| `AGENT_WALLET_ID` | the wallet's id (`<tx hash>#<index>`) |
| `CARDANO_NETWORK` | `preprod` |
| `DEMETER_API_KEY` or `BLOCKFROST_PROJECT_ID` | the provider key (else Koios) |

Then deploy (the first time it asks to log in and to create or link a project):

```bash
just build
just -f mcp/Justfile vercel-deploy
claude mcp add -s user --transport http agent-wallet https://<project>.vercel.app/mcp \
  --header "Authorization: Bearer <MCP_AUTH_TOKEN>"
```

There, `use_wallet` cannot save a choice: change `AGENT_WALLET_ID` and
redeploy. A request lasts at most 60 s, so `pay` waits 40 s for its block
(`AGENT_CONFIRM_TIMEOUT_MS` changes it); if it is not in one yet, it says so
and the model is told not to pay again. The agent's words are then held by
Vercel: give that agent only what its policy should let it spend.

### Clients

Any client that speaks MCP over Streamable HTTP with a custom header works the
same way: Claude Code (above), Cursor (`"url"` and `"headers"` in its
`mcpServers` entry), Gemini CLI (`"httpUrl"` and `"headers"`), Codex (`url` and `http_headers` in
`~/.codex/config.toml`). Claude Desktop and claude.ai custom connectors expect
OAuth instead of a fixed token; from Claude Desktop, use the local bridge
`npx mcp-remote <url> --header "Authorization: Bearer <token>"` as the
command.

## Test it

Unit tests (no chain needed):

```bash
just -f mcp/Justfile test
```

Interactively, with the MCP Inspector:

```bash
npx @modelcontextprotocol/inspector node mcp/dist/index.js
```

or from the command line:

```bash
npx @modelcontextprotocol/inspector --cli node mcp/dist/index.js --method tools/list
npx @modelcontextprotocol/inspector --cli node mcp/dist/index.js \
  --method tools/call --tool-name get_policy
```

## Limits

- One Agent Wallet at a time per server (the selected one).
- `pay` waits up to 90 s (40 s on Vercel) for its transaction to reach a block; if it has not,
  it says so (`confirmed: false`) and the model is told not to pay again.
- Requests and history are read from the newest transactions of the agent's
  and the wallet's addresses (150 per address by default).
