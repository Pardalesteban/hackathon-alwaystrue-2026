import { describe, expect, it } from "vitest";

import { forget, listRemembered, REMEMBERED_KEY, remember } from "./storage";

const memory = () => {
  const map = new Map<string, string>();
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), map };
};
const id = (c: string) => `${c.repeat(64)}#0`;

describe("remembered wallets", () => {
  it("are scoped by network and Settings, newest first", () => {
    const s = memory();
    remember(s, { id: id("a"), network: "preprod", settingsPolicyId: "p1" }, 1);
    remember(s, { id: id("b"), network: "preprod", settingsPolicyId: "p1", agentAddress: "addr_test1agent" }, 2);
    remember(s, { id: id("c"), network: "preview", settingsPolicyId: "p1" }, 3);
    remember(s, { id: id("d"), network: "preprod", settingsPolicyId: "p2" }, 4);
    expect(listRemembered(s, "preprod", "p1").map((w) => w.id)).toEqual([id("b"), id("a")]);
  });

  it("keep the first date and a known agent address on update", () => {
    const s = memory();
    remember(s, { id: id("a"), network: "preprod", settingsPolicyId: "p1", agentAddress: "addr_test1agent" }, 1);
    remember(s, { id: id("a"), network: "preprod", settingsPolicyId: "p1" }, 5);
    expect(listRemembered(s, "preprod", "p1")).toEqual([
      { id: id("a"), network: "preprod", settingsPolicyId: "p1", agentAddress: "addr_test1agent", addedAt: 1 },
    ]);
    forget(s, id("a"), "preprod", "p1");
    expect(listRemembered(s, "preprod", "p1")).toEqual([]);
  });

  it("ignore corrupt or foreign storage", () => {
    const s = memory();
    s.setItem(REMEMBERED_KEY, "{oops");
    expect(listRemembered(s, "preprod", "p1")).toEqual([]);
    s.setItem(REMEMBERED_KEY, JSON.stringify([{ id: "x", network: "preprod", settingsPolicyId: "p1", addedAt: 1 }, 7]));
    expect(listRemembered(s, "preprod", "p1")).toEqual([]);
  });
});
