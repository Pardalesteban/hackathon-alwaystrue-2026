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