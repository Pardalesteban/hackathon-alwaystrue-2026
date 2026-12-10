# Agent Wallet MCP server

A [Model Context Protocol](https://modelcontextprotocol.io) server, over stdio,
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
| `get_policy` | none | The current policy: whitelist, blacklist, limit per payment and per window, spent and remaining in the window, wallet and global pause, agent expiry. |
| `get_balance` | none | The Agent Wallet's balance, and the agent's own fee balance (with a warning when low). |
| `pay` | `to` (address), `amount_ada` (decimal string, e.g. `"12.5"`), `reason` | Returns `status`: `executed` (tx hash, explorer link on public networks), `pending_approval` (intent id; the owner must approve), or `rejected` (why). |
| `list_pending` | `status` (optional: `pending`, `approved`, `rejected`, `all`) | The agent's payment requests and their status. |
| `get_history` | `limit` (optional, 1 to 50) | Recent wallet transactions: payments with their reason, approved payments, deposits, withdrawals. |

Amounts go in as ADA decimal strings and come out as `{ ada, lovelace }`
strings (1 ADA = 1,000,000 lovelace).

Reasons are published on-chain with each payment and request: anyone can read
them. Each payment or request costs the agent a transaction fee (about 0.2 to
0.4 ADA) from its own address.

## Configure

1. Build it (from the project root, or `just -f mcp/Justfile build`): this
   also builds the off-chain SDK it uses.

   ```bash
   just build
   ```

2. Create the Agent Wallet with the off-chain CLI (see
   [`../off-chain/Justfile`](../off-chain/Justfile)): `just keys` prints new
   owner and agent mnemonics, then `settings-init` and `wallet-create`. Then
   print the deployment lines for this server:

   ```bash
   cd off-chain
   just mcp-env
   ```

3. Copy `.env.example` to `.env.local` (gitignored) in this directory and fill
   in:
   - `AGENT_MNEMONIC`: the agent's mnemonic (its address needs a few ADA for
     fees);
   - `CARDANO_NETWORK` and `AGENT_WALLET_DEPLOYMENT`: the lines `just mcp-env`
     printed;
   - a provider: `BLOCKFROST_PROJECT_ID`, or `DEMETER_API_KEY`, or nothing for
     Koios. On a local devnet (`just -f devnet/Justfile dev`), `INDEXER_URL`
     comes from the project's `.env` and takes precedence.

   The server reads `mcp/.env.local` and the project's `.env` by path, so it
   works whatever directory the MCP client starts it in. Values already set in
   the process environment take precedence, so a client's `env` settings work
   too.

## Use it from Claude Code

```bash
claude mcp add agent-wallet -- node /absolute/path/to/hackathon-alwaystrue-2026/mcp/dist/index.js
```

With the configuration in `mcp/.env.local` nothing else is needed. To pass it
through the client instead (the values stay in your client's config):

```bash
claude mcp add agent-wallet \
  -e AGENT_MNEMONIC="word1 word2 ..." \
  -e CARDANO_NETWORK=preprod \
  -e BLOCKFROST_PROJECT_ID=preprod... \
  -e AGENT_WALLET_DEPLOYMENT='{"seed":...}' \
  -- node /absolute/path/to/hackathon-alwaystrue-2026/mcp/dist/index.js
```

Then ask the agent, for example: "What can you spend? Pay 5 ADA to addr_test1...
for invoice 2026-0042."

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

- One Agent Wallet per server process (the one in `AGENT_WALLET_DEPLOYMENT`).
- `pay` waits up to 90 s for its transaction to reach a block; if it has not,
  it says so (`confirmed: false`) and the model is told not to pay again.
- Requests and history are read from the newest transactions of the agent's
  and the wallet's addresses (150 per address by default).
