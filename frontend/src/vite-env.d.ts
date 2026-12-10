/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_CARDANO_NETWORK?: string;
  readonly VITE_BLOCKFROST_PROJECT_ID?: string;
  readonly VITE_DEMETER_API_KEY?: string;
  readonly VITE_INDEXER_URL?: string;
  readonly VITE_SETTINGS_SEED_UTXO?: string;
  readonly VITE_SETTINGS_AUTH_KEY_HASH?: string;
  readonly VITE_SETTINGS_APPLY_DELAY_MS?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare module "virtual:agent-wallet-blueprint" {
  import type { Blueprint } from "agent-wallet-sdk";
  const blueprint: Blueprint | null;
  export default blueprint;
}
