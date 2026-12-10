import { describe, expect, it } from "vitest";

import { describeError } from "./errors";

describe("describeError", () => {
  it("maps Mesh tx error codes, also through causes", () => {
    expect(describeError(Object.assign(new Error("x"), { code: "INSUFFICIENT_FUNDS" })).key).toBe("insufficientFunds");
    const wrapped = new Error("outer", { cause: Object.assign(new Error("inner"), { code: "SIGN_DECLINED" }) });
    expect(describeError(wrapped)).toMatchObject({ key: "declined", code: "SIGN_DECLINED", detail: "outer" });
  });

  it("maps CIP-30 wallet errors", () => {
    expect(describeError({ code: 2, info: "user declined sign tx" })).toMatchObject({ key: "declined", code: "CIP30_2" });
    expect(describeError({ code: -3, info: "refused" }).key).toBe("declined");
    expect(describeError({ code: -2, info: "internal" })).toMatchObject({ key: "walletFailed", code: "CIP30_-2" });
  });

  it("maps SDK and network messages", () => {
    expect(describeError(new Error("Intent abc is already approved")).key).toBe("notPending");
    expect(describeError(new Error("No Agent Wallet state UTxO at addr_test1…")).key).toBe("walletClosed");
    expect(describeError(new TypeError("Failed to fetch")).key).toBe("provider");
    expect(describeError("something odd")).toEqual({ key: "unknown", detail: "something odd" });
  });
});
