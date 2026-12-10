import {
  isPublicNetwork,
  type Network,
  type ProviderConfig,
  selectProvider,
  type SettingsDeployment,
} from "agent-wallet-sdk";

import { parseOutRef } from "./walletId";

// The app's configuration, from Vite env vars (frontend/.env.local; see
// .env.example). The chain provider follows the SDK's order (selectProvider):
// a local devnet indexer, then Blockfrost, then Demeter, then Koios with no key.

export type RawEnv = {
  VITE_CARDANO_NETWORK?: string;
  VITE_BLOCKFROST_PROJECT_ID?: string;
  VITE_DEMETER_API_KEY?: string;
  VITE_INDEXER_URL?: string;
  VITE_SETTINGS_SEED_UTXO?: string;
  VITE_SETTINGS_AUTH_KEY_HASH?: string;
  VITE_SETTINGS_APPLY_DELAY_MS?: string;
};

/** Why the protocol Settings can't be used: not configured, or malformed. */
export type SettingsIssue = "missing" | "invalid";

export type AppConfig = {
  network: Network;
  provider: ProviderConfig;
  /** True on a local devnet (VITE_INDEXER_URL): no public explorer links. */
  devnet: boolean;
  settings: SettingsDeployment | null;
  settingsIssue: SettingsIssue | null;
};

export type ConfigResult = { ok: true; config: AppConfig } | { ok: false; badNetwork: string };

const blank = (v: string | undefined) => (v ?? "").trim() === "";

/** The protocol Settings deployment from its three env vars. Pure. */
export function parseSettings(env: RawEnv): {
  settings: SettingsDeployment | null;
  issue: SettingsIssue | null;
} {
  const seed = (env.VITE_SETTINGS_SEED_UTXO ?? "").trim();
  const auth = (env.VITE_SETTINGS_AUTH_KEY_HASH ?? "").trim().toLowerCase();
  const delay = (env.VITE_SETTINGS_APPLY_DELAY_MS ?? "").trim();
  if (blank(seed) && blank(auth)) return { settings: null, issue: "missing" };
  const seedUtxo = parseOutRef(seed);
  if (seedUtxo === null || !/^[0-9a-f]{56}$/.test(auth) || (delay !== "" && !/^\d+$/.test(delay))) {
    return { settings: null, issue: "invalid" };
  }
  return {
    settings: { seedUtxo, authKeyHash: auth, applyDelay: delay === "" ? 0 : Number(delay) },
    issue: null,
  };
}

/** The app configuration from the env vars (default network: preprod). Pure. */
export function parseConfig(env: RawEnv): ConfigResult {
  const network = (env.VITE_CARDANO_NETWORK ?? "").trim() || "preprod";
  if (!isPublicNetwork(network)) return { ok: false, badNetwork: network };
  const provider = selectProvider(network, {
    INDEXER_URL: env.VITE_INDEXER_URL,
    BLOCKFROST_PROJECT_ID: env.VITE_BLOCKFROST_PROJECT_ID,
    DEMETER_API_KEY: env.VITE_DEMETER_API_KEY,
  });
  const { settings, issue } = parseSettings(env);
  return {
    ok: true,
    config: { network, provider, devnet: provider.kind === "yaci", settings, settingsIssue: issue },
  };
}

/** The provider's name for the UI. */
export function providerLabel(provider: ProviderConfig): string {
  switch (provider.kind) {
    case "yaci":
      return "Yaci DevKit";
    case "blockfrost":
      return "Blockfrost";
    case "demeter":
      return "Demeter";
    case "koios":
      return "Koios";
  }
}
