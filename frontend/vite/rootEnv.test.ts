import { describe, expect, it } from "vitest";

import { rootEnvDefines } from "./rootEnv";

describe("root .env → VITE_ variables", () => {
  it("fills blank VITE_ values from the root keys", () => {
    expect(rootEnvDefines({ VITE_DEMETER_API_KEY: " " }, { CARDANO_NETWORK: "preprod", DEMETER_API_KEY: "dmKey", OWNER_MNEMONIC: "x y z" })).toEqual({
      "import.meta.env.VITE_CARDANO_NETWORK": '"preprod"',
      "import.meta.env.VITE_DEMETER_API_KEY": '"dmKey"',
    });
  });

  it("keeps the frontend's own VITE_ values and ignores blank root keys", () => {
    expect(rootEnvDefines({ VITE_CARDANO_NETWORK: "preview" }, { CARDANO_NETWORK: "preprod", INDEXER_URL: "", BLOCKFROST_PROJECT_ID: "  " })).toEqual({});
  });
});
