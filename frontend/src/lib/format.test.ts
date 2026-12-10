import { describe, expect, it } from "vitest";

import {
  adaInputValue,
  formatAda,
  formatDuration,
  fromDateTimeLocal,
  parseAda,
  shortAddress,
  splitDuration,
  toDateTimeLocal,
} from "./format";

describe("parseAda", () => {
  it("parses whole and fractional ADA to lovelace", () => {
    expect(parseAda("12")).toBe(12_000_000n);
    expect(parseAda("1.5")).toBe(1_500_000n);
    expect(parseAda("1,5")).toBe(1_500_000n);
    expect(parseAda(" 0.000001 ")).toBe(1n);
    expect(parseAda("0")).toBe(0n);
    expect(parseAda("45000000000")).toBe(45_000_000_000_000_000n);
  });

  it("rejects what is not an amount", () => {
    for (const bad of ["", " ", "-1", "1.0000001", "1.", ".5", "1,000.5", "1e6", "abc", "1 000"]) {
      expect(parseAda(bad), bad).toBeNull();
    }
  });
});

describe("adaInputValue", () => {
  it("round-trips with parseAda", () => {
    for (const l of [0n, 1n, 1_500_000n, 12_000_000n, 123_456_789n]) {
      expect(parseAda(adaInputValue(l))).toBe(l);
    }
    expect(adaInputValue(1_500_000n)).toBe("1.5");
    expect(adaInputValue(12_000_000n)).toBe("12");
  });
});

describe("formatAda", () => {
  it("uses the locale's grouping and decimal mark", () => {
    expect(formatAda(2_450_000_000n, "es-AR")).toBe("2.450,00");
    expect(formatAda(2_450_000_000n, "en-US")).toBe("2,450.00");
    expect(formatAda(1_234_567n, "en-US")).toBe("1.234567");
    expect(formatAda(5_000_000n, "en-US", 0)).toBe("5");
    expect(formatAda(-1_500_000n, "en-US")).toBe("-1.50");
  });

  it("is exact for amounts beyond Number precision", () => {
    expect(formatAda(9_007_199_254_740_993n, "en-US", 0)).toBe("9,007,199,254.740993");
  });
});

describe("durations", () => {
  it("splits and formats, rounding up to the minute", () => {
    expect(splitDuration(90 * 60_000)).toEqual({ days: 0, hours: 1, minutes: 30 });
    expect(formatDuration(1)).toBe("1 min");
    expect(formatDuration(0)).toBe("0 min");
    expect(formatDuration(-5)).toBe("0 min");
    expect(formatDuration(2 * 86_400_000 + 3 * 3_600_000)).toBe("2 d 3 h");
    expect(formatDuration(7 * 3_600_000)).toBe("7 h");
    expect(formatDuration(7 * 3_600_000 + 14 * 60_000)).toBe("7 h 14 min");
  });
});

describe("datetime-local", () => {
  it("round-trips to the minute", () => {
    const ms = new Date(2026, 11, 10, 14, 5).getTime();
    expect(toDateTimeLocal(ms)).toBe("2026-12-10T14:05");
    expect(fromDateTimeLocal("2026-12-10T14:05")).toBe(ms);
    expect(fromDateTimeLocal("10/12/2026")).toBeNull();
    expect(fromDateTimeLocal("")).toBeNull();
  });
});

describe("shortAddress", () => {
  it("keeps short strings and elides long ones", () => {
    expect(shortAddress("addr_test1abc")).toBe("addr_test1abc");
    expect(shortAddress("addr_test1" + "x".repeat(50) + "tail99")).toBe("addr_test1xxxx…tail99");
  });
});
