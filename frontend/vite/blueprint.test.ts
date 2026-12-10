import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { BLUEPRINT_MODULE_ID, blueprintModuleSource, blueprintPlugin, defaultBlueprintPath } from "./blueprint";

const dir = mkdtempSync(join(tmpdir(), "aw-blueprint-"));
const file = (name: string, content: string) => {
  const p = join(dir, name);
  writeFileSync(p, content);
  return p;
};

describe("blueprint module", () => {
  it("is null when the blueprint has not been built", () => {
    expect(blueprintModuleSource(join(dir, "missing.json"))).toBe("export default null;\n");
  });

  it("is null for a file that is not a blueprint", () => {
    expect(blueprintModuleSource(file("bad.json", "{not json"))).toBe("export default null;\n");
    expect(blueprintModuleSource(file("other.json", '{"preamble":{}}'))).toBe("export default null;\n");
  });

  it("exports the blueprint JSON", () => {
    const p = file("plutus.json", JSON.stringify({ preamble: { title: "t" }, validators: [{ title: "v" }] }));
    expect(blueprintModuleSource(p)).toBe('export default {"preamble":{"title":"t"},"validators":[{"title":"v"}]};\n');
  });

  it("is read from <repo>/blueprint/plutus.json", () => {
    expect(defaultBlueprintPath("/repo/frontend")).toBe("/repo/blueprint/plutus.json");
  });

  it("is served by the plugin under its virtual id", () => {
    const plugin = blueprintPlugin(join(dir, "missing.json"));
    const resolveId = plugin.resolveId as (id: string) => string | null;
    const load = plugin.load as (this: { addWatchFile(p: string): void }, id: string) => string | null;
    const resolved = resolveId(BLUEPRINT_MODULE_ID);
    expect(resolved).toBeTruthy();
    expect(resolveId("react")).toBeNull();
    expect(load.call({ addWatchFile() {} }, resolved!)).toBe("export default null;\n");
  });
});
