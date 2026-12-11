/// <reference types="vitest/config" />
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";

import { blueprintPlugin, defaultBlueprintPath } from "./vite/blueprint";
import { rootEnvDefines } from "./vite/rootEnv";

const here = dirname(fileURLToPath(import.meta.url));
// Mesh (through agent-wallet-sdk) expects Node's Buffer, process and a few
// core modules in the browser; the polyfills provide them. Unit tests run in
// Node, which has the real ones.
const testing = process.env.VITEST !== undefined;

export default defineConfig(({ mode }) => ({
  // Network and provider key from the project's root .env when the VITE_ ones
  // are blank (see vite/rootEnv.ts; they are shipped to the browser).
  define: rootEnvDefines(loadEnv(mode, here, "VITE_"), loadEnv(mode, resolve(here, ".."), "")),
  plugins: [
    react(),
    ...(testing ? [] : [nodePolyfills({ globals: { Buffer: true, process: true, global: true } })]),
    blueprintPlugin(defaultBlueprintPath(here)),
  ],
  resolve: {
    // The SDK is linked from ../off-chain (a file: dependency). Keeping its
    // path under node_modules/agent-wallet-sdk lets the polyfill shims that
    // are injected into its dependencies resolve from this package.
    preserveSymlinks: true,
  },
  build: {
    target: "es2022",
    chunkSizeWarningLimit: 8000,
  },
  optimizeDeps: {
    esbuildOptions: { target: "es2022" },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "vite/**/*.test.ts"],
  },
}));
