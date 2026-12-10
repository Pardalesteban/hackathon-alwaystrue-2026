import { readFileSync } from "node:fs";

import type { BuiltTx } from "@meshsdk/core";

import {
  AgentWallet,
  createWallet,
  paymentKeyHash,
  type WalletPolicy,
  type WalletState,
} from "./agent-wallet.js";
import { hasBundledBlueprint } from "./blueprint.js";
import {
  type AgentWalletEnv,
  connect,
  deploymentPath,
  loadDeployment,
  loadEnv,
  openDeployment,
  saveDeployment,
  topupOnDevnet,
  waitForTx,
  waitUntil,
} from "./node.js";
import { launchSettings, settingsRefFor } from "./settings.js";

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
//   npx tsx src/cli.ts wallet-pay <to> <lovelace> [reason]       (agent)
//   npx tsx src/cli.ts wallet-approve <to> <lovelace>
//   npx tsx src/cli.ts wallet-update <policy.json>
//   npx tsx src/cli.ts wallet-pause | wallet-unpause
//   npx tsx src/cli.ts wallet-withdraw <lovelace|all>

const ada = (lovelace: bigint) => `${Number(lovelace) / 1_000_000} ADA`;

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

function parsePolicyFile(path: string): Partial<WalletPolicy> {
  const file = JSON.parse(readFileSync(path, "utf-8")) as PolicyFile;
  const policy: Partial<WalletPolicy> = {};
  if (file.owner !== undefined) policy.owner = keyHash(file.owner);
  if (file.agent !== undefined) policy.agent = keyHash(file.agent);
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
  if (!env.ownerMnemonic && !env.agentMnemonic) return;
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
  const { settings, provider, wallet } = await open(env, "owner");
  if (!settings) throw new Error("No Settings instance yet: just settings-init");
  const address = await wallet.getChangeAddress();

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
    console.log(`Proposed pause_protocol = ${paused}: ${await submit(proposal.built, provider, address)}`);
    applyAfter = proposal.applyAfter;
  }
  console.log(`Waiting until ${new Date(applyAfter).toISOString()} to apply it...`);
  await waitUntil(provider, applyAfter);
  const txHash = await submit(await settings.apply(), provider, address);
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
  if (agent === undefined) {
    if (!env.agentMnemonic) {
      throw new Error("Give `agent` in the policy file, or set AGENT_MNEMONIC.");
    }
    const agentWallet = await connect(env, "agent");
    const agentAddress = await agentWallet.wallet.getChangeAddress();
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
  const created = await createWallet({ provider, network, wallet, settings }, policy, lovelace);
  const txHash = await submit(created.built, provider, created.deployment.address);
  saveDeployment({ ...deployment, wallet: created.deployment });
  console.log(`Agent Wallet created with ${ada(lovelace)}.`);
  console.log(`  address:   ${created.deployment.address}`);
  console.log(`  policy id: ${created.deployment.policyId}`);
  console.log(`  tx:        ${txHash}`);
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

async function walletPay(to: string, lovelace: bigint, reason: string): Promise<void> {
  const env = requireEnv();
  const { agentWallet, provider } = await openWallet(env, "agent");
  const result = await agentWallet.agentPay(to, lovelace, reason);
  switch (result.status) {
    case "executed":
      await waitForTx(provider, result.txHash, agentWallet.deployment.address);
      console.log(`Executed: paid ${ada(lovelace)} to ${to}.`);
      console.log(`  tx: ${result.txHash}`);
      break;
    case "rejected":
      console.log(`Rejected: ${result.reason}`);
      process.exitCode = 2;
      break;
    case "pending_approval":
      console.log(`Needs the owner's approval: ${result.reason}`);
      console.log(`  intent ${result.intent.id}; the owner can approve it with:`);
      console.log(`  just wallet-approve ${to} ${lovelace}`);
      process.exitCode = 3;
      break;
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
    case "wallet-deposit": {
      const amount = lovelaceArg(args[0], "wallet-deposit <lovelace>");
      return ownerTx((w) => w.deposit(amount), `Deposited ${ada(amount)}.`);
    }
    case "wallet-pay": {
      if (!args[0]) throw new Error("usage: wallet-pay <to> <lovelace> [reason]");
      const amount = lovelaceArg(args[1], "wallet-pay <to> <lovelace> [reason]");
      return walletPay(args[0], amount, args.slice(2).join(" ") || "CLI payment");
    }
    case "wallet-approve": {
      if (!args[0]) throw new Error("usage: wallet-approve <to> <lovelace>");
      const to = args[0];
      const amount = lovelaceArg(args[1], "wallet-approve <to> <lovelace>");
      return ownerTx((w) => w.ownerApprove({ to, amount }), `Approved: paid ${ada(amount)} to ${to}.`);
    }
    case "wallet-update": {
      if (!args[0]) throw new Error("usage: wallet-update <policy.json>");
      const changes = parsePolicyFile(args[0]);
      return ownerTx((w) => w.updatePolicy(changes), "Policy updated.");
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
          "protocol-unpause | wallet-create | wallet-state | wallet-deposit | wallet-pay | " +
          "wallet-approve | wallet-update | wallet-pause | wallet-unpause | wallet-withdraw",
      );
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
