use agent_wallet/checks.{
  finite_bounds, is_blacklisted, next_window, not_blacklisted, valid_datum,
}
use agent_wallet/types.{WalletDatum}
use aiken/interval
use cardano/address.{Script}
use cardano/transaction.{Transaction, placeholder}
use helpers.{
  base_datum, denied_address, denied_other_stake_address, pay, shop_address,
  wallet_policy,
}

test finite_bounds_both_finite() {
  finite_bounds(interval.between(1, 2)) == Some((1, 2))
}

test finite_bounds_rejects_open_ranges() {
  and {
    finite_bounds(interval.after(1)) == None,
    finite_bounds(interval.before(2)) == None,
    finite_bounds(interval.everything) == None,
  }
}

test next_window_accumulates_inside_window() {
  next_window(base_datum(), 1_000_000, 10_000_000) == Some((0, 15_000_000))
}

test next_window_rejects_over_limit() {
  next_window(base_datum(), 1_000_000, 15_000_001) == None
}

test next_window_resets_from_lower_bound() {
  // A new window starts at the tx's lower bound once the old one elapsed.
  next_window(base_datum(), 3_600_000, 20_000_000) == Some(
    (3_600_000, 20_000_000),
  )
}

test next_window_reset_still_capped() {
  next_window(base_datum(), 3_600_000, 20_000_001) == None
}

test valid_datum_accepts_base() {
  valid_datum(base_datum())
}

test valid_datum_rejects_short_key() {
  !valid_datum(WalletDatum { ..base_datum(), owner: #"01" })
}

test valid_datum_rejects_negative_counter() {
  !valid_datum(WalletDatum { ..base_datum(), spent_in_window: -1 })
}

test is_blacklisted_matches_payment_credential() {
  and {
    is_blacklisted(denied_address(), [denied_address()]),
    is_blacklisted(denied_other_stake_address(), [denied_address()]),
    !is_blacklisted(shop_address(), [denied_address()]),
  }
}

test not_blacklisted_same_key_other_stake() {
  let tx = Transaction {
    ..placeholder,
    outputs: [pay(denied_other_stake_address(), 1_000_000)],
  }
  let wallet = Script(wallet_policy)
  and {
    // The full-address check alone would let this output through.
    !not_blacklisted(tx, wallet, [denied_address()]),
    not_blacklisted(tx, wallet, []),
    not_blacklisted(
      Transaction { ..tx, outputs: [pay(shop_address(), 1_000_000)] },
      wallet,
      [denied_address()],
    ),
  }
}
