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
| Agent Wallet | `AGENT_WALLET_DEPLOYMENT` (environment, then `mcp/.env.local`; the JSON line `just -f off-chain/Justfile mcp-env` prints), else `mcp/.agent-wallet.json` |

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
- `pay` waits up to 90 s for its transaction to reach a block; if it has not,
  it says so (`confirmed: false`) and the model is told not to pay again.
- Requests and history are read from the newest transactions of the agent's
  and the wallet's addresses (150 per address by default).
