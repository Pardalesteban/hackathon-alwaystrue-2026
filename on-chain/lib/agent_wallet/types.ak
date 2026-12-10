//// Agent wallet: on-chain types shared by the validator, its checks and the
//// off-chain code (through the blueprint).

use aiken/crypto.{VerificationKeyHash}
use cardano/address.{Address}

/// Maximum number of addresses in the whitelist and in the blacklist. Keeps
/// the datum (and the cost of scanning it) bounded.
pub const max_list_len = 10

/// Maximum width, in milliseconds, of the validity range of an `AgentSpend`
/// transaction (10 minutes). Bounds how far the agent can move the spending
/// window by choosing its validity range.
pub const max_validity_ms = 600_000

/// State of a wallet. Lives in the inline datum of the UTxO that holds the
/// wallet NFT. Amounts are in lovelace and times in POSIX milliseconds.
pub type WalletDatum {
  /// Key that controls the policy and can move funds without limits.
  owner: VerificationKeyHash,
  /// Key of the agent, allowed to spend within the policy.
  agent: VerificationKeyHash,
  /// The agent cannot spend after this time.
  agent_valid_until: Int,
  /// Exact addresses the agent may pay to.
  whitelist: List<Address>,
  /// Addresses no transaction touching the wallet may pay to.
  blacklist: List<Address>,
  /// Maximum lovelace per `AgentSpend`.
  max_per_tx: Int,
  /// Maximum lovelace the agent may spend within one window.
  max_per_window: Int,
  /// Length of the spending window, in milliseconds.
  window_length: Int,
  /// Start of the current spending window.
  window_start: Int,
  /// Lovelace the agent has spent in the current window.
  spent_in_window: Int,
  /// Per-wallet pause: while `True`, the agent cannot spend.
  paused: Bool,
}

/// Redeemer of the `spend` handler.
pub type SpendAction {
  /// The agent pays `amount` lovelace to the whitelisted address `to`.
  AgentSpend { to: Address, amount: Int }
  /// The owner pays `amount` lovelace to any non-blacklisted address `to`.
  ApprovedSpend { to: Address, amount: Int }
  /// The owner replaces the datum (policy, keys, pause flag).
  UpdatePolicy
  /// The owner takes `amount` lovelace out. Taking the whole balance closes
  /// the wallet and burns its NFT.
  Withdraw { amount: Int }
  /// Anyone adds lovelace to the wallet.
  Deposit
  /// The owner recovers a UTxO at the wallet address that does not hold the
  /// wallet NFT.
  Sweep
}

/// Redeemer of the `mint` handler.
pub type MintAction {
  /// Create a wallet: mint its NFT and lock it with the initial datum.
  MintWallet
  /// Close a wallet: burn its NFT.
  BurnWallet
}
