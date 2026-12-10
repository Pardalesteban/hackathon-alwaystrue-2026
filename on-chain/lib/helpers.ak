use agent_wallet/types.{WalletDatum} as wallet_types
use aiken/crypto.{VerificationKeyHash}
use aiken/interval
use cardano/address.{Address}
use cardano/assets.{AssetName, Assets, add, from_lovelace, zero}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, placeholder,
}
use contracts_library/dao/utils.{token_name_from_ref}
use contracts_library/settings/types.{SettingsDatum}
use protocol_settings.{ProtocolSettings}

pub const test_token_name = "hello world"

pub const test_policy_id =
  #"00000000000000000000000000000000000000000000000000000000"

pub const test_settings_policy =
  #"11111111111111111111111111111111111111111111111111111111"

pub const test_settings_token_name = "settings"

pub fn mock_output_reference(index: Int) -> OutputReference {
  OutputReference {
    transaction_id: #"0000000000000000000000000000000000000000000000000000000000000000",
    output_index: index,
  }
}

pub fn mock_input(output_reference: OutputReference) -> Input {
  Input {
    output_reference,
    output: Output {
      // A minimal payment address backed by a dummy verification-key hash.
      address: address.from_verification_key(
        #"00000000000000000000000000000000000000000000000000000000",
      ),
      value: zero,
      datum: NoDatum,
      reference_script: None,
    },
  }
}

/// The Settings UTxO as a reference input: the settings NFT plus ADA, with
/// `pause_protocol` as the current value.
pub fn mock_settings_input(pause_protocol: Bool) -> Input {
  let current: Data = ProtocolSettings { pause_protocol }
  Input {
    output_reference: mock_output_reference(9),
    output: Output {
      address: address.from_script(test_settings_policy),
      value: from_lovelace(2_000_000)
        |> add(test_settings_policy, test_settings_token_name, 1),
      datum: InlineDatum(
        SettingsDatum { current, next: None, next_apply: None },
      ),
      reference_script: None,
    },
  }
}

/// A transaction carrying the Settings UTxO as a reference input.
pub fn with_settings(tx: Transaction, pause_protocol: Bool) -> Transaction {
  Transaction { ..tx, reference_inputs: [mock_settings_input(pause_protocol)] }
}

// ------------------------- AGENT WALLET FIXTURES ------------------------------

/// Script hash of the agent wallet in tests: NFT policy id and address payment
/// credential at the same time.
pub const wallet_policy =
  #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

pub const owner_vkh =
  #"01010101010101010101010101010101010101010101010101010101"

pub const agent_vkh =
  #"02020202020202020202020202020202020202020202020202020202"

pub const shop_vkh = #"03030303030303030303030303030303030303030303030303030303"

pub const stranger_vkh =
  #"04040404040404040404040404040404040404040404040404040404"

pub const denied_vkh =
  #"05050505050505050505050505050505050505050505050505050505"

pub const stake_vkh =
  #"06060606060606060606060606060606060606060606060606060606"

/// Validity range used by agent spends in tests: [lower, upper].
pub const tx_lower = 1_000_000

pub const tx_upper = 1_300_000

/// Lovelace held by the wallet state UTxO in tests.
pub const wallet_balance = 100_000_000

/// The seed UTxO consumed when minting the wallet NFT.
pub fn wallet_seed() -> OutputReference {
  OutputReference {
    transaction_id: #"5eed5eed5eed5eed5eed5eed5eed5eed5eed5eed5eed5eed5eed5eed5eed5eed",
    output_index: 0,
  }
}

/// Name of the wallet NFT.
pub fn wallet_nft() -> AssetName {
  token_name_from_ref(wallet_seed())
}

/// Reference of the wallet state UTxO.
pub fn state_ref() -> OutputReference {
  mock_output_reference(1)
}

pub fn wallet_address() -> Address {
  address.from_script(wallet_policy)
}

pub fn owner_address() -> Address {
  address.from_verification_key(owner_vkh)
}

pub fn agent_address() -> Address {
  address.from_verification_key(agent_vkh)
}

/// Whitelisted payee.
pub fn shop_address() -> Address {
  address.from_verification_key(shop_vkh)
}

/// A payee in neither list.
pub fn stranger_address() -> Address {
  address.from_verification_key(stranger_vkh)
}

/// Blacklisted payee, as listed in the datum.
pub fn denied_address() -> Address {
  address.from_verification_key(denied_vkh)
}

/// Same payment key as `denied_address`, different stake part.
pub fn denied_other_stake_address() -> Address {
  address.from_verification_key(denied_vkh)
    |> address.with_delegation_key(stake_vkh)
}

/// A wallet policy: 10 ADA per transaction, 20 ADA per hour, 5 ADA already
/// spent in the current window (which started at time 0).
pub fn base_datum() -> WalletDatum {
  WalletDatum {
    owner: owner_vkh,
    agent: agent_vkh,
    agent_valid_until: 10_000_000,
    whitelist: [shop_address()],
    blacklist: [denied_address()],
    max_per_tx: 10_000_000,
    max_per_window: 20_000_000,
    window_length: 3_600_000,
    window_start: 0,
    spent_in_window: 5_000_000,
    paused: False,
  }
}

/// Lovelace plus the wallet NFT.
pub fn wallet_value(lovelace: Int) -> Assets {
  from_lovelace(lovelace) |> add(wallet_policy, wallet_nft(), 1)
}

/// An output at the wallet address holding `value` and the inline datum.
pub fn wallet_output(datum: WalletDatum, value: Assets) -> Output {
  Output {
    address: wallet_address(),
    value,
    datum: InlineDatum(datum),
    reference_script: None,
  }
}

/// The wallet state UTxO, being spent.
pub fn state_input(datum: WalletDatum, lovelace: Int) -> Input {
  Input {
    output_reference: state_ref(),
    output: wallet_output(datum, wallet_value(lovelace)),
  }
}

/// The continuation of the wallet state UTxO.
pub fn state_output(datum: WalletDatum, lovelace: Int) -> Output {
  wallet_output(datum, wallet_value(lovelace))
}

/// A plain ADA output to `address`.
pub fn pay(to: Address, lovelace: Int) -> Output {
  Output {
    address: to,
    value: from_lovelace(lovelace),
    datum: NoDatum,
    reference_script: None,
  }
}

/// A key-locked input (e.g. the signer's own UTxO paying the fee).
pub fn key_input(owner: Address, index: Int, lovelace: Int) -> Input {
  Input {
    output_reference: mock_output_reference(index),
    output: pay(owner, lovelace),
  }
}

/// A transaction with the given inputs, outputs and signers, valid in
/// [tx_lower, tx_upper] and carrying the live Settings UTxO.
pub fn wallet_tx(
  inputs: List<Input>,
  outputs: List<Output>,
  signers: List<VerificationKeyHash>,
) -> Transaction {
  Transaction {
    ..placeholder,
    inputs,
    outputs,
    extra_signatories: signers,
    validity_range: interval.between(tx_lower, tx_upper),
  }
    |> with_settings(False)
}
