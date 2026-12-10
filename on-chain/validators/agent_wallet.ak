use agent_wallet/checks.{
  continuation, find_state_output, finite_bounds, is_blacklisted, next_window,
  not_blacklisted, pays_at_least, signed_by, single_script_input, valid_datum,
}
use agent_wallet/types.{
  AgentSpend, ApprovedSpend, BurnWallet, Deposit, MintAction, MintWallet,
  SpendAction, Sweep, UpdatePolicy, WalletDatum, Withdraw, max_list_len,
  max_validity_ms,
}
use aiken/collection/dict
use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use aiken/interval
use cardano/address.{Address, Script}
use cardano/assets.{
  AssetName, PolicyId, from_asset, from_lovelace, lovelace_of, quantity_of,
  without_lovelace,
}
use cardano/certificate.{RegisterCredential}
use cardano/transaction.{
  Datum, InlineDatum, Input, NoDatum, Output, OutputReference, Transaction,
  find_input, placeholder,
}
use contracts_library/dao/utils.{token_name_from_ref}
use helpers.{
  agent_address, agent_vkh, base_datum, denied_address,
  denied_other_stake_address, key_input, mock_output_reference, owner_address,
  owner_vkh, pay, shop_address, stake_vkh, state_input, state_output, state_ref,
  stranger_address, stranger_vkh, test_policy_id, test_settings_policy,
  test_settings_token_name, tx_lower, tx_upper, wallet_address, wallet_balance,
  wallet_nft, wallet_output, wallet_policy, wallet_seed, wallet_tx, wallet_value,
  with_settings,
}
use protocol_settings

// Agent wallet: a wallet whose funds an AI agent can spend under a policy set
// by the owner (whitelist, blacklist, per-transaction and per-window limits,
// expiry, pause).
//
// A single script serves as both the minting policy of the wallet NFT and the
// spending validator of the wallet address, so the NFT policy id, the script
// hash and the address payment credential are the same. The UTxO holding the
// NFT carries the wallet state in its inline datum; any other UTxO at the
// address is loose and can only be swept by the owner.
//
// `seed` makes each wallet a distinct script (one-shot NFT). The Settings
// instance used as a global kill switch for the agent is fixed by
// `settings_policy` / `settings_token_name`, never by a datum or redeemer.
validator agent_wallet(
  seed: OutputReference,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) {
  mint(redeemer: MintAction, policy_id: PolicyId, tx: Transaction) {
    let name = token_name_from_ref(seed)
    let minted = tx.mint
      |> assets.tokens(policy_id)
      |> dict.to_pairs()
    when redeemer is {
      MintWallet -> {
        // One-shot: the seed UTxO can only be spent once.
        expect list.any(tx.inputs, fn(input) { input.output_reference == seed })
        expect minted == [Pair(name, 1)]
        expect  
            Some(Output {
              address,
              value,
              datum: InlineDatum(raw),
              reference_script: None,
            })
          = list.find(
          tx.outputs,
          fn(output) { quantity_of(output.value, policy_id, name) > 0 },
        )
        expect state: WalletDatum = raw
        and {
          address.payment_credential == Script(policy_id),
          // ADA only: the state UTxO holds lovelace and the NFT, nothing else.
          without_lovelace(value) == from_asset(policy_id, name, 1),
          valid_datum(state),
          state.spent_in_window == 0,
        }
      }
      // Only reachable through a total `Withdraw`, which spends the state UTxO
      // and leaves no continuation.
      BurnWallet -> and {
          minted == [Pair(name, -1)],
          list.any(
            tx.inputs,
            fn(input) {
              and {
                input.output.address.payment_credential == Script(policy_id),
                quantity_of(input.output.value, policy_id, name) == 1,
              }
            },
          ),
        }
    }
  }

  spend(
    datum: Option<Data>,
    redeemer: SpendAction,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(Input { output: own, .. }) = find_input(tx.inputs, own_ref)
    expect Script(policy) = own.address.payment_credential
    let wallet = Script(policy)
    let name = token_name_from_ref(seed)
    // Anti double satisfaction: this is the only script input of the tx.
    expect single_script_input(tx, own_ref)
    if quantity_of(own.value, policy, name) == 1 {
      // The state UTxO: its datum was checked at mint and on every
      // continuation, so it is a valid `WalletDatum`.
      expect Some(raw) = datum
      expect state: WalletDatum = raw
      expect not_blacklisted(tx, wallet, state.blacklist)
      let own_lovelace = lovelace_of(own.value)
      when redeemer is {
        AgentSpend { to, amount } -> {
          expect Some((lower, upper)) = finite_bounds(tx.validity_range)
          expect Some((window_start, spent_in_window)) = next_window(
            state,
            lower,
            amount,
          )
          // Read only here: a missing Settings reference input must never
          // block the owner.
          let settings = protocol_settings.read(
            tx,
            settings_policy,
            settings_token_name,
          )
          let next: Data = WalletDatum {
            ..state,
            window_start,
            spent_in_window,
          }
          and {
            !state.paused,
            !settings.pause_protocol,
            signed_by(tx, state.agent),
            upper <= state.agent_valid_until,
            upper - lower <= max_validity_ms,
            list.has(state.whitelist, to),
            !is_blacklisted(to, state.blacklist),
            to.payment_credential != wallet,
            amount > 0,
            amount <= state.max_per_tx,
            pays_at_least(tx.outputs, to, amount),
            continuation(tx, own, policy, name, own_lovelace - amount, next),
          }
        }
        ApprovedSpend { to, amount } -> and {
            signed_by(tx, state.owner),
            !is_blacklisted(to, state.blacklist),
            to.payment_credential != wallet,
            amount > 0,
            pays_at_least(tx.outputs, to, amount),
            continuation(tx, own, policy, name, own_lovelace - amount, raw),
          }
        UpdatePolicy -> {
          expect Some((lovelace, new_raw)) = find_state_output(
            tx.outputs,
            own,
            policy,
            name,
          )
          expect new_state: WalletDatum = new_raw
          and {
            signed_by(tx, state.owner),
            // Lovelace may only grow (a larger datum can need more min-ADA).
            lovelace >= own_lovelace,
            valid_datum(new_state),
          }
        }
        Withdraw { amount } -> and {
            signed_by(tx, state.owner),
            amount > 0,
            if amount == own_lovelace {
              // Total: close the wallet by burning its NFT.
              dict.to_pairs(assets.tokens(tx.mint, policy)) == [Pair(name, -1)]
            } else {
              and {
                amount < own_lovelace,
                continuation(tx, own, policy, name, own_lovelace - amount, raw),
              }
            },
          }
        Deposit -> {
          expect Some((lovelace, new_raw)) = find_state_output(
            tx.outputs,
            own,
            policy,
            name,
          )
          // Strict increase: +0 deposits would let anyone contend for the
          // state UTxO for free; `state_output` keeps non-ADA assets
          // identical, so no tokens can be added.
          lovelace > own_lovelace && new_raw == raw
        }
        Sweep -> False
      }
    } else {
      // A loose UTxO at the wallet address. Its datum may be missing or
      // arbitrary, so it is never trusted: the owner comes from the state
      // UTxO, which must be a reference input.
      expect Sweep = redeemer
      expect Some(Input { output: state_utxo, .. }) = list.find(
        tx.reference_inputs,
        fn(input) {
          and {
            input.output.address.payment_credential == wallet,
            quantity_of(input.output.value, policy, name) == 1,
          }
        },
      )
      expect InlineDatum(state_raw) = state_utxo.datum
      expect state: WalletDatum = state_raw
      signed_by(tx, state.owner) && not_blacklisted(tx, wallet, state.blacklist)
    }
  }

  else(_) {
    fail
  }
}

// --------------------------------- TESTS --------------------------------------
// ------------------------------------------------------------------------------

fn run_spend(
  datum: Option<Data>,
  redeemer: SpendAction,
  own_ref: OutputReference,
  tx: Transaction,
) -> Bool {
  agent_wallet.spend(
    wallet_seed(),
    test_settings_policy,
    test_settings_token_name,
    datum,
    redeemer,
    own_ref,
    tx,
  )
}

/// Spend the wallet state UTxO holding `datum`.
fn spend_state(
  datum: WalletDatum,
  redeemer: SpendAction,
  tx: Transaction,
) -> Bool {
  let raw: Data = datum
  run_spend(Some(raw), redeemer, state_ref(), tx)
}

fn run_mint(redeemer: MintAction, tx: Transaction) -> Bool {
  agent_wallet.mint(
    wallet_seed(),
    test_settings_policy,
    test_settings_token_name,
    redeemer,
    wallet_policy,
    tx,
  )
}

fn fee_input() -> Input {
  key_input(agent_address(), 2, 5_000_000)
}

fn owner_fee_input() -> Input {
  key_input(owner_address(), 3, 5_000_000)
}

/// An `AgentSpend` of `amount` to `to`, with the continuation datum `next`.
fn agent_tx(
  datum: WalletDatum,
  to: Address,
  amount: Int,
  next: WalletDatum,
) -> Transaction {
  wallet_tx(
    [state_input(datum, wallet_balance), fee_input()],
    [state_output(next, wallet_balance - amount), pay(to, amount)],
    [agent_vkh],
  )
}

/// The continuation datum of an in-window agent spend of `amount`.
fn spent(datum: WalletDatum, amount: Int) -> WalletDatum {
  WalletDatum { ..datum, spent_in_window: datum.spent_in_window + amount }
}

// ---- AgentSpend --------------------------------------------------------------

test agent_spend_ok() {
  let d = base_datum()
  spend_state(
    d,
    AgentSpend { to: shop_address(), amount: 10_000_000 },
    agent_tx(d, shop_address(), 10_000_000, spent(d, 10_000_000)),
  )
}

test agent_spend_fails_over_max_per_tx() fail {
  let d = base_datum()
  spend_state(
    d,
    AgentSpend { to: shop_address(), amount: 10_000_001 },
    agent_tx(d, shop_address(), 10_000_001, spent(d, 10_000_001)),
  )
}

test agent_spend_fails_over_window() fail {
  let d = WalletDatum { ..base_datum(), spent_in_window: 15_000_000 }
  spend_state(
    d,
    AgentSpend { to: shop_address(), amount: 10_000_000 },
    agent_tx(d, shop_address(), 10_000_000, spent(d, 10_000_000)),
  )
}

test agent_spend_window_reset_ok() {
  // The window [0, 3_600_000) has elapsed when the tx starts at 4_000_000.
  let d = WalletDatum {
    ..base_datum(),
    spent_in_window: 20_000_000,
    agent_valid_until: 5_000_000,
  }
  let next = WalletDatum {
    ..d,
    window_start: 4_000_000,
    spent_in_window: 10_000_000,
  }
  let tx = Transaction {
    ..agent_tx(d, shop_address(), 10_000_000, next),
    validity_range: interval.between(4_000_000, 4_300_000),
  }
  spend_state(d, AgentSpend { to: shop_address(), amount: 10_000_000 }, tx)
}

test agent_spend_fails_window_reset_with_stale_counter() fail {
  // On reset the counter must restart at `amount`, not keep accumulating.
  let d = WalletDatum { ..base_datum(), agent_valid_until: 5_000_000 }
  let next = WalletDatum { ..d, window_start: 4_000_000, spent_in_window: 0 }
  let tx = Transaction {
    ..agent_tx(d, shop_address(), 10_000_000, next),
    validity_range: interval.between(4_000_000, 4_300_000),
  }
  spend_state(d, AgentSpend { to: shop_address(), amount: 10_000_000 }, tx)
}

test agent_spend_fails_window_not_elapsed() fail {
  // Claiming a reset while the window is still open.
  let d = WalletDatum { ..base_datum(), spent_in_window: 20_000_000 }
  let next = WalletDatum {
    ..d,
    window_start: tx_lower,
    spent_in_window: 10_000_000,
  }
  spend_state(
    d,
    AgentSpend { to: shop_address(), amount: 10_000_000 },
    agent_tx(d, shop_address(), 10_000_000, next),
  )
}

test agent_spend_fails_reset_over_window_limit() fail {
  // max_per_tx above max_per_window: a fresh window still caps the amount.
  let d = WalletDatum {
    ..base_datum(),
    max_per_tx: 30_000_000,
    agent_valid_until: 5_000_000,
  }
  let next = WalletDatum {
    ..d,
    window_start: 4_000_000,
    spent_in_window: 25_000_000,
  }
  let tx = Transaction {
    ..agent_tx(d, shop_address(), 25_000_000, next),
    validity_range: interval.between(4_000_000, 4_300_000),
  }
  spend_state(d, AgentSpend { to: shop_address(), amount: 25_000_000 }, tx)
}

test agent_spend_fails_zero_amount() fail {
  let d = base_datum()
  spend_state(
    d,
    AgentSpend { to: shop_address(), amount: 0 },
    agent_tx(d, shop_address(), 0, d),
  )
}

test agent_spend_fails_not_whitelisted() fail {
  let d = base_datum()
  spend_state(
    d,
    AgentSpend { to: stranger_address(), amount: 1_000_000 },
    agent_tx(d, stranger_address(), 1_000_000, spent(d, 1_000_000)),
  )
}

test agent_spend_fails_whitelisted_with_other_stake() fail {
  // The whitelist matches exact addresses.
  let to = shop_address() |> address.with_delegation_key(stake_vkh)
  let d = base_datum()
  spend_state(
    d,
    AgentSpend { to, amount: 1_000_000 },
    agent_tx(d, to, 1_000_000, spent(d, 1_000_000)),
  )
}

test agent_spend_fails_blacklisted() fail {
  // Listed in both: the blacklist wins.
  let d = WalletDatum {
    ..base_datum(),
    whitelist: [shop_address(), denied_address()],
  }
  spend_state(
    d,
    AgentSpend { to: denied_address(), amount: 1_000_000 },
    agent_tx(d, denied_address(), 1_000_000, spent(d, 1_000_000)),
  )
}

test agent_spend_fails_change_to_blacklisted_key_other_stake() fail {
  // The payee is fine, but an extra output reaches the blacklisted key
  // through an address with a different stake part.
  let d = base_datum()
  let base = agent_tx(d, shop_address(), 1_000_000, spent(d, 1_000_000))
  let tx = Transaction {
    ..base,
    outputs: list.concat(
      base.outputs,
      [pay(denied_other_stake_address(), 2_000_000)],
    ),
  }
  spend_state(d, AgentSpend { to: shop_address(), amount: 1_000_000 }, tx)
}

test agent_spend_fails_paused() fail {
  let d = WalletDatum { ..base_datum(), paused: True }
  spend_state(
    d,
    AgentSpend { to: shop_address(), amount: 1_000_000 },
    agent_tx(d, shop_address(), 1_000_000, spent(d, 1_000_000)),
  )
}

test agent_spend_fails_global_kill_switch() fail {
  let d = base_datum()
  let tx = agent_tx(d, shop_address(), 1_000_000, spent(d, 1_000_000))
    |> with_settings(True)
  spend_state(d, AgentSpend { to: shop_address(), amount: 1_000_000 }, tx)
}

test agent_spend_fails_without_settings_reference() fail {
  let d = base_datum()
  let tx = Transaction {
    ..agent_tx(d, shop_address(), 1_000_000, spent(d, 1_000_000)),
    reference_inputs: [],
  }
  spend_state(d, AgentSpend { to: shop_address(), amount: 1_000_000 }, tx)
}

test agent_spend_fails_agent_expired() fail {
  let d = WalletDatum { ..base_datum(), agent_valid_until: tx_upper - 1 }
  spend_state(
    d,
    AgentSpend { to: shop_address(), amount: 1_000_000 },
    agent_tx(d, shop_address(), 1_000_000, spent(d, 1_000_000)),
  )
}

test agent_spend_fails_range_too_wide() fail {
  let d = base_datum()
  let tx = Transaction {
    ..agent_tx(d, shop_address(), 1_000_000, spent(d, 1_000_000)),
    validity_range: interval.between(tx_lower, tx_lower + max_validity_ms + 1),
  }
  spend_state(d, AgentSpend { to: shop_address(), amount: 1_000_000 }, tx)
}

test agent_spend_fails_infinite_upper_bound() fail {
  let d = base_datum()
  let tx = Transaction {
    ..agent_tx(d, shop_address(), 1_000_000, spent(d, 1_000_000)),
    validity_range: interval.after(tx_lower),
  }
  spend_state(d, AgentSpend { to: shop_address(), amount: 1_000_000 }, tx)
}

test agent_spend_fails_infinite_lower_bound() fail {
  let d = base_datum()
  let tx = Transaction {
    ..agent_tx(d, shop_address(), 1_000_000, spent(d, 1_000_000)),
    validity_range: interval.before(tx_upper),
  }
  spend_state(d, AgentSpend { to: shop_address(), amount: 1_000_000 }, tx)
}

test agent_spend_fails_without_agent_signature() fail {
  let d = base_datum()
  let tx = Transaction {
    ..agent_tx(d, shop_address(), 1_000_000, spent(d, 1_000_000)),
    extra_signatories: [owner_vkh],
  }
  spend_state(d, AgentSpend { to: shop_address(), amount: 1_000_000 }, tx)
}

test agent_spend_fails_datum_tampered() fail {
  // The agent raises its own limit in the continuation.
  let d = base_datum()
  let next = WalletDatum { ..spent(d, 1_000_000), max_per_tx: 90_000_000 }
  spend_state(
    d,
    AgentSpend { to: shop_address(), amount: 1_000_000 },
    agent_tx(d, shop_address(), 1_000_000, next),
  )
}

test agent_spend_fails_counter_not_updated() fail {
  let d = base_datum()
  spend_state(
    d,
    AgentSpend { to: shop_address(), amount: 1_000_000 },
    agent_tx(d, shop_address(), 1_000_000, d),
  )
}

test agent_spend_fails_payee_underpaid() fail {
  let d = base_datum()
  let tx = wallet_tx(
    [state_input(d, wallet_balance), fee_input()],
    [
      state_output(spent(d, 5_000_000), wallet_balance - 5_000_000),
      pay(shop_address(), 1_000_000),
      pay(agent_address(), 4_000_000),
    ],
    [agent_vkh],
  )
  spend_state(d, AgentSpend { to: shop_address(), amount: 5_000_000 }, tx)
}

test agent_spend_fails_wallet_loses_more_than_amount() fail {
  let d = base_datum()
  let tx = wallet_tx(
    [state_input(d, wallet_balance), fee_input()],
    [
      state_output(spent(d, 1_000_000), wallet_balance - 50_000_000),
      pay(shop_address(), 1_000_000),
      pay(agent_address(), 49_000_000),
    ],
    [agent_vkh],
  )
  spend_state(d, AgentSpend { to: shop_address(), amount: 1_000_000 }, tx)
}

test agent_spend_fails_continuation_without_nft() fail {
  let d = base_datum()
  let tx = wallet_tx(
    [state_input(d, wallet_balance), fee_input()],
    [
      wallet_output(
        spent(d, 1_000_000),
        from_lovelace(wallet_balance - 1_000_000),
      ),
      pay(shop_address(), 1_000_000),
      Output {
        ..pay(agent_address(), 2_000_000),
        value: wallet_value(2_000_000),
      },
    ],
    [agent_vkh],
  )
  spend_state(d, AgentSpend { to: shop_address(), amount: 1_000_000 }, tx)
}

test agent_spend_fails_continuation_other_address() fail {
  // Same script, but the agent redirects the stake part.
  let d = base_datum()
  let tx = wallet_tx(
    [state_input(d, wallet_balance), fee_input()],
    [
      Output {
        ..state_output(spent(d, 1_000_000), wallet_balance - 1_000_000),
        address: wallet_address() |> address.with_delegation_key(agent_vkh),
      },
      pay(shop_address(), 1_000_000),
    ],
    [agent_vkh],
  )
  spend_state(d, AgentSpend { to: shop_address(), amount: 1_000_000 }, tx)
}

// ---- Double satisfaction -----------------------------------------------------

test agent_spend_fails_with_second_wallet_input() fail {
  // Another wallet (another script) spent in the same tx: one 1 ADA output
  // must not satisfy both wallets' `AgentSpend`.
  let d = base_datum()
  let other = Input {
    output_reference: mock_output_reference(7),
    output: Output {
      ..state_output(d, wallet_balance),
      address: address.from_script(test_policy_id),
    },
  }
  let base = agent_tx(d, shop_address(), 1_000_000, spent(d, 1_000_000))
  let tx = Transaction { ..base, inputs: [other, ..base.inputs] }
  spend_state(d, AgentSpend { to: shop_address(), amount: 1_000_000 }, tx)
}

test agent_spend_fails_with_loose_own_input() fail {
  // A loose UTxO of the same wallet spent alongside the state UTxO.
  let d = base_datum()
  let loose = Input {
    output_reference: mock_output_reference(8),
    output: pay(wallet_address(), 3_000_000),
  }
  let base = agent_tx(d, shop_address(), 1_000_000, spent(d, 1_000_000))
  let tx = Transaction { ..base, inputs: [loose, ..base.inputs] }
  spend_state(d, AgentSpend { to: shop_address(), amount: 1_000_000 }, tx)
}

// ---- ApprovedSpend -----------------------------------------------------------

fn approved_tx(datum: WalletDatum, to: Address, amount: Int) -> Transaction {
  wallet_tx(
    [state_input(datum, wallet_balance), owner_fee_input()],
    [state_output(datum, wallet_balance - amount), pay(to, amount)],
    [owner_vkh],
  )
}

test approved_spend_to_unlisted_ok() {
  // Not whitelisted and above every agent limit.
  let d = base_datum()
  spend_state(
    d,
    ApprovedSpend { to: stranger_address(), amount: 50_000_000 },
    approved_tx(d, stranger_address(), 50_000_000),
  )
}

test approved_spend_fails_to_blacklisted() fail {
  let d = base_datum()
  spend_state(
    d,
    ApprovedSpend { to: denied_address(), amount: 1_000_000 },
    approved_tx(d, denied_address(), 1_000_000),
  )
}

test approved_spend_fails_to_blacklisted_key_other_stake() fail {
  let d = base_datum()
  spend_state(
    d,
    ApprovedSpend { to: denied_other_stake_address(), amount: 1_000_000 },
    approved_tx(d, denied_other_stake_address(), 1_000_000),
  )
}

test approved_spend_fails_without_owner_signature() fail {
  let d = base_datum()
  let tx = Transaction {
    ..approved_tx(d, stranger_address(), 1_000_000),
    extra_signatories: [agent_vkh],
  }
  spend_state(
    d,
    ApprovedSpend { to: stranger_address(), amount: 1_000_000 },
    tx,
  )
}

test approved_spend_fails_datum_changed() fail {
  let d = base_datum()
  let tx = wallet_tx(
    [state_input(d, wallet_balance), owner_fee_input()],
    [
      state_output(
        WalletDatum { ..d, spent_in_window: 0 },
        wallet_balance - 1_000_000,
      ),
      pay(stranger_address(), 1_000_000),
    ],
    [owner_vkh],
  )
  spend_state(
    d,
    ApprovedSpend { to: stranger_address(), amount: 1_000_000 },
    tx,
  )
}

// ---- UpdatePolicy ------------------------------------------------------------

fn update_tx(datum: WalletDatum, next: Output) -> Transaction {
  wallet_tx(
    [state_input(datum, wallet_balance), owner_fee_input()],
    [next],
    [owner_vkh],
  )
}

test update_policy_pause_ok() {
  let d = base_datum()
  let next = WalletDatum { ..d, paused: True, whitelist: [stranger_address()] }
  spend_state(d, UpdatePolicy, update_tx(d, state_output(next, wallet_balance)))
}

test update_policy_fails_without_owner_signature() fail {
  let d = base_datum()
  let next = WalletDatum { ..d, max_per_tx: 90_000_000 }
  let tx = Transaction {
    ..update_tx(d, state_output(next, wallet_balance)),
    extra_signatories: [agent_vkh],
  }
  spend_state(d, UpdatePolicy, tx)
}

test update_policy_fails_invalid_datum() fail {
  let d = base_datum()
  let next = WalletDatum {
    ..d,
    whitelist: list.repeat(shop_address(), max_list_len + 1),
  }
  spend_state(d, UpdatePolicy, update_tx(d, state_output(next, wallet_balance)))
}

test update_policy_fails_negative_limit() fail {
  let d = base_datum()
  let next = WalletDatum { ..d, max_per_window: -1 }
  spend_state(d, UpdatePolicy, update_tx(d, state_output(next, wallet_balance)))
}

test update_policy_fails_moving_nft() fail {
  let d = base_datum()
  let moved = Output {
    ..state_output(d, wallet_balance),
    address: owner_address(),
  }
  spend_state(d, UpdatePolicy, update_tx(d, moved))
}

test update_policy_fails_taking_lovelace() fail {
  let d = base_datum()
  spend_state(
    d,
    UpdatePolicy,
    update_tx(d, state_output(d, wallet_balance - 1_000_000)),
  )
}

// ---- Withdraw ----------------------------------------------------------------

test withdraw_partial_ok() {
  let d = base_datum()
  let tx = wallet_tx(
    [state_input(d, wallet_balance), owner_fee_input()],
    [
      state_output(d, wallet_balance - 40_000_000),
      pay(owner_address(), 40_000_000),
    ],
    [owner_vkh],
  )
  spend_state(d, Withdraw { amount: 40_000_000 }, tx)
}

fn close_tx(datum: WalletDatum, burn: Int) -> Transaction {
  Transaction {
    ..wallet_tx(
      [state_input(datum, wallet_balance), owner_fee_input()],
      [pay(owner_address(), wallet_balance)],
      [owner_vkh],
    ),
    mint: assets.from_asset(wallet_policy, wallet_nft(), burn),
  }
}

test withdraw_total_with_burn_ok() {
  let d = base_datum()
  let tx = close_tx(d, -1)
  spend_state(d, Withdraw { amount: wallet_balance }, tx) && run_mint(
    BurnWallet,
    tx,
  )
}

test withdraw_total_fails_without_burn() fail {
  let d = base_datum()
  let tx = Transaction {
    ..close_tx(d, -1),
    mint: assets.zero,
    outputs: [
      Output {
        ..pay(owner_address(), wallet_balance),
        value: wallet_value(wallet_balance),
      },
    ],
  }
  spend_state(d, Withdraw { amount: wallet_balance }, tx)
}

test withdraw_fails_without_owner_signature() fail {
  let d = base_datum()
  let tx = Transaction { ..close_tx(d, -1), extra_signatories: [agent_vkh] }
  spend_state(d, Withdraw { amount: wallet_balance }, tx)
}

test withdraw_partial_fails_datum_changed() fail {
  let d = base_datum()
  let tx = wallet_tx(
    [state_input(d, wallet_balance), owner_fee_input()],
    [
      state_output(
        WalletDatum { ..d, agent: owner_vkh },
        wallet_balance - 40_000_000,
      ),
      pay(owner_address(), 40_000_000),
    ],
    [owner_vkh],
  )
  spend_state(d, Withdraw { amount: 40_000_000 }, tx)
}

test withdraw_fails_with_hidden_outflow() fail {
  // A deposit-taking certificate could route funds outside the outputs.
  let d = base_datum()
  let tx = Transaction {
    ..close_tx(d, -1),
    certificates: [
      RegisterCredential {
        credential: address.VerificationKey(stranger_vkh),
        deposit: Never,
      },
    ],
  }
  spend_state(d, Withdraw { amount: wallet_balance }, tx)
}

// ---- Deposit -----------------------------------------------------------------

fn deposit_tx(datum: WalletDatum, next: Output) -> Transaction {
  wallet_tx(
    [
      state_input(datum, wallet_balance),
      key_input(stranger_address(), 4, 50_000_000),
    ],
    [next],
    [],
  )
}

test deposit_ok() {
  let d = base_datum()
  spend_state(
    d,
    Deposit,
    deposit_tx(d, state_output(d, wallet_balance + 20_000_000)),
  )
}

test deposit_fails_zero() fail {
  let d = base_datum()
  spend_state(d, Deposit, deposit_tx(d, state_output(d, wallet_balance)))
}

test deposit_fails_adding_tokens() fail {
  let d = base_datum()
  let next = wallet_output(
    d,
    wallet_value(wallet_balance + 20_000_000)
      |> assets.add(test_policy_id, "junk", 1),
  )
  spend_state(d, Deposit, deposit_tx(d, next))
}

test deposit_fails_datum_changed() fail {
  let d = base_datum()
  let next = state_output(
    WalletDatum { ..d, agent: stranger_vkh },
    wallet_balance + 20_000_000,
  )
  spend_state(d, Deposit, deposit_tx(d, next))
}

// ---- Sweep -------------------------------------------------------------------

fn loose_ref() -> OutputReference {
  mock_output_reference(5)
}

fn loose_input(datum: Datum) -> Input {
  Input {
    output_reference: loose_ref(),
    output: Output { ..pay(wallet_address(), 3_000_000), datum },
  }
}

/// Sweep a loose UTxO, with the state UTxO (holding `state`) as reference.
fn sweep_tx(
  state: WalletDatum,
  loose: Input,
  signers: List<VerificationKeyHash>,
) -> Transaction {
  Transaction {
    ..wallet_tx(
      [loose, owner_fee_input()],
      [pay(owner_address(), 3_000_000)],
      signers,
    ),
    reference_inputs: [state_input(state, wallet_balance)],
  }
}

test sweep_without_datum_ok() {
  run_spend(
    None,
    Sweep,
    loose_ref(),
    sweep_tx(base_datum(), loose_input(NoDatum), [owner_vkh]),
  )
}

test sweep_with_junk_datum_ok() {
  let junk: Data = "junk"
  run_spend(
    Some(junk),
    Sweep,
    loose_ref(),
    sweep_tx(base_datum(), loose_input(InlineDatum(junk)), [owner_vkh]),
  )
}

test sweep_fails_without_owner_signature() fail {
  run_spend(
    None,
    Sweep,
    loose_ref(),
    sweep_tx(base_datum(), loose_input(NoDatum), [agent_vkh]),
  )
}

test sweep_fails_without_state_reference() fail {
  let tx = Transaction {
    ..sweep_tx(base_datum(), loose_input(NoDatum), [owner_vkh]),
    reference_inputs: [],
  }
  run_spend(None, Sweep, loose_ref(), tx)
}

test sweep_fails_trusting_loose_datum() fail {
  // The loose UTxO claims the stranger as owner; only the state datum counts.
  let fake: Data = WalletDatum { ..base_datum(), owner: stranger_vkh }
  run_spend(
    Some(fake),
    Sweep,
    loose_ref(),
    sweep_tx(base_datum(), loose_input(InlineDatum(fake)), [stranger_vkh]),
  )
}

test sweep_fails_on_state_utxo() fail {
  let d = base_datum()
  let tx = wallet_tx(
    [state_input(d, wallet_balance), owner_fee_input()],
    [pay(owner_address(), wallet_balance)],
    [owner_vkh],
  )
  spend_state(d, Sweep, tx)
}

test sweep_fails_to_blacklisted() fail {
  let tx = Transaction {
    ..sweep_tx(base_datum(), loose_input(NoDatum), [owner_vkh]),
    outputs: [pay(denied_other_stake_address(), 3_000_000)],
  }
  run_spend(None, Sweep, loose_ref(), tx)
}

// ---- Mint --------------------------------------------------------------------

fn initial_datum() -> WalletDatum {
  WalletDatum { ..base_datum(), spent_in_window: 0 }
}

fn mint_tx(seed_spent: Bool, quantity: Int, out: Output) -> Transaction {
  let seed_input = Input {
    output_reference: if seed_spent {
      wallet_seed()
    } else {
      mock_output_reference(6)
    },
    output: pay(owner_address(), 200_000_000),
  }
  Transaction {
    ..placeholder,
    inputs: [seed_input],
    outputs: [out],
    mint: assets.from_asset(wallet_policy, wallet_nft(), quantity),
  }
}

test mint_wallet_ok() {
  run_mint(
    MintWallet,
    mint_tx(True, 1, state_output(initial_datum(), wallet_balance)),
  )
}

test mint_fails_without_seed() fail {
  run_mint(
    MintWallet,
    mint_tx(False, 1, state_output(initial_datum(), wallet_balance)),
  )
}

test mint_fails_quantity_two() fail {
  let out = wallet_output(
    initial_datum(),
    from_lovelace(wallet_balance) |> assets.add(wallet_policy, wallet_nft(), 2),
  )
  run_mint(MintWallet, mint_tx(True, 2, out))
}

test mint_fails_extra_token_under_policy() fail {
  let base = mint_tx(True, 1, state_output(initial_datum(), wallet_balance))
  let tx = Transaction {
    ..base,
    mint: base.mint |> assets.add(wallet_policy, "extra", 1),
  }
  run_mint(MintWallet, tx)
}

test mint_fails_nonzero_counter() fail {
  run_mint(
    MintWallet,
    mint_tx(True, 1, state_output(base_datum(), wallet_balance)),
  )
}

test mint_fails_list_too_long() fail {
  let d = WalletDatum {
    ..initial_datum(),
    blacklist: list.repeat(denied_address(), max_list_len + 1),
  }
  run_mint(MintWallet, mint_tx(True, 1, state_output(d, wallet_balance)))
}

test mint_fails_output_not_at_wallet() fail {
  let out = Output {
    ..state_output(initial_datum(), wallet_balance),
    address: owner_address(),
  }
  run_mint(MintWallet, mint_tx(True, 1, out))
}

test mint_fails_with_extra_tokens_in_state() fail {
  let out = wallet_output(
    initial_datum(),
    wallet_value(wallet_balance) |> assets.add(test_policy_id, "junk", 1),
  )
  run_mint(MintWallet, mint_tx(True, 1, out))
}

test burn_fails_without_state_input() fail {
  let tx = Transaction {
    ..placeholder,
    inputs: [owner_fee_input()],
    mint: assets.from_asset(wallet_policy, wallet_nft(), -1),
  }
  run_mint(BurnWallet, tx)
}

test burn_fails_quantity_two() fail {
  let tx = close_tx(base_datum(), -2)
  run_mint(BurnWallet, tx)
}
