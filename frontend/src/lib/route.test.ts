import { describe, expect, it } from "vitest";

import { parseRoute, type Route, routeHash } from "./route";

describe("routes", () => {
  it("round-trip through the URL hash, wallet ids included", () => {
    const routes: Route[] = [
      { name: "home" },
      { name: "create" },
      { name: "open" },
      { name: "wallet", id: `${"ab".repeat(32)}#3`, tab: "requests" },
    ];
    for (const r of routes) expect(parseRoute(routeHash(r))).toEqual(r);
    expect(routeHash(routes[3]!)).not.toContain("#3");
  });

  it("fall back to home or the overview", () => {
    expect(parseRoute("")).toEqual({ name: "home" });
    expect(parseRoute("#/nowhere")).toEqual({ name: "home" });
    expect(parseRoute("#/w/%E0%A4%A")).toEqual({ name: "home" });
    expect(parseRoute("#/w/abc/elsewhere")).toEqual({ name: "wallet", id: "abc", tab: "panel" });
  });
});
