//// Agent wallet: pure predicates used by the `agent_wallet` validator.

use agent_wallet/types.{WalletDatum, max_list_len}
use aiken/builtin
use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use aiken/interval.{Finite}
use cardano/address.{Address, Credential, Script, VerificationKey}
use cardano/assets.{
  AssetName, PolicyId, lovelace_of, quantity_of, without_lovelace,
}
use cardano/transaction.{
  InlineDatum, Output, OutputReference, Transaction, ValidityRange,
}
use contracts_library/authorization.{is_authorized}
use contracts_library/smart_wallet/withdrawal_scripts/full_recipient_list_logic
use contracts_library/smart_wallet/withdrawal_scripts/payment_staking_list_logic

/// The transaction spends exactly one script-locked input, and it is
/// `own_ref`. Rules out double satisfaction: two wallets (or two UTxOs of the
/// same wallet) can never be validated against the same outputs.
pub fn single_script_input(tx: Transaction, own_ref: OutputReference) -> Bool {
  let script_inputs = list.filter(
    tx.inputs,
    fn(input) {
      when input.output.address.payment_credential is {
        Script(_) -> True
        VerificationKey(_) -> False
      }
    },
  )
  when script_inputs is {
    [only] -> only.output_reference == own_ref
    _ -> False
  }
}

/// Both bounds of the validity range, when both are finite.
pub fn finite_bounds(range: ValidityRange) -> Option<(Int, Int)> {
  when (range.lower_bound.bound_type, range.upper_bound.bound_type) is {
    (Finite(lower), Finite(upper)) -> Some((lower, upper))
    _ -> None
  }
}

/// A datum the wallet may hold: well-formed key hashes, non-negative limits
/// and counters, and bounded lists.
pub fn valid_datum(datum: WalletDatum) -> Bool {
  and {
    builtin.length_of_bytearray(datum.owner) == 28,
    builtin.length_of_bytearray(datum.agent) == 28,
    datum.max_per_tx >= 0,
    datum.max_per_window >= 0,
    datum.window_length >= 0,
    datum.spent_in_window >= 0,
    list.length(datum.whitelist) <= max_list_len,
    list.length(datum.blacklist) <= max_list_len,
  }
}

/// The `(window_start, spent_in_window)` pair after the agent spends `amount`
/// in a transaction whose validity range starts at `lower`, or `None` when the
/// spend exceeds the window limit. A window that has elapsed is replaced by a
/// new one starting at `lower`.
pub fn next_window(
  datum: WalletDatum,
  lower: Int,
  amount: Int,
) -> Option<(Int, Int)> {
  if lower >= datum.window_start + datum.window_length {
    if amount <= datum.max_per_window {
      Some((lower, amount))
    } else {
      None
    }
  } else {
    let spent = datum.spent_in_window + amount
    if spent <= datum.max_per_window {
      Some((datum.window_start, spent))
    } else {
      None
    }
  }
}

/// The output that carries the wallet NFT, when it is a valid continuation of
/// `own`: same address, same non-ADA assets (NFT included), an inline datum
/// and no reference script. Returns its lovelace and raw datum.
pub fn find_state_output(
  outputs: List<Output>,
  own: Output,
  policy: PolicyId,
  name: AssetName,
) -> Option<(Int, Data)> {
  when
    list.find(
      outputs,
      fn(output) { quantity_of(output.value, policy, name) > 0 },
    )
  is {
    Some(Output {
      address,
      value,
      datum: InlineDatum(raw),
      reference_script: None,
    }) ->
      if address == own.address && without_lovelace(value) == without_lovelace(
        own.value,
      ) {
        Some((lovelace_of(value), raw))
      } else {
        None
      }
    _ -> None
  }
}

/// The transaction recreates the wallet UTxO `own` with exactly
/// `expected_lovelace` and the datum `expected_datum`.
pub fn continuation(
  tx: Transaction,
  own: Output,
  policy: PolicyId,
  name: AssetName,
  expected_lovelace: Int,
  expected_datum: Data,
) -> Bool {
  when find_state_output(tx.outputs, own, policy, name) is {
    Some((lovelace, raw)) ->
      lovelace == expected_lovelace && raw == expected_datum
    None -> False
  }
}

/// `address` is in the blacklist, either exactly or through its payment
/// credential (same key or script, any stake part).
pub fn is_blacklisted(address: Address, blacklist: List<Address>) -> Bool {
  list.any(
    blacklist,
    fn(denied) { denied.payment_credential == address.payment_credential },
  )
}

/// No output outside the wallet pays to a blacklisted address, and no value
/// leaves the transaction other than through its outputs.
///
/// Combines two library deny checks, both exempting outputs at the wallet's
/// payment credential and both including `no_hidden_outflows`:
/// - `full_recipient_list_logic.no_denied_recipients`: full-address match;
/// - `payment_staking_list_logic.no_denied_recipients`: payment-credential
///   match (stake dimension left unrestricted), so a blacklisted key cannot be
///   reached through an address with a different stake part.
pub fn not_blacklisted(
  tx: Transaction,
  wallet: Credential,
  blacklist: List<Address>,
) -> Bool {
  full_recipient_list_logic.no_denied_recipients(tx, wallet, blacklist) && payment_staking_list_logic.no_denied_recipients(
    tx,
    wallet,
    list.map(blacklist, fn(denied) { denied.payment_credential }),
    [],
  )
}

/// Outputs to exactly `to` hold at least `amount` lovelace in total.
pub fn pays_at_least(outputs: List<Output>, to: Address, amount: Int) -> Bool {
  let paid = list.foldl(
    outputs,
    0,
    fn(output, total) {
      if output.address == to {
        total + lovelace_of(output.value)
      } else {
        total
      }
    },
  )
  paid >= amount
}

/// The transaction is signed by `key`.
pub fn signed_by(tx: Transaction, key: VerificationKeyHash) -> Bool {
  is_authorized(VerificationKey(key), tx.extra_signatories, tx.withdrawals)
}
