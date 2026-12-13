import { type AgentWalletDeployment, createWallet } from "agent-wallet-sdk";
import { useMemo, useRef, useState } from "react";

import { useI18n } from "../app/i18n";
import { useRemembered } from "../app/remembered";
import { useSession } from "../app/session";
import { useTx } from "../app/tx";
import { ArrowRight, WalletIcon } from "../components/Icons";
import { PolicyFields } from "../components/PolicyFields";
import { Ada, Cli, CopyButton, Stamp } from "../components/ui";
import type { MessageKey } from "../i18n";
import { FAUCET_URL, type GeneratedAgentKey, generateAgentKey, registerCommand, useWalletCommand } from "../lib/agentKey";
import { formatAda, formatDateTime, formatDuration, parseAda, shortAddress, shortHash } from "../lib/format";
import {
  emptyPolicyForm,
  type FormPolicy,
  formToPolicy,
  parseAgentAddress,
  type PolicyErrors,
  type PolicyForm,
} from "../lib/policyForm";
import { formatOutRef } from "../lib/walletId";

/** Smallest initial deposit: the network's minimum for the wallet's state output. */
const MIN_DEPOSIT_LOVELACE = 3_000_000n;

type Step = 1 | 2 | 3 | 4;

export function CreateWallet({ onDone, onCancel }: { onDone(id: string): void; onCancel(): void }) {
  const { t, locale } = useI18n();
  const session = useSession();
  const { connection, networkId, settingsRef, network, provider, blueprint } = session;
  const { run, busy } = useTx();
  const { add } = useRemembered();

  const [step, setStep] = useState<Step>(1);
  const [agentInput, setAgentInput] = useState("");
  const [form, setForm] = useState<PolicyForm>(() => emptyPolicyForm(Date.now()));
  const [errors, setErrors] = useState<PolicyErrors>({});
  const [policy, setPolicy] = useState<FormPolicy | null>(null);
  const [depositInput, setDepositInput] = useState("");
  const [depositError, setDepositError] = useState<MessageKey | null>(null);
  const [created, setCreated] = useState<string | null>(null);
  const deploymentRef = useRef<AgentWalletDeployment | null>(null);
  // A key generated here for the agent: in this component's state only, never
  // stored; dropped when the wizard is left.
  const [generated, setGenerated] = useState<GeneratedAgentKey | null>(null);
  const [generating, setGenerating] = useState(false);
  const [copiedAck, setCopiedAck] = useState(false);
  const leave = (then: () => void) => {
    setGenerated(null);
    then();
  };
  const generate = () => {
    setGenerating(true);
    void generateAgentKey(networkId)
      .then((key) => {
        setGenerated(key);
        setAgentInput(key.address);
        setCopiedAck(false);
      })
      .finally(() => setGenerating(false));
  };
  const keyReady = generated === null || copiedAck;
  // "Next" pressed before confirming the command was copied: point at it.
  const [ackNudge, setAckNudge] = useState(0);
  const ackRef = useRef<HTMLLabelElement>(null);
  const missingAck = generated !== null && !copiedAck;

  const prefix = networkId === 1 ? "addr1" : "addr_test1";
  const agent = useMemo(() => (agentInput.trim() ? parseAgentAddress(agentInput, networkId) : null), [agentInput, networkId]);
  // Same for the agent's address (missing or invalid).
  const [agentNudge, setAgentNudge] = useState(0);
  const agentRef = useRef<HTMLInputElement>(null);
  const missingAgent = !(agent && agent.ok);
  const showAgentMissing = agentNudge > 0 && missingAgent;
  const deposit = parseAda(depositInput);
  const balance = connection?.lovelace ?? null;

  const validatePolicy = (): FormPolicy | null => {
    const result = formToPolicy(form, { networkId, now: Date.now(), requireFuture: true });
    if (!result.ok) {
      setErrors(result.errors);
      return null;
    }
    setErrors({});
    setPolicy(result.policy);
    return result.policy;
  };
  const validateDeposit = (): boolean => {
    // The state output needs ~1.6 ADA of min-UTxO with empty lists and more
    // with full ones (datum size); 3 ADA covers the largest policy.
    if (deposit === null || deposit < MIN_DEPOSIT_LOVELACE) {
      setDepositError("create.depositMin");
      return false;
    }
    if (balance !== null && deposit > balance) {
      setDepositError("create.depositOverBalance");
      return false;
    }
    setDepositError(null);
    return true;
  };

  const canGo = (target: Step): boolean => {
    if (target >= 2 && !(agent && agent.ok && keyReady)) return false;
    if (target >= 3 && !validatePolicy()) return false;
    if (target >= 4 && !validateDeposit()) return false;
    return true;
  };
  const go = (target: Step) => {
    if (target < step || canGo(target)) setStep(target);
  };

  const sign = () => {
    if (!connection || !settingsRef || !network || !blueprint || !agent?.ok || !policy || deposit === null) return;
    const agentAddress = agent.address;
    run({
      title: t("create.txTitle"),
      subtitle: `${formatAda(deposit, locale)} ${t("common.ada")}`,
      build: async () => {
        const result = await createWallet(
          { provider, network, wallet: connection.api, settings: settingsRef, agentAddress, blueprint },
          { ...policy, agent: agent.keyHash, paused: false },
          deposit,
        );
        deploymentRef.current = result.deployment;
        return result.built;
      },
      waitAddress: () => deploymentRef.current?.address,
      onConfirmed: () => {
        const d = deploymentRef.current;
        if (!d) return;
        const id = formatOutRef(d.seed);
        add(id, agentAddress);
        setCreated(id);
        void session.refreshWallet();
      },
    });
  };

  const steps: { n: Step; key: MessageKey }[] = [
    { n: 1, key: "create.step1" },
    { n: 2, key: "create.step2" },
    { n: 3, key: "create.step3" },
    { n: 4, key: "create.step4" },
  ];

  return (
    <section aria-labelledby="create-title">
      <div className="page-head">
        <div>
          <h1 className="page-title" id="create-title">
            {t("create.title")}
          </h1>
          <p className="page-sub">{t("create.subtitle")}</p>
        </div>
      </div>

      <nav className="stepper-card" aria-label={t("create.stepsLabel")}>
        <ol className="stepper-list">
          {steps.map(({ n, key }) => (
            <li key={n}>
              <button
                type="button"
                className={`step-btn ${n === step ? "is-current" : n < step ? "is-done" : ""}`}
                aria-current={n === step ? "step" : undefined}
                onClick={() => go(n)}
                disabled={created !== null}
              >
                <span className="step-circle tabular">{n < step ? "✓" : n}</span>
                <span className="step-meta">
                  <span className="step-kicker">{t("create.step", { n })}</span>
                  <span className="step-label">{t(key)}</span>
                </span>
              </button>
            </li>
          ))}
        </ol>
      </nav>

      {step === 1 ? (
        <article className="card">
          <div className="list-head">
            <h3>{t("create.agentTitle")}</h3>
          </div>
          <p className="list-desc">{t("create.agentText")}</p>
          <button type="button" className="btn btn-primary" onClick={generate} disabled={generating || created !== null}>
            {generating ? t("create.generating") : t("create.generateAgent")}
          </button>
          <p className="list-desc" style={{ marginTop: 16 }}>
            {t("create.generateOr")}
          </p>
          <div className="field">
            <label htmlFor="agent-address">{t("create.agentLabel")}</label>
            <input
              id="agent-address"
              ref={agentRef}
              key={`agent-${agentNudge}`}
              className={`input mono${showAgentMissing ? " is-invalid needs-attention-input" : ""}`}
              value={agentInput}
              onChange={(e) => {
                setAgentInput(e.target.value);
                // Another address than the generated one: that key is not used.
                if (generated && e.target.value.trim() !== generated.address) setGenerated(null);
              }}
              placeholder={t("create.agentPlaceholder", { prefix })}
              aria-invalid={agent !== null && !agent.ok}
              autoComplete="off"
              spellCheck={false}
            />
            {showAgentMissing && agent === null ? (
              <span className="field-error visible" role="alert">
                {t("create.agentMissing")}
              </span>
            ) : (
              <span className="field-hint">{t("create.agentHint")}</span>
            )}
          </div>
          {generated ? (
            <div style={{ display: "grid", gap: 12, marginBottom: 16 }}>
              <div className="keyhash-panel">
                <div className="keyhash-head">
                  <span className="keyhash-label">{t("create.generatedTitle")}</span>
                </div>
                <div className="keyhash-value-box">
                  <span className="keyhash-code">{generated.address}</span>
                  <CopyButton text={generated.address} />
                </div>
                {networkId !== 1 ? (
                  <a className="field-hint" href={FAUCET_URL} target="_blank" rel="noreferrer">
                    {t("create.faucet")}
                  </a>
                ) : null}
              </div>
              <Cli
                title={t("create.registerTitle")}
                commands={[registerCommand(generated.words).display]}
                copyText={registerCommand(generated.words).copy}
                note={t("create.registerWarning")}
              />
              <label
                ref={ackRef}
                key={ackNudge}
                className={`confirm-check${missingAck && ackNudge > 0 ? " needs-attention" : ""}`}
              >
                <input type="checkbox" checked={copiedAck} onChange={(e) => setCopiedAck(e.target.checked)} />
                <span>{t("create.copiedConfirm")}</span>
              </label>
              {!copiedAck ? <span className="field-hint">{t("create.copyFirst")}</span> : null}
            </div>
          ) : null}
          {agent === null ? (
            <div className="keyhash-panel is-neutral">
              <div className="keyhash-label" style={{ marginBottom: 4 }}>
                {t("create.keyHashLabel")}
              </div>
              <div style={{ fontSize: 13.5, color: "var(--ink-muted)" }}>{t("create.keyHashNeutral", { prefix })}</div>
            </div>
          ) : agent.ok ? (
            <div className="keyhash-panel">
              <div className="keyhash-head">
                <span className="keyhash-label">{t("create.keyHashLabel")}</span>
                <Stamp kind="aprobado">{t("create.keyHashValid")}</Stamp>
              </div>
              <div className="keyhash-value-box">
                <span className="keyhash-code">{agent.keyHash}</span>
                <CopyButton text={agent.keyHash} />
              </div>
              {agent.keyHash === connection?.keyHash ? (
                <p className="field-error visible">{t("create.ownKeyWarning")}</p>
              ) : null}
            </div>
          ) : (
            <div className="keyhash-panel is-error" role="alert">
              <div className="keyhash-head">
                <span className="keyhash-label" style={{ color: "var(--reject-ink)" }}>
                  {t("create.keyHashLabel")}
                </span>
                <Stamp kind="rechazado">{t("create.keyHashInvalid")}</Stamp>
              </div>
              <div style={{ fontSize: 14, fontWeight: 700, color: "var(--reject-ink)" }}>
                {t(`policyError.${agent.code}` as MessageKey)}
              </div>
            </div>
          )}
        </article>
      ) : null}

      {step === 2 ? (
        <div style={{ display: "grid", gap: 22 }}>
          <PolicyFields form={form} onChange={setForm} errors={errors} networkId={networkId} />
        </div>
      ) : null}

      {step === 3 ? (
        <div className="wizard-grid-2">
          <article className="card">
            <div className="source-wallet-banner">
              <div>
                <div className="source-wallet-kicker">
                  <WalletIcon size={16} />
                  {connection?.wallet.name} · {t("create.walletAvailable")}
                </div>
                <div className="source-wallet-bal tabular">
                  {balance === null ? "—" : formatAda(balance, locale)} <span>{t("common.ada")}</span>
                </div>
              </div>
            </div>
            <div className="list-head">
              <h3>{t("create.depositTitle")}</h3>
            </div>
            <p className="list-desc">{t("create.depositText")}</p>
            <div className="field">
              <label htmlFor="deposit">{t("create.depositLabel")}</label>
              <div className="deposit-input-wrap">
                <input
                  id="deposit"
                  className="input deposit-input tabular"
                  inputMode="decimal"
                  value={depositInput}
                  onChange={(e) => setDepositInput(e.target.value)}
                  aria-invalid={depositError !== null}
                  placeholder="0"
                />
                <span className="deposit-unit-tag">{t("common.ada")}</span>
              </div>
              {depositError ? <span className="field-error visible">{t(depositError)}</span> : <span className="field-hint">{t("create.feeNote")}</span>}
            </div>
          </article>
          <aside className="breakdown-card">
            <div className="breakdown-row">
              <span className="breakdown-k">{t("create.walletAvailable")}</span>
              <span className="breakdown-v">{balance === null ? t("create.walletAvailableUnknown") : <Ada lovelace={balance} />}</span>
            </div>
            <div className="breakdown-row">
              <span className="breakdown-k">{t("create.summaryDeposit")}</span>
              <span className="breakdown-v">{deposit !== null ? <Ada lovelace={deposit} /> : "—"}</span>
            </div>
            <div className="breakdown-sep" />
            <p className="field-hint" style={{ margin: 0 }}>
              {t("funds.alwaysAvailable")}
            </p>
          </aside>
        </div>
      ) : null}

      {step === 4 && policy && agent?.ok && deposit !== null ? (
        <article className={`summary-voucher ${created ? "is-signed" : ""}`}>
          <div className="summary-head">
            <div>
              <div className="summary-kicker">{t("create.summaryKicker")}</div>
              <h2 className="summary-title">{t("create.summaryTitle")}</h2>
            </div>
            {created ? (
              <Stamp kind="aprobado" seal>
                {t("tx.step.confirmed")}
              </Stamp>
            ) : null}
          </div>
          <div className="summary-quote-box">
            <div className="summary-quote-label">{t("create.summaryKicker")}</div>
            <p className="summary-quote-text">
              {policy.whitelist.length === 0
                ? t("create.summaryQuoteNoWhitelist")
                : t("create.summaryQuote", {
                    agent: shortHash(agent.keyHash, 8, 4),
                    count: policy.whitelist.length,
                    perTx: formatAda(policy.maxPerTx, locale),
                    perWindow: formatAda(policy.maxPerWindow, locale),
                    window: formatDuration(policy.windowLength),
                    until: formatDateTime(policy.agentValidUntil, locale),
                  })}
            </p>
          </div>
          {created ? (
            <div className="created-seed-box visible">
              <div className="created-seed-head">
                <span>{t("create.doneId")}</span>
                <CopyButton text={created} className="btn-on-dark-sm" />
              </div>
              <div className="created-seed-id">{created}</div>
              <p className="cli-note">{t("create.doneText")}</p>
            </div>
          ) : null}
          {created ? (
            <div className="created-connect">
              {generated ? (
                <Cli
                  title={t("create.connectTitle")}
                  commands={[registerCommand(generated.words, created).display]}
                  copyText={registerCommand(generated.words, created).copy}
                  note={`${t("create.connectNoteGenerated")} ${t("create.registerWarning")}`}
                />
              ) : (
                <Cli title={t("create.connectTitle")} commands={[useWalletCommand(created)]} note={t("create.connectNote")} />
              )}
              <p className="field-hint">{t("create.tellAi", { id: created })}</p>
            </div>
          ) : null}
          <div className="summary-sections">
            <div className="summary-block">
              <div className="summary-block-head">
                <span className="summary-block-title">{t("create.summaryAgent")}</span>
              </div>
              <div className="summary-kv-list">
                <div className="summary-kv">
                  <span className="summary-kv-k">{t("create.agentLabel")}</span>
                  <span className="summary-kv-v mono">{shortAddress(agent.address)}</span>
                </div>
                <div className="summary-kv">
                  <span className="summary-kv-k">{t("panel.agentKey")}</span>
                  <span className="summary-kv-v mono">{shortHash(agent.keyHash, 10, 6)}</span>
                </div>
                <div className="summary-kv">
                  <span className="summary-kv-k">{t("create.summaryOwner")}</span>
                  <span className="summary-kv-v mono">{connection ? shortAddress(connection.address) : "—"}</span>
                </div>
              </div>
            </div>
            <div className="summary-block">
              <div className="summary-block-head">
                <span className="summary-block-title">{t("create.summaryLimits")}</span>
              </div>
              <div className="summary-kv-list">
                <div className="summary-kv">
                  <span className="summary-kv-k">{t("panel.maxPerTx")}</span>
                  <span className="summary-kv-v">
                    <Ada lovelace={policy.maxPerTx} />
                  </span>
                </div>
                <div className="summary-kv">
                  <span className="summary-kv-k">{t("policy.maxPerWindow")}</span>
                  <span className="summary-kv-v">
                    <Ada lovelace={policy.maxPerWindow} /> / {formatDuration(policy.windowLength)}
                  </span>
                </div>
                <div className="summary-kv">
                  <span className="summary-kv-k">{t("policy.agentValidUntil")}</span>
                  <span className="summary-kv-v">{formatDateTime(policy.agentValidUntil, locale)}</span>
                </div>
              </div>
            </div>
            <div className="summary-block">
              <div className="summary-block-head">
                <span className="summary-block-title">{t("create.summaryLists")}</span>
              </div>
              <div className="summary-kv">
                <span className="summary-kv-k">{t("policy.whitelist")}</span>
                <span className="summary-kv-v">{policy.whitelist.length} / 10</span>
              </div>
              <div className="summary-pills">
                {policy.whitelist.map((a) => (
                  <span className="summary-pill wl mono" key={a} title={a}>
                    {shortAddress(a, 12, 4)}
                  </span>
                ))}
              </div>
              <div className="summary-kv" style={{ marginTop: 10 }}>
                <span className="summary-kv-k">{t("policy.blacklist")}</span>
                <span className="summary-kv-v">{policy.blacklist.length} / 10</span>
              </div>
              <div className="summary-pills">
                {policy.blacklist.map((a) => (
                  <span className="summary-pill bl mono" key={a} title={a}>
                    {shortAddress(a, 12, 4)}
                  </span>
                ))}
              </div>
            </div>
            <div className="summary-block">
              <div className="summary-block-head">
                <span className="summary-block-title">{t("create.summaryDeposit")}</span>
              </div>
              <div className="receipt-amount-big">
                <Ada lovelace={deposit} />
              </div>
            </div>
          </div>
        </article>
      ) : null}

      <div className="wizard-footer">
        <span className="wizard-footer-note">{t("create.footNote")}</span>
        <div className="wizard-footer-actions">
          {created ? (
            <button type="button" className="btn btn-primary" onClick={() => leave(() => onDone(created))}>
              {t("create.openDashboard")}
              <ArrowRight />
            </button>
          ) : (
            <>
              <button type="button" className="btn btn-subtle" onClick={step === 1 ? () => leave(onCancel) : () => setStep((step - 1) as Step)}>
                {step === 1 ? t("create.cancel") : t("create.prev")}
              </button>
              {step < 4 ? (
                <button
                  type="button"
                  className={`btn btn-primary${step === 1 && (missingAgent || missingAck) ? " is-blocked" : ""}`}
                  onClick={() => {
                    if (step === 1 && missingAgent) {
                      setAgentNudge((n) => n + 1);
                      setTimeout(() => {
                        agentRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
                        agentRef.current?.focus({ preventScroll: true });
                      }, 0);
                      return;
                    }
                    if (step === 1 && missingAck) {
                      setAckNudge((n) => n + 1);
                      // After it re-renders (the nudge re-mounts it to replay the shake).
                      setTimeout(() => {
                        ackRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
                        ackRef.current?.querySelector("input")?.focus({ preventScroll: true });
                      }, 0);
                      return;
                    }
                    go((step + 1) as Step);
                  }}
                  aria-disabled={step === 1 && (missingAgent || missingAck) ? true : undefined}
                >
                  {t("create.next")}
                  <ArrowRight />
                </button>
              ) : (
                <button type="button" className="btn btn-primary" onClick={sign} disabled={busy || !network}>
                  {t("create.sign")}
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </section>
  );
}
