import { describe, expect, it } from "vitest";

import { addressUrl, txUrl } from "./links";

const hash = "ab".repeat(32);

describe("Cardanoscan links", () => {
  it("point at the explorer of the app's network", () => {
    expect(txUrl({ network: "preprod", devnet: false }, hash)).toBe(`https://preprod.cardanoscan.io/transaction/${hash}`);
    expect(txUrl({ network: "preview", devnet: false }, hash)).toBe(`https://preview.cardanoscan.io/transaction/${hash}`);
    expect(txUrl({ network: "mainnet", devnet: false }, hash)).toBe(`https://cardanoscan.io/transaction/${hash}`);
    expect(addressUrl({ network: "preprod", devnet: false }, "addr_test1x")).toBe(
      "https://preprod.cardanoscan.io/address/addr_test1x",
    );
  });

  it("are absent on a local devnet", () => {
    expect(txUrl({ network: "preprod", devnet: true }, hash)).toBeNull();
    expect(addressUrl({ network: "preview", devnet: true }, "addr_test1x")).toBeNull();
  });
});
