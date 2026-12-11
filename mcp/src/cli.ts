#!/usr/bin/env node
import { relative, resolve } from "node:path";

import { PACKAGE_DIR, loadConfig, type McpConfig } from "./config.js";
import { errorOutput, LOW_AGENT_BALANCE, lovelaceToAda, walletVerdict } from "./tools.js";
import { AgentRuntime } from "./wallet.js";

// The MCP server's terminal commands (Spanish, for the person setting it up):
//
//   node dist/cli.js agent            the agent's address, fee balance, wallet in use
//                                     and how to register the server (creates the key)
//   node dist/cli.js use-wallet <id>  choose the Agent Wallet by its id
//
// The agent's mnemonic is never printed.

const FAUCET = "https://docs.cardano.org/cardano-testnets/tools/faucet";

const PROVIDERS = { yaci: "devnet local (Yaci)", blockfrost: "Blockfrost", demeter: "Demeter", koios: "Koios (público)" };

/** A path relative to the project root when it is inside it. */
const shown = (path: string) => {
  const rel = relative(resolve(PACKAGE_DIR, ".."), path);
  return rel && !rel.startsWith("..") ? rel : path;
};

/** A short error line, with every secret removed (a Demeter URL carries the key). */
const why = (error: unknown, config: McpConfig) =>
  String(errorOutput(error, config.secrets).result.message).slice(0, 200);

function keyLine(config: McpConfig): string {
  switch (config.key.source) {
    case "env":
      return "AGENT_MNEMONIC (entorno o mcp/.env.local)";
    case "file":
      return shown(config.key.file);
    case "generated":
      return `${shown(config.key.file)} (nueva: creada ahora, solo vos la tenés; hacé una copia)`;
  }
}

async function agent(config: McpConfig): Promise<void> {
  const runtime = new AgentRuntime(config);
  const testnet = config.env.network !== "mainnet";
  const unit = testnet ? "tADA" : "ADA";
  const address = await runtime.agentAddress();
  console.log(`Agente del MCP · red ${config.env.deploymentName} · proveedor ${PROVIDERS[config.env.provider.kind]}`);
  console.log(`Clave:     ${keyLine(config)}`);
  console.log(`Dirección: ${address}`);

  let balance: bigint | null = null;
  try {
    balance = await runtime.agentBalance();
    console.log(`Saldo para comisiones: ${lovelaceToAda(balance)} ${unit}`);
  } catch (error) {
    console.log(`Saldo para comisiones: no se pudo leer (${why(error, config)})`);
  }
  if (testnet && (balance === null || balance < LOW_AGENT_BALANCE)) {
    console.log(`  Cargale unos ${unit} para comisiones desde el faucet: ${FAUCET}`);
  }

  const selection = runtime.walletSelection();
  console.log("");
  if ("deployment" in selection) {
    const from = selection.source === "env" ? "AGENT_WALLET_DEPLOYMENT" : shown(config.paths.choiceFile);
    console.log(`Agent Wallet en uso: ${selection.id} (${from})`);
    console.log(`  ${selection.deployment.address}`);
    try {
      const check = await runtime.inspect(selection.deployment);
      const verdict = walletVerdict(check, await runtime.agentKeyHash());
      console.log(
        verdict === "ok"
          ? "  Esta clave es su agente: listo para usar."
          : verdict === "otherAgent"
            ? "  Su agente es OTRA clave: en la web, Política → Agente, pegá la dirección de arriba."
            : "  No está abierta en la cadena (¿cerrada, u otra red?).",
      );
    } catch (error) {
      console.log(`  No se pudo leer de la cadena (${why(error, config)})`);
    }
  } else if (selection.source === "none") {
    console.log("Agent Wallet en uso: ninguna. Elegila por su id: just use-wallet <id>");
    console.log("  (o pedile al agente que use la herramienta use_wallet con ese id)");
  } else {
    console.log(`Agent Wallet en uso: no válida (${selection.problem})`);
  }

  console.log("");
  console.log("Pegá la dirección del agente en la web app: al crear la wallet (dirección del agente),");
  console.log("o en una wallet existente, Política → Agente.");
  console.log("");
  console.log("Registrá el MCP en Claude Code (una sola vez):");
  console.log(`  claude mcp add -s user agent-wallet -- node ${resolve(PACKAGE_DIR, "dist", "index.js")}`);
}

async function useWalletCommand(config: McpConfig, id: string): Promise<boolean> {
  const runtime = new AgentRuntime(config);
  if (runtime.walletSelection().source === "env") {
    console.log("AGENT_WALLET_DEPLOYMENT está definido (entorno o mcp/.env.local) y tiene prioridad:");
    console.log("sacalo para elegir la wallet por id.");
    return false;
  }
  const address = await runtime.agentAddress();
  const check = await runtime.checkWallet(id.trim());
  switch (walletVerdict(check, await runtime.agentKeyHash())) {
    case "underivable":
      console.log(`No se puede usar ese id: ${(check as { problem: string }).problem}`);
      return false;
    case "notFound":
      console.log(`No hay una Agent Wallet abierta con id ${id.trim()} en ${runtime.network}.`);
      return false;
    case "otherAgent":
      console.log("El agente de esa wallet es otra clave. En la web app, Política → Agente, pegá:");
      console.log(`  ${address}`);
      console.log("y volvé a correr este comando.");
      return false;
    case "ok":
      await runtime.selectWallet(id.trim());
      console.log(`Agent Wallet elegida: ${id.trim()}`);
      console.log(`  ${(check as { address: string }).address}`);
      console.log(`Guardada en ${shown(config.paths.choiceFile)}. El MCP la usa desde la próxima llamada.`);
      return true;
  }
}

async function main(): Promise<number> {
  const [command, ...args] = process.argv.slice(2);
  const loaded = loadConfig();
  if (!loaded.ok) {
    console.error(`Configuración inválida: ${loaded.problems.join("; ")}`);
    return 1;
  }
  const config = loaded.config;
  try {
    switch (command) {
      case "agent":
        await agent(config);
        return 0;
      case "use-wallet":
        if (!args[0]) {
          console.error("uso: use-wallet <tx hash>#<index>");
          return 2;
        }
        return (await useWalletCommand(config, args[0])) ? 0 : 1;
      default:
        console.error("comandos: agent | use-wallet <id>");
        return 2;
    }
  } catch (error) {
    console.error(`Error: ${why(error, config)}`);
    return 1;
  }
}

process.exitCode = await main();
