import { existsSync, readFileSync } from "node:fs";

import { parse as parseDotenv } from "dotenv";
import {
  type BuiltTx,
  guard,
  MeshWallet,
  metadata,
  output,
  referenceInput,
  spend,
  validity,
  YaciProvider,
} from "@meshsdk/core";
import { slotStart } from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import {
  AgentWallet,
  createWallet,
  deriveWallet,
  nextWindow,
  paymentKeyHash,
  SpendAction,
  walletDatumToData,
} from "./agent-wallet.js";
import { hasBundledBlueprint } from "./blueprint.js";
import { AGENT_WALLET_METADATA_LABEL, encodeMessage } from "./intents.js";
import { resolveNetwork, waitForTx, waitUntil } from "./node.js";
import { chainTime, findSettingsUtxo, launchSettings, ProtocolSettings } from "./settings.js";

// End-to-end test against a local devnet (Yaci DevKit), in one chained
// scenario to keep the run short: an owner and an agent funded by the faucet,
// a Settings instance as global kill switch, and an Agent Wallet the agent
// spends from within the owner's policy. Transactions that bypass the SDK's
// off-chain checks are built by hand and must be refused by the validator
// (the build's script evaluation throws).
//
// Runs only when a devnet is available (INDEXER_URL, written to ../.env by
// `just -f devnet/Justfile dev` or exported by the devnet component's `just
// test`) and the on-chain blueprint has been bundled; otherwise it skips.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (!existsSync(path)) continue;
  for (const [key, value] of Object.entries(parseDotenv(readFileSync(path)))) {
    if (value.trim() !== "" && (process.env[key] ?? "").trim() === "") process.env[key] = value;
  }
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();

// When set (by the end-to-end CI smoke test), a skip is a failure, but only
// once a devnet is live (INDEXER_URL set).
const requireDevnet = (process.env.CARDANO_INIT_REQUIRE_DEVNET ?? "").trim() !== "";

if (requireDevnet && indexerUrl !== "" && !hasBundledBlueprint()) {
  describe("Agent Wallet on a Yaci devnet", () => {
    it("must run under CARDANO_INIT_REQUIRE_DEVNET (devnet is live)", () => {
      throw new Error("Devnet is live but no bundled blueprint; build the on-chain component first.");
    });
  });
}

const ADA = 1_000_000n;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The build fails in script evaluation: the validator refuses the tx. */
async function expectRefused(build: Promise<unknown>): Promise<void> {
  const err = await build.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err, "the validator should refuse this transaction").not.toBeNull();
  const text = `${(err as Error).message} ${JSON.stringify((err as { code?: unknown }).code ?? "")}`;
  expect(text).toMatch(/script evaluation failed|EVALUATION_FAILED/);
}

async function poll<T>(fn: () => Promise<T>, ok: (v: T) => boolean, tries = 90): Promise<T> {
  let last!: T;
  for (let i = 0; i < tries; i++) {
    last = await fn();
    if (ok(last)) return last;
    await wait(1000);
  }
  throw new Error("timed out waiting for the devnet to reach the expected state");
}

function freshWallet(provider: YaciProvider): MeshWallet {
  const brewed = MeshWallet.brew();
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
  return new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words },
  });
}

/** A key-only address nobody uses, for payees. */
async function payee(provider: YaciProvider): Promise<string> {
  const wallet = freshWallet(provider);
  await wallet.init();
  return wallet.getChangeAddress();
}

(canRun ? describe : describe.skip)("Agent Wallet on a Yaci devnet", () => {
  it("enforces the owner's policy on the agent, on-chain and off-chain", async () => {
    const started = Date.now();
    const log = (step: string) =>
      console.log(`[e2e +${Math.round((Date.now() - started) / 1000)}s] ${step}`);
    const provider = new YaciProvider(indexerUrl, adminUrl);

    // --- Actors -----------------------------------------------------------
    const owner = freshWallet(provider);
    const agent = freshWallet(provider);
    await owner.init();
    await agent.init();
    const ownerAddress = await owner.getChangeAddress();
    const agentAddress = await agent.getChangeAddress();
    const [shop, stranger, denied] = await Promise.all([
      payee(provider),
      payee(provider),
      payee(provider),
    ]);

    // Yaci's topup amount is in ADA.
    await provider.addressTopup(ownerAddress, "10");
    await provider.addressTopup(ownerAddress, "10000");
    await provider.addressTopup(agentAddress, "10");
    await provider.addressTopup(agentAddress, "100");
    await poll(
      async () => [
        (await provider.fetchAddressUTxOs(ownerAddress)).length,
        (await provider.fetchAddressUTxOs(agentAddress)).length,
      ],
      ([o, a]) => o! >= 2 && a! >= 2,
    );
    log("owner and agent funded");

    const network = await resolveNetwork(
      { network: "preview", provider: { kind: "yaci", url: indexerUrl, adminUrl } },
      provider,
    );
    const sign = async (built: BuiltTx, address?: string) => {
      await built.sign();
      await built.submit();
      await waitForTx(provider, built.txHash, address);
      return built.txHash;
    };

    // --- Settings (global kill switch), owned by the owner here -----------
    const launch = await launchSettings({ provider, wallet: owner, network, applyDelay: 0 });
    await sign(launch.built);
    const settings = new ProtocolSettings({
      provider,
      wallet: owner,
      network,
      deployment: launch.deployment,
    });
    expect(await settings.read()).toEqual({ paused: false, pending: null });
    const setProtocolPaused = async (paused: boolean) => {
      // A short proposal window: devnet blocks are fast.
      const proposal = await settings.proposePaused(paused, undefined, 20_000);
      // Wait until the address lists the new Settings UTxO, not just the tx.
      await sign(proposal.built, settings.ref.address);
      await waitUntil(provider, proposal.applyAfter);
      await sign(await settings.apply(), settings.ref.address);
      expect((await settings.read()).paused).toBe(paused);
    };
    log("settings launched");

    // --- Create -----------------------------------------------------------
    const now = await chainTime(provider);
    const created = await createWallet(
      { provider, network, wallet: owner, settings: settings.ref, agentAddress },
      {
        agent: paymentKeyHash(agentAddress),
        agentValidUntil: now + 24 * 3_600_000,
        whitelist: [shop],
        blacklist: [denied],
        maxPerTx: 10n * ADA,
        maxPerWindow: 25n * ADA,
        windowLength: 3_600_000,
        paused: false,
      },
      50n * ADA,
    );
    const walletAddress = created.deployment.address;
    await sign(created.built, walletAddress);
    const asOwner = new AgentWallet({
      provider,
      network,
      wallet: owner,
      deployment: created.deployment,
    });
    const asAgent = new AgentWallet({
      provider,
      network,
      wallet: agent,
      deployment: created.deployment,
    });
    let state = await asOwner.getState();
    expect(state.lovelace).toBe(50n * ADA);
    expect(state.owner).toBe(paymentKeyHash(ownerAddress));
    expect(state.spentInWindow).toBe(0n);
    expect(state.whitelist).toEqual([shop]);
    log("wallet created");

    // --- Deposit (no signature needed) ------------------------------------
    await sign(await asOwner.deposit(20n * ADA), walletAddress);
    expect((await asOwner.getState()).lovelace).toBe(70n * ADA);
    log("deposit");

    // --- Agent pays within the policy -------------------------------------
    const paid = await asAgent.agentPay(shop, 5n * ADA, "coffee beans");
    expect(paid.status).toBe("executed");
    if (paid.status !== "executed") throw new Error("unreachable");
    await waitForTx(provider, paid.txHash, walletAddress);
    state = await asAgent.getState();
    expect(state.lovelace).toBe(65n * ADA);
    expect(state.spentInWindow).toBe(5n * ADA);
    const shopBalance = async () =>
      (await provider.fetchAddressUTxOs(shop)).reduce(
        (sum, u) => sum + BigInt(u.output.amount.find((a) => a.unit === "lovelace")!.quantity),
        0n,
      );
    expect(await shopBalance()).toBe(5n * ADA);
    log("agentPay within policy: executed");

    // --- Over max_per_tx: an intent on-chain, approved by id --------------
    const big = await asAgent.agentPay(shop, 15n * ADA, "invoice A-1001, a bigger order");
    expect(big.status).toBe("pending_approval");
    if (big.status !== "pending_approval") throw new Error("unreachable");
    expect(big.reason).toMatch(/per-transaction/);
    expect(big.intent).toMatchObject({
      to: shop,
      amount: 15n * ADA,
      reason: "invoice A-1001, a bigger order",
    });
    expect(big.intent.id).toMatch(/^[0-9a-f]{64}$/);
    await waitForTx(provider, big.intent.id, agentAddress);
    const listedA = await asOwner.listIntents();
    expect(listedA).toHaveLength(1);
    expect(listedA[0]).toMatchObject({
      id: big.intent.id,
      to: shop,
      amount: 15n * ADA,
      reason: "invoice A-1001, a bigger order",
      status: "pending",
    });
    // The agent reads the same queue, from its own address.
    expect((await asAgent.listIntents()).map((i) => i.status)).toEqual(["pending"]);
    const approveTx = await asOwner.ownerApprove(big.intent.id);
    await sign(approveTx, walletAddress);
    state = await asOwner.getState();
    expect(state.lovelace).toBe(50n * ADA);
    expect(state.spentInWindow).toBe(5n * ADA); // approved spends do not count
    expect(await shopBalance()).toBe(20n * ADA);
    expect((await asOwner.listIntents())[0]).toMatchObject({
      id: big.intent.id,
      status: "approved",
      resolvedBy: approveTx.txHash,
    });
    // Approving twice is refused.
    await expect(asOwner.ownerApprove(big.intent.id)).rejects.toThrow(/already approved/);
    const history = await asOwner.history();
    expect(history.slice(0, 2)).toMatchObject([
      {
        kind: "approved_payment",
        txHash: approveTx.txHash,
        delta: -15n * ADA,
        reason: "invoice A-1001, a bigger order",
        intent: big.intent.id,
        to: [{ address: shop, lovelace: 15n * ADA }],
      },
      { kind: "agent_payment", txHash: paid.txHash, delta: -5n * ADA, reason: "coffee beans" },
    ]);
    log("over max_per_tx: intent on-chain, approved by id, in the history");

    // --- Blacklisted: rejected; unknown destination: intent, rejected -------
    expect(await asAgent.agentPay(denied, 2n * ADA, "x")).toMatchObject({ status: "rejected" });
    expect(await asAgent.agentPay(shop, 1n * ADA, "  ")).toMatchObject({
      status: "rejected",
      reason: expect.stringMatching(/reason/),
    });
    await expect(asOwner.ownerApprove({ to: denied, amount: 2n * ADA })).rejects.toThrow(
      /blacklisted/,
    );
    const unknown = await asAgent.agentPay(stranger, 2n * ADA, "invoice B-7");
    expect(unknown.status).toBe("pending_approval");
    if (unknown.status !== "pending_approval") throw new Error("unreachable");
    await waitForTx(provider, unknown.intent.id, agentAddress);
    const rejectTx = await asOwner.ownerReject(unknown.intent.id);
    await sign(rejectTx, agentAddress);
    const topup = (await provider.fetchUTxOs(rejectTx.txHash)).filter(
      (u) => u.output.address === agentAddress,
    );
    expect(
      topup.map((u) => u.output.amount.map((a) => [a.unit, a.quantity])),
    ).toEqual([[["lovelace", "1000000"]]]);
    await expect(asOwner.ownerApprove(unknown.intent.id)).rejects.toThrow(/already rejected/);

    // --- A forged intent (a third key, sent to the agent's address) -------
    {
      const forger = freshWallet(provider);
      await forger.init();
      const forgerAddress = await forger.getChangeAddress();
      await provider.addressTopup(forgerAddress, "20");
      await poll(
        () => provider.fetchAddressUTxOs(forgerAddress),
        (u) => u.length > 0,
      );
      const forged = await asAgent.builder.build(
        [
          output({ address: agentAddress, value: { lovelace: 2n * ADA } }),
          metadata({
            metadataLabel: AGENT_WALLET_METADATA_LABEL,
            value: encodeMessage({
              type: "intent",
              wallet: created.deployment.policyId,
              to: stranger,
              amount: 40n * ADA,
              reason: "forged",
              createdAt: Date.now(),
            }),
          }),
        ],
        { payer: forger },
      );
      await sign(forged, agentAddress);
    }
    const listedB = await asOwner.listIntents();
    expect(listedB.map((i) => [i.id, i.status])).toEqual([
      [unknown.intent.id, "rejected"],
      [big.intent.id, "approved"],
    ]);
    log("unknown destination: intent rejected, agent topped up; forged intent ignored");

    // --- Hand-built AgentSpend to a non-whitelisted address ---------------
    // Built from raw parts, bypassing the SDK: only the validator stands in
    // the way.
    {
      const current = await asAgent.getState();
      const lower = slotStart(asAgent.builder, await chainTime(provider));
      const upper = slotStart(asAgent.builder, lower + 300_000);
      const amount = 2n * ADA;
      const { script } = deriveWallet(
        created.deployment.seed,
        created.deployment.settings,
        0,
      );
      const settingsUtxo = await findSettingsUtxo(provider, settings.ref);
      await expectRefused(
        asAgent.builder.build(
          [
            spend.plutus({
              utxo: current.utxo,
              script,
              redeemer: { data: SpendAction.agentSpend(stranger, amount) },
              datum: "inline",
            }),
            output({ address: stranger, value: { lovelace: amount } }),
            output({
              address: walletAddress,
              value: {
                lovelace: current.lovelace - amount,
                [created.deployment.policyId + created.deployment.nftName]: 1n,
              },
              datum: {
                type: "inline",
                data: walletDatumToData({ ...current, ...nextWindow(current, lower, amount)! }),
              },
            }),
            referenceInput({ utxo: settingsUtxo! }),
            validity({ from: lower, until: upper }),
            guard.pubKey({ keyHash: current.agent }),
          ],
          { payer: agent },
        ),
      );
    }
    // The same path through the SDK's unchecked builder, to a whitelisted
    // address, succeeds: the failure above is the whitelist alone.
    await sign(await asAgent.buildAgentSpend(shop, 1n * ADA), walletAddress);
    state = await asAgent.getState();
    expect(state.spentInWindow).toBe(6n * ADA);
    log("hand-built AgentSpend to a non-whitelisted address refused");

    // --- Wallet pause -----------------------------------------------------
    await sign(await asOwner.pause(), walletAddress);
    expect((await asOwner.getState()).paused).toBe(true);
    // (requestApproval: false: the decision only, no intent tx, keeping the
    // agent's UTxOs free for the hand-built tx right after.)
    expect(await asAgent.agentPay(shop, 1n * ADA, "x", { requestApproval: false })).toMatchObject({
      status: "pending_approval",
      reason: expect.stringMatching(/paused/),
    });
    await expectRefused(asAgent.buildAgentSpend(shop, 1n * ADA));
    await sign(await asOwner.unpause(), walletAddress);
    expect((await asOwner.getState()).paused).toBe(false);
    log("wallet pause blocks the agent; unpaused");

    // --- Global kill switch -----------------------------------------------
    await setProtocolPaused(true);
    expect(await asAgent.agentPay(shop, 1n * ADA, "x", { requestApproval: false })).toMatchObject({
      status: "pending_approval",
      reason: expect.stringMatching(/protocol-wide/),
    });
    await expectRefused(asAgent.buildAgentSpend(shop, 1n * ADA));
    // The owner is never blocked by it. Here the 5 ADA go to the agent's own
    // address (its fees), not to the owner.
    const feesTx = await asOwner.withdraw(5n * ADA, { to: agentAddress });
    expect(feesTx.outputs.find((o) => o.label === "withdrawal")).toMatchObject({ address: agentAddress });
    await sign(feesTx, walletAddress);
    expect((await asOwner.getState()).lovelace).toBe(44n * ADA);
    await setProtocolPaused(false);
    const after = await asAgent.agentPay(shop, 2n * ADA, "after the kill switch");
    expect(after.status).toBe("executed");
    if (after.status === "executed") await waitForTx(provider, after.txHash, walletAddress);
    expect((await asAgent.getState()).spentInWindow).toBe(8n * ADA);
    log("kill switch blocks the agent, not the owner; switched off");

    // --- Loose UTxO: only the owner can sweep it --------------------------
    {
      await sign(
        await asOwner.builder.build(
          [output({ address: walletAddress, value: { lovelace: 3n * ADA } })],
          { payer: owner },
        ),
      );
      const [loose] = await poll(
        () => asOwner.looseUtxos(),
        (l) => l.length === 1,
      );
      // Without the owner's signature the validator refuses it.
      const current = await asAgent.getState();
      const { script } = deriveWallet(created.deployment.seed, created.deployment.settings, 0);
      await expectRefused(
        asAgent.builder.build(
          [
            spend.plutus({
              utxo: loose!,
              script,
              redeemer: { data: SpendAction.sweep() },
              datum: "none",
            }),
            referenceInput({ utxo: current.utxo }),
          ],
          { payer: agent },
        ),
      );
      await sign(await asOwner.sweep(loose!));
      await poll(
        () => asOwner.looseUtxos(),
        (l) => l.length === 0,
      );
    }
    log("loose UTxO swept by the owner");

    // --- Agent expiry -----------------------------------------------------
    const expiredAt = (await chainTime(provider)) - 60_000;
    await sign(await asOwner.updatePolicy({ agentValidUntil: expiredAt }), walletAddress);
    expect((await asOwner.getState()).agentValidUntil).toBe(expiredAt);
    expect(await asAgent.agentPay(shop, 1n * ADA, "x", { requestApproval: false })).toMatchObject({
      status: "pending_approval",
      reason: expect.stringMatching(/expired/),
    });
    // Hand-built with a range that ignores the expiry.
    {
      const lower = await asAgent.now();
      await expectRefused(
        asAgent.buildAgentSpend(shop, 1n * ADA, { now: lower, until: lower + 300_000 }),
      );
    }
    log("expired agent refused");

    // --- Withdraw all: burns the NFT and closes the wallet -----------------
    const finalState = await asOwner.getState();
    const closeTx = await asOwner.withdraw("all");
    expect(closeTx.outputs.some((o) => o.label === "state")).toBe(false);
    await sign(closeTx);
    await poll(
      () => asOwner.fetchState(),
      (s) => s === null,
    );
    const unit = created.deployment.policyId + created.deployment.nftName;
    const ownerUtxos = await provider.fetchAddressUTxOs(ownerAddress);
    expect(ownerUtxos.some((u) => u.output.amount.some((a) => a.unit === unit))).toBe(false);
    expect(finalState.lovelace).toBe(42n * ADA);
    log("withdraw all: NFT burned, wallet closed");
  }, 900_000);
});
