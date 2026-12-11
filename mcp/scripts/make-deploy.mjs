// Assembles mcp/.deploy: a self-contained Agent Wallet MCP server to run over
// HTTP elsewhere (Docker, Vercel, another machine). It holds the compiled
// server (dist/), the SDK packed as a tarball (vendor/, with the blueprint and
// the protocol Settings bundled into it, so the host needs no Aiken and no
// checkout) and the host files of deploy/ (Dockerfile, vercel.json, api/).
// A previous .deploy/.vercel (the link to the Vercel project) is kept.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const mcp = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sdk = resolve(mcp, "..", "off-chain");
const out = join(mcp, ".deploy");

const fail = (message) => {
  console.error(message);
  process.exit(1);
};

const generated = join(sdk, "dist", "blueprint.generated.js");
if (!existsSync(generated) || /bundledBlueprint\s*=\s*null/.test(readFileSync(generated, "utf-8"))) {
  fail("The SDK has no blueprint bundled: run `just build` at the project root first.");
}
if (!existsSync(join(mcp, "dist", "http-main.js"))) fail("Build the server first: just -f mcp/Justfile build");

for (const entry of existsSync(out) ? readdirSync(out) : []) {
  if (entry !== ".vercel") rmSync(join(out, entry), { recursive: true, force: true });
}
mkdirSync(join(out, "vendor"), { recursive: true });

const packed = execFileSync("npm", ["pack", "--silent", "--pack-destination", join(out, "vendor")], {
  cwd: sdk,
  encoding: "utf-8",
})
  .trim()
  .split("\n")
  .pop();

cpSync(join(mcp, "dist"), join(out, "dist"), {
  recursive: true,
  filter: (src) => !/\.test\.(js|d\.ts|js\.map)$/.test(src),
});
cpSync(join(mcp, "deploy"), out, { recursive: true });

const pkg = JSON.parse(readFileSync(join(mcp, "package.json"), "utf-8"));
const sdkPkg = JSON.parse(readFileSync(join(sdk, "package.json"), "utf-8"));
writeFileSync(
  join(out, "package.json"),
  `${JSON.stringify(
    {
      name: "agent-wallet-mcp-server",
      version: pkg.version,
      private: true,
      type: "module",
      engines: { node: "22.x" },
      scripts: { start: "node dist/http-main.js" },
      dependencies: { ...pkg.dependencies, "agent-wallet-sdk": `file:./vendor/${packed}` },
    },
    null,
    2,
  )}\n`,
);
writeFileSync(join(out, ".gitignore"), "node_modules/\n.vercel/\n");
writeFileSync(join(out, ".dockerignore"), "node_modules/\n.vercel/\n");
writeFileSync(join(out, ".vercelignore"), "node_modules/\nDockerfile\n.dockerignore\n");

console.log(`Bundled the MCP server in ${out} (SDK ${sdkPkg.version}, ${packed}).`);
