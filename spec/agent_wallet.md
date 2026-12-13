# Agent wallet protocol

## Overview

An agent wallet is a spending account for an AI agent, not a wallet for the
owner. The **owner** keeps using their own wallet (e.g. Lace, connected over
CIP-30) and funds the agent wallet from it: lovelace locked at a smart-contract
address. The AI **agent** spends from it with its own key, under a policy the
owner sets: a whitelist of payees, a blacklist, a per-transaction limit, a
per-window limit, an expiry for the agent key, and a pause flag.

- A payment to a whitelisted address within the limits is signed by the agent
  alone (`AgentSpend`).
- Any other payment needs the owner's signature (`ApprovedSpend`).
- No transaction that spends the wallet may pay a blacklisted address.

If the agent is manipulated (prompt injection) or its key is stolen, the
attacker can only do what the policy allows.

An **admin** can also stop every agent at once through a Settings instance of
the [contracts-library](https://github.com/input-output-hk/contracts-library)
(beta), holding `pause_protocol: Bool`. It only gates `AgentSpend`; the owner is
never blocked by it.

## Actors

| Actor     | Role                                                                                   |
|-----------|----------------------------------------------------------------------------------------|
| Owner     | Creates the wallet, sets and updates the policy, approves or rejects the agent's payment requests (intents), withdraws, sweeps loose UTxOs. |
| Agent     | Holds its own key, pays whitelisted addresses within the limits, and publishes a payment request (intent) for anything else. |
| Depositor | Anyone: adds lovelace to the wallet.                                                   |
| Admin     | Owns the Settings instance: proposes/applies `pause_protocol`.                         |

## Assets

- **Wallet NFT**: one token under the `agent_wallet` policy.
  - Its asset name is `token_name_from_ref(seed)` =
    `blake2b_256(serialise_data(seed))` (contracts-library `dao/utils`).
  - Its policy id is the hash of `agent_wallet` applied to its parameters. The
    same hash is the payment credential of the wallet address, so each wallet
    has its own policy and its own address.
- **State UTxO**: the UTxO at the wallet address that holds the NFT. Its
  inline datum is the wallet state. It holds lovelace and the NFT only.
- **Loose UTxO**: any other UTxO at the wallet address (sent there by mistake,
  without the NFT). Only the owner can recover it (`Sweep`).

## Validators

### `agent_wallet` (multivalidator: `mint` + `spend`)

Parameters:
- `seed: OutputReference`: the one-shot seed UTxO spent when minting the NFT.
- `settings_policy: PolicyId`: the policy id of the settings NFT.
- `settings_token_name: AssetName`: the asset name of the settings NFT.

The Settings instance is fixed by the parameters, never by a datum or redeemer,
so an agent cannot point the validator at a fake Settings UTxO.

Constants: `max_list_len = 10`, `max_validity_ms = 600_000` (10 minutes).

Datum `WalletDatum` (constructor 0, fields in this order; amounts in
lovelace, times in POSIX milliseconds):

| Field               | Type                  | Meaning                                         |
|---------------------|-----------------------|-------------------------------------------------|
| `owner`             | `VerificationKeyHash` | Owner key.                                      |
| `agent`             | `VerificationKeyHash` | Agent key.                                      |
| `agent_valid_until` | `Int`                 | The agent cannot spend after this time.         |
| `whitelist`         | `List<Address>`       | Exact addresses the agent may pay (max 10).     |
| `blacklist`         | `List<Address>`       | Addresses nobody may pay from the wallet (max 10). |
| `max_per_tx`        | `Int`                 | Limit per `AgentSpend`.                         |
| `max_per_window`    | `Int`                 | Limit per spending window.                      |
| `window_length`     | `Int`                 | Window length in ms.                            |
| `window_start`      | `Int`                 | Start of the current window.                    |
| `spent_in_window`   | `Int`                 | Agent spending in the current window.           |
| `paused`            | `Bool`                | Per-wallet pause of the agent.                  |

A datum is **valid** when `owner` and `agent` are 28 bytes, `max_per_tx`,
`max_per_window`, `window_length` and `spent_in_window` are `>= 0`, and both
lists have at most 10 entries.

#### `mint`

Redeemer `MintAction = MintWallet | BurnWallet` (constructors 0 and 1).

| Redeemer     | Must hold |
|--------------|-----------|
| `MintWallet` | `seed` is among the inputs; the mint under this policy is exactly `+1` of the NFT and nothing else; the output holding the NFT is at an address whose payment credential is `Script(policy)`, holds lovelace plus the NFT and nothing else, has no reference script and an inline, valid `WalletDatum` with `spent_in_window = 0`. |
| `BurnWallet` | The mint under this policy is exactly `-1` of the NFT, and an input at `Script(policy)` holding the NFT is spent in the transaction. |

#### `spend`

Redeemer `SpendAction` (constructors 0 to 5):
`AgentSpend { to: Address, amount: Int }`, `ApprovedSpend { to: Address, amount: Int }`,
`UpdatePolicy`, `Withdraw { amount: Int }`, `Deposit`, `Sweep`.

The datum is taken as `Option<Data>`: it is only decoded as `WalletDatum` once
the input is known to hold the NFT.

Rules for every redeemer:

1. **Single script input.** The transaction spends exactly one input whose
   payment credential is a script, and it is the one being validated. This
   rules out double satisfaction (two wallets, or two UTxOs of one wallet,
   validated against the same outputs). The Settings UTxO and the state UTxO
   in `Sweep` are reference inputs, so they do not count.
2. **Blacklist.** `not_blacklisted(tx, Script(policy), blacklist)` holds. It
   combines two contracts-library predicates, both of which exempt outputs at
   the wallet's payment credential and include `no_hidden_outflows` (no
   proposal procedures, no treasury donation, no deposit-taking certificate):
   - `smart_wallet/withdrawal_scripts/full_recipient_list_logic.no_denied_recipients(tx, wallet, blacklist)`:
     no output goes to a blacklisted full address;
   - `smart_wallet/withdrawal_scripts/payment_staking_list_logic.no_denied_recipients(tx, wallet, payment_credentials(blacklist), [])`:
     no output goes to an address whose payment credential is blacklisted,
     whatever its stake part.
   For a loose input (`Sweep`), the blacklist comes from the state UTxO.

**Continuation.** Where a rule asks for a continuation with `L` lovelace and
datum `D`, the output holding the NFT must be at exactly the same address as
the spent state UTxO (payment and stake part), hold `L` lovelace and the same
non-ADA assets (the NFT), have no reference script, and carry `D` as an inline
datum.

If the input holds the NFT (state UTxO):

| Redeemer | Must hold |
|----------|-----------|
| `AgentSpend { to, amount }` | Both validity bounds are `Finite` (`lower`, `upper`); `upper <= agent_valid_until`; `upper - lower <= max_validity_ms`; signed by `agent`; `paused = False`; the Settings reference input exists and its `pause_protocol = False`; `to` is in `whitelist` (exact `Address`) and its payment credential is not the payment credential of any blacklisted address; `to` is not the wallet's own payment credential; `0 < amount <= max_per_tx`; window rule below; outputs at exactly `to` hold `>= amount` lovelace in total; continuation with `input - amount` lovelace and the same datum except `window_start` / `spent_in_window`. |
| `ApprovedSpend { to, amount }` | Signed by `owner`; `to` not blacklisted (payment credential) and not the wallet itself; `amount > 0`; outputs at `to` hold `>= amount`; continuation with `input - amount` lovelace and the **identical** datum. Whitelist and limits do not apply, and the window counter is not touched. |
| `UpdatePolicy` | Signed by `owner`; the NFT output is a valid continuation (same address, same non-ADA assets) with lovelace `>=` input and an inline datum that decodes as a **valid** `WalletDatum`. Also the way to pause/unpause the wallet. |
| `Withdraw { amount }` | Signed by `owner`; `amount > 0`. If `amount` equals the input lovelace (total), the mint under this policy is exactly `-1` of the NFT (closing the wallet). Otherwise `amount < input` and continuation with `input - amount` lovelace and the identical datum. |
| `Deposit` | No signature. The NFT output is a valid continuation with **strictly more** lovelace, the same non-ADA assets (no tokens added) and the identical datum. |
| `Sweep` | Always fails on the state UTxO. |

Window rule (`next_window`), with `lower` the validity lower bound:
- if `lower >= window_start + window_length`, a new window starts:
  `window_start' = lower`, `spent_in_window' = amount`, and
  `amount <= max_per_window`;
- otherwise `spent_in_window' = spent_in_window + amount <= max_per_window` and
  `window_start` is unchanged.

If the input does not hold the NFT (loose UTxO): only `Sweep` is accepted. The
transaction must carry, as a **reference input**, the UTxO at `Script(policy)`
holding the NFT; its inline datum is decoded as `WalletDatum` and the
transaction must be signed by **that** `owner`. The loose UTxO's own datum (or
lack of one) is never read. One loose UTxO per transaction (rule 1).

### Settings (contracts-library)

One instance of the `settings_typed` validator shipped precompiled in
`@contracts-library/meshjs` (launched with `just -f off-chain/Justfile
settings-init`, changed with `protocol-pause` / `protocol-unpause`), with `current = ProtocolSettings { pause_protocol: Bool }`. It is read through
`settings/utils.get_settings_datum` (via `protocol_settings.read`) and only in
`AgentSpend`, so a missing Settings reference input never blocks the owner.

## Transactions

### Create

| | |
|---|---|
| Inputs  | The owner's seed UTxO (`seed`), plus funding UTxOs. |
| Mint    | `+1` NFT under `agent_wallet(seed, settings_policy, settings_token_name)`, redeemer `MintWallet`. |
| Outputs | The state UTxO at the wallet address: lovelace + NFT, inline initial datum (`spent_in_window = 0`). |

### Agent spend

| | |
|---|---|
| Inputs  | The state UTxO (`AgentSpend { to, amount }`), plus agent UTxOs for the fee. |
| Reference inputs | The Settings UTxO. |
| Validity | `[lower, upper]`, both finite, at most 10 minutes wide, `upper <= agent_valid_until`. |
| Signers | Agent. |
| Outputs | `amount` to `to`; continuation with `input - amount` and the updated window; agent change. |

### Approved spend

| | |
|---|---|
| Inputs  | The state UTxO (`ApprovedSpend { to, amount }`), plus owner UTxOs for the fee. |
| Signers | Owner. |
| Outputs | `amount` to `to`; continuation with `input - amount` and the identical datum; owner change. |

### Update policy / pause / unpause

| | |
|---|---|
| Inputs  | The state UTxO (`UpdatePolicy`), plus owner UTxOs. |
| Signers | Owner. |
| Outputs | Continuation with the new datum and lovelace `>=` input. |

### Withdraw

| | |
|---|---|
| Inputs  | The state UTxO (`Withdraw { amount }`), plus owner UTxOs. |
| Signers | Owner. |
| Mint    | Total withdraw only: `-1` NFT, redeemer `BurnWallet`. |
| Outputs | Partial: continuation with `input - amount`. Total: no continuation. |

The withdrawn `amount` goes wherever the owner's transaction sends it: by
default to the owner's change, or to an address the owner chooses. The web app
uses this to fund the agent's own address ("Load agent fees"): the agent pays
the fee and the collateral of its transactions from that address, since a
script transaction's collateral must come from a key-locked UTxO, never from
the script. The validator does not restrict where it goes (the owner signs);
the blacklist check applies as for every redeemer.

### Deposit

| | |
|---|---|
| Inputs  | The state UTxO (`Deposit`), plus the depositor's UTxOs. |
| Outputs | Continuation with more lovelace and the identical datum. |

### Sweep

| | |
|---|---|
| Inputs  | One loose UTxO at the wallet address (`Sweep`), plus owner UTxOs. |
| Reference inputs | The state UTxO. |
| Signers | Owner (as recorded in the state datum). |
| Outputs | Free, except blacklisted addresses. |

## Off-chain intent protocol

Payments the agent may not make alone are not lost or kept in a server: the
agent publishes them on-chain as **intents**, and the owner settles them from
their own wallet, whenever they choose, even while the agent is offline. No new
validator is involved: the protocol is transaction metadata plus rules for
reading it. Implementation: `off-chain/src/intents.ts` and the `AgentWallet`
methods `requestApproval`, `ownerApprove`, `ownerReject`, `listIntents`,
`history`.

### Metadata

Every protocol transaction carries one entry under metadata label
**`16727`** (`0x4157`, "AW"; not in the
[CIP-10 registry](https://github.com/cardano-foundation/CIPs/blob/master/CIP-0010/registry.json)),
plus a human-readable [CIP-20](https://cips.cardano.org/cip/CIP-0020) message
under label `674` (`{ msg: [...] }`) for wallets and explorers.

Strings longer than 64 bytes (the metadata limit) are written as a list of
strings of at most 64 UTF-8 bytes each, cut at character boundaries, and read
back by joining them. `wallet` is the wallet's policy id (hex, 28 bytes).

| `type` | Payload under label 16727 | Sent by | Transaction |
|--------|---------------------------|---------|-------------|
| `intent` | `{ v: 1, type, wallet, to, amount, reason, created_at }`: `to` the payee's bech32 address (chunked), `amount` in lovelace, `reason` (chunked, 1 to 512 bytes), `created_at` POSIX ms | Agent | Inputs only from the agent's address, the agent key as required signer, no output but the agent's change. The **intent id is this transaction's hash**. |
| `approve` | `{ v: 1, type, wallet, intent }`: `intent` the intent id | Owner | The `ApprovedSpend` that pays the intent's `to` exactly its `amount` (one transaction, one owner signature). |
| `reject` | `{ v: 1, type, wallet, intent }` | Owner | Pays `1 ADA` from the owner's wallet to the agent's address (it tops up the agent's fee balance). |
| `agent_pay` | `{ v: 1, type, wallet, reason }` | Agent | An executed `AgentSpend`: the accounting trail of the agent's payments. |

Intents and rejects therefore show up in the agent's address history, and
approves and agent payments in the wallet's address history. A reader never
needs the owner's personal wallet history.

### Flows

1. The agent asks to pay (`agentPay(to, amount, reason)`); the SDK evaluates
   the policy off-chain. Within it, the agent pays (`AgentSpend` with
   `agent_pay`). Blacklisted or invalid (including an empty reason), it is
   refused and nothing is published. Anything else (not whitelisted, over a
   limit, paused, expired): the agent publishes an intent and gets
   `pending_approval` with the intent id.
2. The owner lists intents (`listIntents`) and either approves one by id
   (`ownerApprove(intentId)`: the SDK reads the intent on-chain, checks it is
   authentic and still pending, and builds the `ApprovedSpend` with exactly its
   `to` and `amount`) or rejects it (`ownerReject(intentId)`).
3. Either side reads the outcome from the chain: `pending`, `approved` or
   `rejected`.

### Reading and authentication

Anyone can send a transaction with any metadata to any address, so a message
counts only when the transaction proves who signed it. Spending an input
locked by a key requires that key's signature, so inputs are the proof. With
`agent` and `owner` taken from the **current** wallet datum:

- **Intent**: read from the agent's address history; it has at least one input
  and **every** spent input's payment credential is `agent`.
- **Reject**: read from the agent's address history; some spent input's payment
  credential is `owner`.
- **Approve**: read from the wallet's address history; it spends the wallet's
  state UTxO (the input holding the wallet NFT), some spent input's payment
  credential is `owner`, its scripts did not fail, and it pays the intent's
  `to` at least the intent's `amount`. (The validator only releases the state
  UTxO through `ApprovedSpend` signed by the owner or `AgentSpend` signed by
  the agent; the owner input rules out the agent.)
- **Agent payment reason**: shown only for a transaction that spends the state
  UTxO with an input of `agent`.
- Messages for another wallet (`wallet` differs), of another version, or
  malformed are ignored. An intent's first authentic resolution wins; the SDK
  refuses to approve or reject an intent that is not pending.

Reading uses each provider's address transaction list (newest first, a bounded
number of pages: 3 pages of 50 by default) and, for the transactions there,
their metadata, inputs and outputs:

| Provider | Address history | Metadata | Inputs / outputs | Script validity |
|----------|-----------------|----------|------------------|-----------------|
| Yaci Store (local devnet) | `GET addresses/{a}/transactions` | `GET txs/{h}/metadata` | `GET txs/{h}/utxos` | `invalid` in `GET txs/{h}` |
| Blockfrost, Demeter | same | same | same (`collateral` / `reference` inputs dropped) | `valid_contract` in `GET txs/{h}` |
| Koios | `POST address_txs` | `POST tx_metadata` | `POST tx_info` (`_inputs`, `_assets`) | `plutus_contracts[].valid_contract` |

### Limits of the intent protocol

- **Public.** Metadata is public and permanent: every reason, payee and amount
  can be read by anyone. Reasons must not contain secrets or personal data.
- **Costs.** An intent costs the agent one transaction fee (about 0.17 ADA); a
  reject costs the owner a fee and sends 1 ADA to the agent; approve and agent
  payments carry a few hundred bytes more of metadata (a slightly higher fee).
- **Bounded history.** Only the newest transactions of each address are read.
  An intent older than that window is not listed; approving it by id still
  works (it is read directly), but its status cannot be checked then.
- **Current keys.** Authentication uses the agent and owner keys of the current
  datum. After the owner changes the agent (`UpdatePolicy`), the old agent's
  intents no longer count, and the agent's address must be updated where it is
  recorded (`agentAddress` in the deployment).
- **Agent address.** The agent's bech32 address (payment and stake part) is
  needed to read its history: the datum only holds its key hash. The SDK takes
  it from the deployment (`agentAddress`) or, for the agent, from its own
  wallet.
- **Not enforced on-chain.** The validator does not read metadata. An approve
  is an ordinary `ApprovedSpend`; the link to the intent is the SDK's check
  before building it and the readers' check afterwards.

## Invariants

1. **Uniqueness.** At most one NFT ever exists per wallet: minting requires
   spending `seed`, and exactly `+1` is minted.
2. **State integrity.** The NFT stays at the wallet address with a valid
   `WalletDatum` until the owner closes the wallet by burning it. Only
   `UpdatePolicy` (owner) changes policy fields; `AgentSpend` changes only
   `window_start` and `spent_in_window`.
3. **Agent bounds.** Without the owner's signature, the wallet loses at most
   `max_per_tx` per transaction and `max_per_window` per window, only to
   whitelisted addresses, only before `agent_valid_until`, and only while
   neither the wallet nor the protocol is paused.
4. **Exact accounting.** Every spend that keeps the wallet open leaves exactly
   `input - amount` lovelace in the continuation, and the payee receives at
   least `amount`.
5. **No double satisfaction.** A transaction that spends the wallet spends no
   other script input.
6. **Blacklist.** No transaction that spends a wallet UTxO pays a blacklisted
   address or payment credential, and no value leaves through deposits,
   proposals or treasury donations.
7. **No dust or free contention.** Deposits must add lovelace and cannot add
   tokens.
8. **Loose UTxOs are recoverable.** Any UTxO at the address without the NFT
   (with or without a datum) can be swept by the owner, and only by the owner
   recorded in the state datum.

## Limits

- **Blacklist vs owner.** The owner can `Withdraw` and then pay anyone in
  another transaction. The blacklist guards against mistakes and compromised
  front-ends, not against the owner.
- **Time.** The validator only sees the validity range; the node guarantees
  that the current time is within `[lower, upper]`. Because the window resets
  from `lower`, the agent can start a new window up to 10 minutes earlier than
  the real elapsed time.
- **Double pause.** `paused` is per wallet and immediate (owner `UpdatePolicy`).
  Settings `pause_protocol` is global, subject to the propose/apply delay, and
  only stops the agent.
- **Throughput.** One state UTxO means one wallet transaction per block. Anyone
  can contend for the state UTxO with a `Deposit`, but each costs a fee plus at
  least one lovelace.
- **ADA only.** The MVP holds and pays lovelace only; the state UTxO cannot
  carry other tokens.
- **Approved spends do not count.** `ApprovedSpend` leaves `spent_in_window`
  unchanged.
- **Fees and collateral** are paid by the signer's own UTxOs; the agent needs
  some ADA of its own.
- The contracts-library is pre-release and not audited; versions are pinned.

## Implementation

- Validator: `on-chain/validators/agent_wallet.ak`; types in
  `on-chain/lib/agent_wallet/types.ak`; predicates in
  `on-chain/lib/agent_wallet/checks.ak`.
- Compiled validators: `blueprint/plutus.json` (`agent_wallet.agent_wallet.mint`
  / `.spend`).
- Off-chain intent protocol: `off-chain/src/intents.ts`; SDK in
  `off-chain/src/agent-wallet.ts`; the agent's MCP server in `mcp/`.
