import { existsSync, readFileSync } from "node:fs";

import { parse as parseDotenv } from "dotenv";

import { type BuiltTx, MeshWallet } from "@meshsdk/core";

import {
  AgentWallet,
  createWallet,
  lovelaceToAda,
  parseWalletId,
  paymentKeyHash,
  type WalletPolicy,
  type WalletState,
  walletDeployment,
} from "./agent-wallet.js";
import { hasBundledBlueprint } from "./blueprint.js";
import { isPublicNetwork, selectProvider } from "./providers.js";
import {
  type AgentWalletEnv,
  checkProvider,
  connect,
  createProvider,
  deploymentPath,
  loadDeployment,
  loadEnv,
  loadEnvFiles,
  openDeployment,
  saveDeployment,
  topupOnDevnet,
  waitForTx,
  waitUntil,
} from "./node.js";
import { decodeSettings, findSettingsUtxo, launchSettings, settingsRefFor } from "./settings.js";

// Command-line entry point for `just dev` / `npm start` and the Settings and
// Agent Wallet recipes in ./Justfile. The owner's commands sign with
// OWNER_MNEMONIC (or MNEMONIC), `wallet-pay` with AGENT_MNEMONIC. Where the
// transactions go is decided by the environment (see `loadEnv` in ./node.ts).
// Deployments are saved to deployments/<devnet|network>.json.
//
//   npm start                                   # status
//   npx tsx src/cli.ts settings-init [delayMs]  # launch the Settings instance
//   npx tsx src/cli.ts protocol-pause | protocol-unpause
//   npx tsx src/cli.ts wallet-create <policy.json> <lovelace>
//   npx tsx src/cli.ts wallet-state
//   npx tsx src/cli.ts wallet-deposit <lovelace>
//   npx tsx src/cli.ts wallet-pay <to> <lovelace> <reason>       (agent)
//   npx tsx src/cli.ts wallet-pending
//   npx tsx src/cli.ts wallet-approve <intentId> | wallet-reject <intentId>
//   npx tsx src/cli.ts wallet-history
//   npx tsx src/cli.ts wallet-update <policy.json>
//   npx tsx src/cli.ts wallet-pause | wallet-unpause
//   npx tsx src/cli.ts wallet-withdraw <lovelace|all>
//   npx tsx src/cli.ts keys [preview|preprod|mainnet]   (new mnemonics, printed only)
//   npx tsx src/cli.ts addresses
//   npx tsx src/cli.ts mcp-env                          (config lines for ../mcp)
//   npx tsx src/cli.ts frontend-env                     (config lines for ../frontend)
//   npx tsx src/cli.ts provider-check [../.env]         (does the provider answer?)
//
// Exit status: 0 when the command did what it says, including a payment that
// was rejected by the policy or is waiting for the owner; 1 on an error.

const ada = (lovelace: bigint) => `${lovelaceToAda(lovelace)} ADA`;

function requireEnv(): AgentWalletEnv {
  if (!hasBundledBlueprint()) {
    throw new Error("No blueprint bundled. Build on-chain first: just -f ../on-chain/Justfile build");
  }
  const env = loadEnv();
  if (!env.ok) throw new Error(`Missing configuration: ${env.missing.join(", ")}. See .env.example.`);
  return env.env;
}

function describeProvider(env: AgentWalletEnv): string {
  switch (env.provider.kind) {
    case "yaci":
      return `local devnet (${env.provider.url})`;
    case "blockfrost":
      return `Blockfrost (${env.network})`;
    case "demeter":
      return `Demeter (${env.network})`;
    case "koios":
      return `Koios (${env.network})`;
  }
}

/** Open the deployment for `role`; fails when a part it needs is missing. */
async function open(env: AgentWalletEnv, role: "owner" | "agent") {
  const conn = await connect(env, role);
  const deployment = loadDeployment(env.deploymentName);
  return { ...conn, deployment, ...openDeployment(deployment, conn) };
}

async function openWallet(env: AgentWalletEnv, role: "owner" | "agent") {
  const opened = await open(env, role);
  if (!opened.agentWallet) {
    throw new Error(
      `No Agent Wallet in ${deploymentPath(env.deploymentName)}. Create one first: just wallet-create`,
    );
  }
  return { ...opened, agentWallet: opened.agentWallet };
}

async function submit(
  built: BuiltTx,
  provider: Parameters<typeof waitForTx>[0],
  address?: string,
): Promise<string> {
  await built.sign();
  await built.submit();
  await waitForTx(provider, built.txHash, address);
  return built.txHash;
}

function printState(state: WalletState): void {
  console.log(`  balance:           ${ada(state.lovelace)}`);
  console.log(`  owner:             ${state.owner}`);
  console.log(`  agent:             ${state.agent}`);
  console.log(`  agent valid until: ${new Date(state.agentValidUntil).toISOString()}`);
  console.log(`  paused:            ${state.paused}`);
  console.log(`  max per tx:        ${ada(state.maxPerTx)}`);
  console.log(`  max per window:    ${ada(state.maxPerWindow)} per ${state.windowLength / 1000} s`);
  console.log(
    `  window:            ${ada(state.spentInWindow)} spent since ${new Date(state.windowStart).toISOString()}`,
  );
  console.log(`  whitelist:         ${state.whitelist.join(", ") || "(empty)"}`);
  console.log(`  blacklist:         ${state.blacklist.join(", ") || "(empty)"}`);
}

/**
 * A policy file (JSON). Amounts in lovelace (number or string), times in ms
 * (agentValidUntil also as an ISO date). `agent` is a key hash or an address;
 * left out, it is AGENT_MNEMONIC's key. `owner` defaults to the owner's key.
 */
type PolicyFile = {
  owner?: string;
  agent?: string;
  agentValidUntil?: number | string;
  whitelist?: string[];
  blacklist?: string[];
  maxPerTx?: number | string;
  maxPerWindow?: number | string;
  windowLengthMs?: number;
  paused?: boolean;
};

function keyHash(value: string): string {
  return /^[0-9a-f]{56}$/i.test(value) ? value.toLowerCase() : paymentKeyHash(value);
}

/** A policy file's fields, plus the agent's address when `agent` is one. */
function parsePolicyFile(path: string): Partial<WalletPolicy> & { agentAddress?: string } {
  const file = JSON.parse(readFileSync(path, "utf-8")) as PolicyFile;
  const policy: Partial<WalletPolicy> & { agentAddress?: string } = {};
  if (file.owner !== undefined) policy.owner = keyHash(file.owner);
  if (file.agent !== undefined) {
    policy.agent = keyHash(file.agent);
    if (policy.agent !== file.agent.toLowerCase()) policy.agentAddress = file.agent;
  }
  if (file.agentValidUntil !== undefined) {
    policy.agentValidUntil =
      typeof file.agentValidUntil === "number"
        ? file.agentValidUntil
        : Date.parse(file.agentValidUntil);
    if (!Number.isSafeInteger(policy.agentValidUntil)) throw new Error("Invalid agentValidUntil");
  }
  if (file.whitelist !== undefined) policy.whitelist = file.whitelist;
  if (file.blacklist !== undefined) policy.blacklist = file.blacklist;
  if (file.maxPerTx !== undefined) policy.maxPerTx = BigInt(file.maxPerTx);
  if (file.maxPerWindow !== undefined) policy.maxPerWindow = BigInt(file.maxPerWindow);
  if (file.windowLengthMs !== undefined) policy.windowLength = file.windowLengthMs;
  if (file.paused !== undefined) policy.paused = file.paused;
  return policy;
}

const lovelaceArg = (value: string | undefined, usage: string): bigint => {
  if (value === undefined || !/^\d+$/.test(value)) throw new Error(`usage: ${usage}`);
  return BigInt(value);
};

// ---------------------------------------------------------------------------

async function printStatus(): Promise<void> {
  if (!hasBundledBlueprint()) {
    console.log("No blueprint bundled. Build the on-chain component first:");
    console.log("  just -f ../on-chain/Justfile build");
    return;
  }
  const loaded = loadEnv();
  if (!loaded.ok) {
    console.log(`Missing configuration: ${loaded.missing.join(", ")} (see .env.example).`);
    return;
  }
  const env = loaded.env;
  console.log(`Chain:      ${describeProvider(env)}`);
  console.log(`Owner key:  ${env.ownerMnemonic ? "set" : "missing (OWNER_MNEMONIC)"}`);
  console.log(`Agent key:  ${env.agentMnemonic ? "set" : "missing (AGENT_MNEMONIC)"}`);
  const deployment = loadDeployment(env.deploymentName);
  console.log(`Deployment: ${deploymentPath(env.deploymentName)}`);
  if (!deployment.settings) {
    console.log("No Settings instance yet: just settings-init");
    return;
  }
  if (!env.ownerMnemonic && !env.agentMnemonic) {
    // Read-only, no key needed: the kill switch, from the chain.
    const provider = createProvider(env.provider);
    const ref = settingsRefFor(deployment.settings, env.networkId);
    const utxo = await findSettingsUtxo(provider, ref);
    console.log(
      `Settings:   ${utxo?.output.plutusData ? `pause_protocol = ${decodeSettings(utxo.output.plutusData).state.paused}` : "not found on chain"}`,
    );
    console.log("No owner or agent key: owner and admin commands need OWNER_MNEMONIC (.env.local).");
    return;
  }
  const { settings, agentWallet } = await open(env, env.ownerMnemonic ? "owner" : "agent");
  const state = await settings!.read();
  console.log(`Settings:   pause_protocol = ${state.paused}`);
  if (!agentWallet) {
    console.log("No Agent Wallet yet: just wallet-create");
    return;
  }
  console.log(`Agent Wallet ${agentWallet.deployment.address}`);
  const wallet = await agentWallet.fetchState();
  if (wallet) printState(wallet);
  else console.log("  closed");
}

async function settingsInit(applyDelay: number): Promise<void> {
  const env = requireEnv();
  const { wallet, provider, network } = await connect(env, "owner");
  const address = await wallet.getChangeAddress();
  if (await topupOnDevnet(provider, address, "10000")) {
    console.log(`Funded the owner ${address.slice(0, 20)}... from the devnet faucet.`);
  }
  const { built, deployment } = await launchSettings({ provider, wallet, network, applyDelay });
  const txHash = await submit(built, provider, address);
  // A new Settings instance invalidates any wallet bound to the old one.
  saveDeployment({ network: env.deploymentName, settings: deployment });
  console.log("Settings launched with pause_protocol = false.");
  console.log(`  tx: ${txHash}`);
  console.log(`  saved to ${deploymentPath(env.deploymentName)}`);
}

async function setProtocolPaused(paused: boolean): Promise<void> {
  const env = requireEnv();
  const { settings, provider } = await open(env, "owner");
  if (!settings) throw new Error("No Settings instance yet: just settings-init");

  const state = await settings.read();
  if (state.paused === paused && state.pending === null) {
    console.log(`Already pause_protocol = ${paused}; nothing to do.`);
    return;
  }
  let applyAfter: number;
  if (state.pending?.paused === paused) {
    applyAfter = state.pending.applyAfter;
    console.log(`pause_protocol = ${paused} is already proposed; applying it.`);
  } else {
    const proposal = await settings.proposePaused(paused);
    console.log(
      `Proposed pause_protocol = ${paused}: ${await submit(proposal.built, provider, settings.ref.address)}`,
    );
    applyAfter = proposal.applyAfter;
  }
  console.log(`Waiting until ${new Date(applyAfter).toISOString()} to apply it...`);
  await waitUntil(provider, applyAfter);
  const txHash = await submit(await settings.apply(), provider, settings.ref.address);
  console.log(`Applied pause_protocol = ${paused}: ${txHash}`);
}

async function walletCreate(policyPath: string, lovelace: bigint): Promise<void> {
  const env = requireEnv();
  const { wallet, provider, network, deployment } = await open(env, "owner");
  if (!deployment.settings) throw new Error("No Settings instance yet: just settings-init");
  const address = await wallet.getChangeAddress();
  if (await topupOnDevnet(provider, address, "10000")) {
    console.log(`Funded the owner ${address.slice(0, 20)}... from the devnet faucet.`);
  }

  const file = parsePolicyFile(policyPath);
  let agent = file.agent;
  let agentAddress = file.agentAddress;
  if (agent === undefined) {
    if (!env.agentMnemonic) {
      throw new Error("Give `agent` in the policy file, or set AGENT_MNEMONIC.");
    }
    const agentWallet = await connect(env, "agent");
    agentAddress = await agentWallet.wallet.getChangeAddress();
    agent = paymentKeyHash(agentAddress);
    if (await topupOnDevnet(provider, agentAddress, "100")) {
      console.log(`Funded the agent ${agentAddress.slice(0, 20)}... (fees, collateral).`);
    }
  }
  const policy = {
    owner: file.owner,
    agent,
    agentValidUntil: file.agentValidUntil ?? Date.now() + 30 * 24 * 3_600_000,
    whitelist: file.whitelist ?? [],
    blacklist: file.blacklist ?? [],
    maxPerTx: file.maxPerTx ?? 0n,
    maxPerWindow: file.maxPerWindow ?? 0n,
    windowLength: file.windowLength ?? 24 * 3_600_000,
    paused: file.paused ?? false,
  };
  const settings = settingsRefFor(deployment.settings, env.networkId);
  const created = await createWallet(
    { provider, network, wallet, settings, agentAddress },
    policy,
    lovelace,
  );
  const txHash = await submit(created.built, provider, created.deployment.address);
  saveDeployment({ ...deployment, wallet: created.deployment });
  console.log(`Agent Wallet created with ${ada(lovelace)}.`);
  console.log(`  address:   ${created.deployment.address}`);
  console.log(`  policy id: ${created.deployment.policyId}`);
  if (agentAddress) console.log(`  agent:     ${agentAddress}`);
  else console.log("  agent address unknown: give `agent` as an address to read its intents.");
  console.log(`  tx:        ${txHash}`);
  console.log(`  saved to ${deploymentPath(env.deploymentName)}`);
}

/**
 * Record an Agent Wallet created elsewhere (e.g. in the owner's web app) in
 * deployments/<network>.json, so the CLI and the MCP server can use it. The id
 * is the wallet's seed UTxO (`<tx hash>#<index>`, as the web app shows it).
 * The wallet must exist on chain; when its agent is AGENT_MNEMONIC's key, the
 * agent address is recorded too (its intents are read from there).
 */
async function walletImport(id: string): Promise<void> {
  const seed = parseWalletId(id);
  if (!seed) throw new Error("usage: wallet-import <tx hash>#<index> (the Agent Wallet id)");
  const env = requireEnv();
  const deployment = loadDeployment(env.deploymentName);
  if (!deployment.settings) {
    throw new Error(`No Settings instance in ${deploymentPath(env.deploymentName)}.`);
  }
  const wallet = walletDeployment(seed, settingsRefFor(deployment.settings, env.networkId), env.networkId);
  const role = env.agentMnemonic ? "agent" : "owner";
  const conn = await connect(env, role);
  const state = await new AgentWallet({ ...conn, deployment: wallet }).fetchState();
  if (!state) {
    throw new Error(
      `No open Agent Wallet with id ${id} on ${env.network} for this Settings instance (address ${wallet.address}).`,
    );
  }
  let agentAddress: string | undefined;
  if (env.agentMnemonic) {
    const own = await (await connect(env, "agent")).wallet.getChangeAddress();
    if (paymentKeyHash(own) === state.agent) agentAddress = own;
  }
  if (deployment.wallet && deployment.wallet.address !== wallet.address) {
    console.log(`Replacing the recorded Agent Wallet ${deployment.wallet.address}.`);
  }
  saveDeployment({ ...deployment, wallet: agentAddress ? { ...wallet, agentAddress } : wallet });
  console.log(`Agent Wallet imported: ${wallet.address}`);
  console.log(`  policy id: ${wallet.policyId}`);
  printState(state);
  if (agentAddress) console.log(`  agent:     ${agentAddress} (AGENT_MNEMONIC)`);
  else console.log("  AGENT_MNEMONIC is not this wallet's agent: the MCP server could not pay from it.");
  console.log(`  saved to ${deploymentPath(env.deploymentName)}`);
}

async function walletState(): Promise<void> {
  const env = requireEnv();
  const { agentWallet } = await openWallet(env, env.ownerMnemonic ? "owner" : "agent");
  console.log(`Agent Wallet ${agentWallet.deployment.address}`);
  const state = await agentWallet.fetchState();
  if (state) printState(state);
  else console.log("  closed");
  const loose = await agentWallet.looseUtxos();
  if (loose.length > 0) console.log(`  loose UTxOs (sweepable by the owner): ${loose.length}`);
}

async function ownerTx(
  action: (wallet: AgentWallet) => Promise<BuiltTx>,
  done: string,
): Promise<void> {
  const env = requireEnv();
  const { agentWallet, provider } = await openWallet(env, "owner");
  const built = await action(agentWallet);
  // Wait for the new state UTxO, unless the tx closed the wallet.
  const keepsState = built.outputs.some((o) => o.label === "state");
  const txHash = await submit(built, provider, keepsState ? agentWallet.deployment.address : undefined);
  console.log(done);
  console.log(`  tx: ${txHash}`);
}

/** The policy's agent is now `agent`: keep the recorded agent address in step. */
function recordAgentAddress(agent: string, agentAddress: string | undefined): void {
  const env = requireEnv();
  const deployment = loadDeployment(env.deploymentName);
  if (!deployment.wallet) return;
  const { agentAddress: old, ...wallet } = deployment.wallet;
  const next = agentAddress ?? (old && paymentKeyHash(old) === agent ? old : undefined);
  saveDeployment({ ...deployment, wallet: next ? { ...wallet, agentAddress: next } : wallet });
  if (!next) {
    console.log("Give `agent` as an address in the policy file to read the new agent's intents.");
  }
}

async function walletPay(to: string, lovelace: bigint, reason: string): Promise<void> {
  const env = requireEnv();
  const { agentWallet, provider } = await openWallet(env, "agent");
  const result = await agentWallet.agentPay(to, lovelace, reason);
  switch (result.status) {
    case "executed":
      await waitForTx(provider, result.txHash, agentWallet.deployment.address);
      console.log(`Status: executed. Paid ${ada(lovelace)} to ${to}.`);
      console.log(`  tx: ${result.txHash}`);
      break;
    case "rejected":
      console.log(`Status: rejected. ${result.reason}`);
      break;
    case "pending_approval":
      await waitForTx(provider, result.intent.id);
      console.log(`Status: pending_approval. ${result.reason}`);
      console.log(`  intent ${result.intent.id} published on-chain; the owner can run:`);
      console.log(`  just wallet-approve ${result.intent.id}`);
      console.log(`  just wallet-reject ${result.intent.id}`);
      break;
  }
}

/** The wallet as the owner when OWNER_MNEMONIC is set, else as the agent. */
const reader = (env: AgentWalletEnv) => openWallet(env, env.ownerMnemonic ? "owner" : "agent");

async function walletPending(): Promise<void> {
  const env = requireEnv();
  const { agentWallet } = await reader(env);
  const intents = await agentWallet.listIntents();
  if (intents.length === 0) {
    console.log("No payment requests from the agent.");
    return;
  }
  for (const i of intents) {
    const when = new Date(i.blockTime || i.createdAt).toISOString();
    console.log(`${i.status.padEnd(8)} ${i.id}`);
    console.log(`         ${ada(i.amount)} to ${i.to}`);
    console.log(`         reason: ${i.reason}`);
    console.log(`         requested ${when}${i.resolvedBy ? `; settled by tx ${i.resolvedBy}` : ""}`);
  }
}

async function walletHistory(): Promise<void> {
  const env = requireEnv();
  const { agentWallet } = await reader(env);
  const entries = await agentWallet.history();
  if (entries.length === 0) {
    console.log("No transactions yet.");
    return;
  }
  for (const e of entries) {
    const when = e.blockTime ? new Date(e.blockTime).toISOString() : "unknown time";
    console.log(`${when} ${e.kind.padEnd(16)} ${ada(e.delta).padStart(14)}  tx ${e.txHash}`);
    for (const to of e.to) console.log(`    to ${to.address} (${ada(to.lovelace)})`);
    if (e.reason) console.log(`    reason: ${e.reason}`);
    if (e.intent) console.log(`    intent: ${e.intent}`);
  }
}

/** New owner and agent mnemonics, printed to the terminal only (never saved). */
async function keys(networkArg: string | undefined): Promise<void> {
  loadEnvFiles([".env.local", ".env", "../.env"]);
  const network = networkArg ?? (process.env.CARDANO_NETWORK?.trim() || "preview");
  if (!["preview", "preprod", "mainnet"].includes(network)) {
    throw new Error("usage: keys [preview|preprod|mainnet]");
  }
  const networkId = network === "mainnet" ? 1 : 0;
  console.log(`New keys for ${network}. Nothing is written to disk: copy them into .env.local`);
  console.log("(gitignored) and keep a backup. Anyone with a mnemonic controls its funds.\n");
  for (const role of ["OWNER", "AGENT"] as const) {
    const words = MeshWallet.brew() as string[];
    const wallet = new MeshWallet({ networkId, key: { type: "mnemonic", words } });
    await wallet.init();
    const address = await wallet.getChangeAddress();
    console.log(`${role}_MNEMONIC=${words.join(" ")}`);
    console.log(`# ${role.toLowerCase()} address: ${address}`);
    console.log(`# ${role.toLowerCase()} key hash: ${paymentKeyHash(address)}\n`);
  }
  console.log("Fund both addresses (the agent needs a few ADA for its own fees), e.g. from");
  console.log("the testnet faucet: https://docs.cardano.org/cardano-testnets/tools/faucet");
}

async function addresses(): Promise<void> {
  const env = requireEnv();
  const deployment = loadDeployment(env.deploymentName);
  for (const role of ["owner", "agent"] as const) {
    const mnemonic = role === "owner" ? env.ownerMnemonic : env.agentMnemonic;
    if (!mnemonic) {
      console.log(`${role.padEnd(6)}  (${role.toUpperCase()}_MNEMONIC not set)`);
      continue;
    }
    const wallet = new MeshWallet({ networkId: env.networkId, key: { type: "mnemonic", words: mnemonic } });
    await wallet.init();
    console.log(`${role.padEnd(6)}  ${await wallet.getChangeAddress()}`);
  }
  console.log(`wallet  ${deployment.wallet?.address ?? `(none in ${deploymentPath(env.deploymentName)})`}`);
  if (deployment.wallet?.agentAddress) {
    console.log(`        agent recorded in the deployment: ${deployment.wallet.agentAddress}`);
  }
}

/** The lines ../mcp needs (public data only; the agent mnemonic is not printed). */
function mcpEnv(): void {
  const env = requireEnv();
  const deployment = loadDeployment(env.deploymentName);
  if (!deployment.wallet) {
    throw new Error(`No Agent Wallet in ${deploymentPath(env.deploymentName)}. Create one first.`);
  }
  console.log("# Agent Wallet deployment for the MCP server: add these lines to mcp/.env.local,");
  console.log("# with AGENT_MNEMONIC and, off a local devnet, a provider key (see mcp/.env.example).");
  console.log(`CARDANO_NETWORK=${env.network}`);
  console.log(`AGENT_WALLET_DEPLOYMENT=${JSON.stringify(deployment.wallet)}`);
}

/**
 * The VITE_ lines the owner's frontend (../frontend) needs for this network:
 * the network and the protocol Settings instance (public chain data only).
 */
function frontendEnv(): void {
  const env = requireEnv();
  const deployment = loadDeployment(env.deploymentName);
  if (!deployment.settings) {
    throw new Error(
      `No Settings instance in ${deploymentPath(env.deploymentName)}. Launch it first: just settings-init`,
    );
  }
  const { seedUtxo, authKeyHash, applyDelay } = deployment.settings;
  console.log("# Protocol Settings for the frontend: add these lines to frontend/.env.local");
  console.log("# (optionally with VITE_BLOCKFROST_PROJECT_ID; see frontend/.env.example).");
  console.log(`VITE_CARDANO_NETWORK=${env.network}`);
  if (env.provider.kind === "yaci") console.log(`VITE_INDEXER_URL=${env.provider.url}`);
  // Quoted: dotenv (Vite) reads an unquoted "#" as the start of a comment.
  console.log(`VITE_SETTINGS_SEED_UTXO="${seedUtxo.txHash}#${seedUtxo.outputIndex}"`);
  console.log(`VITE_SETTINGS_AUTH_KEY_HASH=${authKeyHash}`);
  console.log(`VITE_SETTINGS_APPLY_DELAY_MS=${applyDelay}`);
  if (deployment.wallet) {
    const { seed } = deployment.wallet;
    console.log(`# Agent Wallet of this deployment (open it by this id): ${seed.txHash}#${seed.outputIndex}`);
  }
}

/**
 * Check the provider configured in one dotenv file only (default: the
 * project's ../.env, as `just setup` writes it): reads the latest block.
 * Prints which provider answered, never its key.
 */
async function providerCheck(file = "../.env"): Promise<void> {
  if (!existsSync(file)) throw new Error(`${file} does not exist (run \`just setup\` from the project root).`);
  const vars = parseDotenv(readFileSync(file));
  const network = (vars.CARDANO_NETWORK ?? "").trim() || "preview";
  if (!isPublicNetwork(network)) throw new Error(`CARDANO_NETWORK=${network} is not preview, preprod or mainnet.`);
  const provider = selectProvider(network, vars);
  const name = { yaci: "local devnet", blockfrost: "Blockfrost", demeter: "Demeter", koios: "Koios" }[provider.kind];
  const keys = [vars.BLOCKFROST_PROJECT_ID, vars.DEMETER_API_KEY, vars.KOIOS_API_KEY]
    .map((k) => (k ?? "").trim())
    .filter((k) => k.length >= 6);
  try {
    const time = await checkProvider(provider);
    console.log(`OK: ${name} (${network}) answers; latest block at ${new Date(time).toISOString()}.`);
  } catch (error) {
    let text = error instanceof Error ? error.message : String(error);
    for (const k of keys) text = text.split(k).join("[redacted]");
    throw new Error(`${name} (${network}) did not answer: ${text.slice(0, 300)}`);
  }
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  switch (command) {
    case undefined:
    case "status":
      return printStatus();
    case "settings-init": {
      const delay = Number(args[0] ?? "0");
      if (!Number.isSafeInteger(delay) || delay < 0) throw new Error("usage: settings-init [applyDelayMs]");
      return settingsInit(delay);
    }
    case "protocol-pause":
      return setProtocolPaused(true);
    case "protocol-unpause":
      return setProtocolPaused(false);
    case "wallet-create":
      if (!args[0]) throw new Error("usage: wallet-create <policy.json> <lovelace>");
      return walletCreate(args[0], lovelaceArg(args[1], "wallet-create <policy.json> <lovelace>"));
    case "wallet-state":
      return walletState();
    case "wallet-import":
      if (!args[0]) throw new Error("usage: wallet-import <tx hash>#<index>");
      return walletImport(args[0]);
    case "wallet-deposit": {
      const amount = lovelaceArg(args[0], "wallet-deposit <lovelace>");
      return ownerTx((w) => w.deposit(amount), `Deposited ${ada(amount)}.`);
    }
    case "wallet-pay": {
      const usage = "wallet-pay <to> <lovelace> <reason>";
      if (!args[0]) throw new Error(`usage: ${usage}`);
      const amount = lovelaceArg(args[1], usage);
      return walletPay(args[0], amount, args.slice(2).join(" "));
    }
    case "wallet-pending":
      return walletPending();
    case "wallet-history":
      return walletHistory();
    case "wallet-approve": {
      const id = args[0];
      if (!id) throw new Error("usage: wallet-approve <intentId>");
      return ownerTx((w) => w.ownerApprove(id), `Approved intent ${id}: paid.`);
    }
    case "wallet-reject": {
      const id = args[0];
      if (!id) throw new Error("usage: wallet-reject <intentId>");
      return ownerTx((w) => w.ownerReject(id), `Rejected intent ${id}; 1 ADA sent to the agent.`);
    }
    case "keys":
      return keys(args[0]);
    case "addresses":
      return addresses();
    case "mcp-env":
      return mcpEnv();
    case "frontend-env":
      return frontendEnv();
    case "provider-check":
      return providerCheck(args[0]);
    case "wallet-update": {
      if (!args[0]) throw new Error("usage: wallet-update <policy.json>");
      const { agentAddress, ...changes } = parsePolicyFile(args[0]);
      await ownerTx((w) => w.updatePolicy(changes), "Policy updated.");
      if (changes.agent !== undefined) recordAgentAddress(changes.agent, agentAddress);
      return;
    }
    case "wallet-pause":
      return ownerTx((w) => w.pause(), "Agent Wallet paused: the agent cannot spend.");
    case "wallet-unpause":
      return ownerTx((w) => w.unpause(), "Agent Wallet unpaused.");
    case "wallet-withdraw": {
      const amount = args[0] === "all" ? "all" : lovelaceArg(args[0], "wallet-withdraw <lovelace|all>");
      return ownerTx(
        (w) => w.withdraw(amount),
        amount === "all" ? "Withdrew everything; the Agent Wallet is closed." : `Withdrew ${ada(amount)}.`,
      );
    }
    default:
      throw new Error(
        `Unknown command "${command}". Use: status | settings-init | protocol-pause | ` +
          "protocol-unpause | wallet-create | wallet-import | wallet-state | wallet-deposit | wallet-pay | " +
          "wallet-pending | wallet-approve | wallet-reject | wallet-history | wallet-update | " +
          "wallet-pause | wallet-unpause | wallet-withdraw | keys | addresses | mcp-env | " +
          "frontend-env | provider-check",
      );
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
