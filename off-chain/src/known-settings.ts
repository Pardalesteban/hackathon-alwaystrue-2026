import { bundledSettings } from "./settings.generated.js";
import type { SettingsDeployment } from "./settings.js";

// The protocol Settings instances this package was built with: the public
// `settings` entries of off-chain/deployments/<network>.json, bundled at build
// time (scripts/bundle-blueprint.mjs). They let the MCP server and the web app
// derive an Agent Wallet from its id alone, with no Settings configuration.
// Browser-safe.

/** Settings deployments by network name. */
export type KnownSettingsTable = Readonly<Record<string, SettingsDeployment>>;

/**
 * The bundled Settings deployment of `network` ("preview" | "preprod" |
 * "mainnet"), or null when this build has none for it (no deployment file or
 * no `settings` entry, e.g. on a local devnet).
 */
export function knownSettings(
  network: string,
  table: KnownSettingsTable = bundledSettings,
): SettingsDeployment | null {
  if (!Object.prototype.hasOwnProperty.call(table, network)) return null;
  const s = table[network]!;
  return { seedUtxo: { ...s.seedUtxo }, authKeyHash: s.authKeyHash, applyDelay: s.applyDelay };
}
