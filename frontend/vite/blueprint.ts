import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Plugin } from "vite";

// The on-chain → off-chain contract (AGENTS.md, golden rules 1 and 2): the
// CIP-57 blueprint at ../blueprint/plutus.json, read when the app is built
// (and on each change in `vite` dev). It may be absent before an on-chain
// build: the module then exports null and the app says so instead of crashing.

export const BLUEPRINT_MODULE_ID = "virtual:agent-wallet-blueprint";
const RESOLVED_ID = `\0${BLUEPRINT_MODULE_ID}`;

/** The default blueprint path: <repo>/blueprint/plutus.json. */
export const defaultBlueprintPath = (frontendDir: string) =>
  resolve(frontendDir, "..", "blueprint", "plutus.json");

/**
 * The blueprint file as a JS module source: its JSON, or null when the file
 * is missing or is not a blueprint (no `validators` list).
 */
export function blueprintModuleSource(path: string): string {
  if (!existsSync(path)) return "export default null;\n";
  try {
    const json = JSON.parse(readFileSync(path, "utf-8"));
    if (!json || !Array.isArray(json.validators)) return "export default null;\n";
    return `export default ${JSON.stringify(json)};\n`;
  } catch {
    return "export default null;\n";
  }
}

/** Vite plugin serving `virtual:agent-wallet-blueprint`. */
export function blueprintPlugin(path: string): Plugin {
  return {
    name: "agent-wallet-blueprint",
    resolveId(id) {
      return id === BLUEPRINT_MODULE_ID ? RESOLVED_ID : null;
    },
    load(id) {
      if (id !== RESOLVED_ID) return null;
      this.addWatchFile(path);
      return blueprintModuleSource(path);
    },
  };
}
