// The project's root .env (one per machine, gitignored; `just setup` writes
// it) is the single place for the network and the chain provider key. The app
// reads VITE_ variables only, so blank VITE_ values are filled from the root
// keys below at build (and dev) time; frontend/.env.local VITE_ values win.
//
// Whatever lands here is SHIPPED TO THE BROWSER inside the bundle, the
// provider key included: use a key scoped to this app.

export const ROOT_TO_VITE = {
  CARDANO_NETWORK: "VITE_CARDANO_NETWORK",
  BLOCKFROST_PROJECT_ID: "VITE_BLOCKFROST_PROJECT_ID",
  DEMETER_API_KEY: "VITE_DEMETER_API_KEY",
  INDEXER_URL: "VITE_INDEXER_URL",
} as const;

type Vars = Record<string, string | undefined>;

const filled = (v: string | undefined) => (v ?? "").trim() !== "";

/**
 * Vite `define` entries (`import.meta.env.VITE_…`) for the root keys whose
 * VITE_ counterpart is blank in the frontend's own env. Pure.
 */
export function rootEnvDefines(own: Vars, root: Vars): Record<string, string> {
  const defines: Record<string, string> = {};
  for (const [rootKey, viteKey] of Object.entries(ROOT_TO_VITE)) {
    if (!filled(own[viteKey]) && filled(root[rootKey])) {
      defines[`import.meta.env.${viteKey}`] = JSON.stringify(root[rootKey]!.trim());
    }
  }
  return defines;
}
