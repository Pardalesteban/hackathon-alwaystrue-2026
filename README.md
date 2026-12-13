# AI wallet

**On-chain spending limits for AI agents on Cardano**

Give an AI agent a wallet without giving the funds on that wallet. It is an smart contract wallet where an angent can not spend more than a certian amount of ADA. Having a whitelist and a blacklist with limits in eachone, asking for aproval in case of going outside the limits, or trying to make a transaccion which is not included on the whitelist or blacklist.

---

## Team
 
| Name | Role | GitHub |
|---|---|---|
| Esteban Nicolás Pardal | fullstack | [Esteban Pardal](https://github.com/estebanpardal) |

---

## The problem

On this days we can use an AI agent to pay for different things. An IA agent can make mistakes, foor this reason, we can not give them a complete walet with all of our funds and/or without resitictions. 

## The solution

The policy lives **on-chain**, inside the validator that holds the funds:
 
| Situation | Result |
|---|---|
| Destination is **whitelisted** and the payment is **within limits** | The agent pays on its own |
| Destination is **whitelisted** and the payment is **exceeds limits** | Requires the **owner's signature** |
| Destination is **unknown**, or the payment **exceeds limits** | Requires the **owner's signature** |
| Destination is **blacklisted** | **Always rejected**, even if the owner signs |

## Architecture 

```
hackathon-alwaystrue-2026/
├── Justfile        # Task orchestration (build, test, frontend, deploy)
├── on-chain/       # Aiken: agent_wallet validator + one-shot state NFT policy
├── off-chain/      # MeshJS SDK: transaction builders shared by MCP, frontend and tests
├── mcp/            # MCP server (stdio). Holds the AGENT key. Thin layer over off-chain/
├── frontend/       # Owner dashboard: create wallet, edit policy, approve pending payments
├── devnet/         # Yaci DevKit local chain for integration tests
├── blueprint/      # CIP-57 Plutus blueprint
└── spec/           # Protocol specification
```

```
 AI client 
      │ MCP
      ▼
 ┌──────────────────────────┐
 │ MCP server (agent key)   │── policy-compliant ──▶ AgentSpend tx
 │ get_policy, get_balance, │
 │ pay, list_pending        │── out of policy ─────▶ pending intent
 └──────────────────────────┘                             │
                                                          ▼
 ┌──────────────────────────┐   ApprovedSpend tx   ┌──────────────────┐
 │ agent_wallet validator   │◀──────────────────── │ Owner dashboard  │
 │ (enforces the policy)    │                      │ (Lace, CIP-30)   │
 └──────────────────────────┘                      └──────────────────┘
```
## Getting started

Step by step, from a fresh clone to an AI agent paying from its Agent Wallet on **preprod**.

### Prerequisites

- [`just`](https://just.systems), `git`
- Node.js **22 or later** (with `npm`)
- [Aiken](https://aiken-lang.org) **v1.1.24** (the version pinned in `on-chain/aiken.toml`)
- A CIP-30 browser wallet on **preprod** (Lace recommended) with some test ADA ([faucet](https://docs.cardano.org/cardano-testnets/tools/faucet))
- Optional: a [Demeter](https://demeter.run) or [Blockfrost](https://blockfrost.io) key for preprod (without one, the public Koios endpoint is used, which is rate limited)
- Optional: the [Claude Code](https://claude.com/claude-code) CLI (`claude`), to connect the AI agent through MCP

### 1. Clone

```bash
git clone https://github.com/Pardalesteban/hackathon-alwaystrue-2026.git
cd hackathon-alwaystrue-2026
```

### 2. Configure this machine (once)

```bash
just setup
```

It asks for:

- **Network**: press Enter for `preprod`.
- **Provider**: `d` for Demeter or `b` for Blockfrost, then paste the key (it is not echoed). Press Enter with no key to use Koios.

It creates the root `.env` from `.env.example` (gitignored, `chmod 600`) and checks that the provider answers. Running it again keeps the stored key if you leave it blank.

### 3. Build everything

```bash
just build
```

Builds, in order: `on-chain/` (writes `blueprint/plutus.json`), `off-chain/` (the SDK), `mcp/` and `frontend/`. npm dependencies are installed on first use.

To run the full test suite (Aiken unit tests, SDK, MCP and frontend tests, and an end-to-end test on a local Yaci devnet):

```bash
just test
```

### 4. Start the web app

```bash
just frontend
```

Open http://localhost:5173 and connect your wallet (on preprod). From there you create and fund an Agent Wallet, set its policy, and approve or reject the agent's requests. `just frontend --host` also serves it to other devices on your local network.

No protocol deployment is needed: the preprod Settings instance is bundled in the SDK (`off-chain/deployments/preprod.json`).

### 5. Connect the AI agent (MCP)

Pick one of the two options.

**Option A — agent key created in the web app.** The *Connect your AI* panel gives you a ready-to-copy command:

```bash
just mcp-register "<24 words>" <agent-wallet-id>
```

It registers the `agent-wallet` MCP server in Claude Code (user scope, every session) with that key and selects the Agent Wallet. Without the `claude` CLI it prints the config for other MCP clients.

**Option B — agent key created on this machine.**

```bash
just agent                  # creates mcp/.agent-key, prints the agent's address and the Claude Code command
just use-wallet <agent-wallet-id>
```

Use the printed address as the agent when you create the Agent Wallet in the web app. The agent's own address needs a few ADA to pay transaction fees (they are not taken from the Agent Wallet).

What `just agent` does (it builds `mcp/` and runs `node mcp/dist/cli.js agent`). It never moves funds or signs anything:

1. **Finds the agent's key**, in this order: `AGENT_MNEMONIC` (environment or `mcp/.env.local`), then `mcp/.agent-key`. If neither exists, it **generates a new key** into `mcp/.agent-key` (mode 0600, gitignored). The words are never printed, so back that file up.
2. **Prints the network, the provider and the agent's address**, which is what you paste into the web app.
3. **Reads the agent's fee balance** on chain. On testnet, if the balance is low or can't be read, it prints the faucet link.
4. **Shows the Agent Wallet in use** (from `AGENT_WALLET_DEPLOYMENT` or the one picked with `just use-wallet`) and checks it on chain: ready to use, its agent is a *different* key (paste this address in Policy → Agent), or it isn't open on this network. If none is selected, it tells you to run `just use-wallet <id>`.
5. **Prints the command to register the MCP server in Claude Code** (once): `claude mcp add -s user agent-wallet -- node <repo>/mcp/dist/index.js`.

To serve the agent over HTTP for AI clients on other machines (Docker or Vercel), see [`mcp/README.md`](mcp/README.md).

### 6. Try it

Open a new Claude Code session and ask, for example, *"What is my agent wallet's balance?"* or *"Pay 2 ADA to addr_test1… for invoice 42"*. A payment within the policy goes through on its own; one outside it shows up in the web app as a pending request for you to approve or reject.

### What stays on each machine

These files are gitignored and are never part of a clone:

| File | Created by |
|---|---|
| `.env` (network and provider key) | `just setup` |
| `blueprint/plutus.json` | `just build` |
| `mcp/.agent-key`, `mcp/.agent-wallet.json` | `just agent`, `just use-wallet` |
| `off-chain/.env.local` (`OWNER_MNEMONIC`, `AGENT_MNEMONIC`) | by hand, only for the owner CLI (`just -f off-chain/Justfile --list`); the web app signs with your browser wallet |
