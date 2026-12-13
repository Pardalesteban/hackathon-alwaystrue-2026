import { useEffect, useState } from "react";

import { useI18n } from "../app/i18n";
import { useSession } from "../app/session";
import { type TxPhase, useTx } from "../app/tx";
import type { MessageKey } from "../i18n";
import { networkName } from "./TopBar";
import { CloseButton, CopyButton, Modal, Stamp, TxLink } from "./ui";

// The four steps of every transaction, as in the e-conexion prototype.

const STEPS = ["building", "signing", "submitted", "confirmed"] as const;
type Step = (typeof STEPS)[number];

/** Which visual step a phase is on (submitting shows as "submitted" in progress). */
function stepIndex(phase: TxPhase): number {
  switch (phase) {
    case "building":
      return 0;
    case "signing":
      return 1;
    case "submitting":
    case "confirming":
      return phase === "submitting" ? 2 : 3;
    case "confirmed":
      return 4;
  }
}

/** After how long in a step the wallet may need a hand (ms). */
const SLOW_MS: Partial<Record<TxPhase, number>> = { building: 10_000, signing: 6_000 };

/** Whether the current phase has lasted longer than it usually does. */
function useSlowPhase(phase: TxPhase | undefined, attempt: unknown, error: unknown): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    const after = phase && !error ? SLOW_MS[phase] : undefined;
    if (after === undefined) return;
    const timer = setTimeout(() => setSlow(true), after);
    return () => clearTimeout(timer);
  }, [phase, attempt, error]);
  return slow;
}

export function TxModal() {
  const { t } = useI18n();
  const { config, connection } = useSession();
  const { current, close, retry, busy, cancel, restart, cancellable } = useTx();
  const [confirmCancel, setConfirmCancel] = useState(false);
  // A new transaction (or none) never starts with the confirmation open.
  const currentRequest = current?.request;
  useEffect(() => setConfirmCancel(false), [currentRequest]);
  const slow = useSlowPhase(current?.phase, `${String(currentRequest?.title)}:${current?.attempt ?? 0}`, current?.error);
  if (!current) return null;
  const { request, phase, error, txHash } = current;
  const active = stepIndex(phase);
  const done = phase === "confirmed";
  const network = networkName(config, t);

  const stepState = (i: number) =>
    error && i === active ? "is-error" : i < active ? "is-done" : i === active ? "is-active" : "";
  const tag = (i: number): MessageKey =>
    error && i === active ? "tx.tag.error" : i < active ? "tx.tag.done" : i === active ? "tx.tag.active" : "tx.tag.waiting";

  return (
    <Modal labelledBy="tx-title" onClose={busy ? () => setConfirmCancel(true) : close} className="modal-shell">
      <article className="tx-card">
        <div className={`tx-top-stripe ${done ? "is-done" : error ? "is-error" : ""}`} />
        <div className="tx-header">
          <div>
            <div className="tx-kicker">{t("tx.kicker", { network })}</div>
            <h2 className="tx-title" id="tx-title">
              {request.title}
            </h2>
            {request.subtitle ? <p className="tx-sub">{request.subtitle}</p> : null}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            {done ? (
              <Stamp kind="aprobado" seal>
                {t("tx.step.confirmed")}
              </Stamp>
            ) : null}
            <CloseButton onClick={busy ? () => setConfirmCancel(true) : close} label={t("tx.close")} />
          </div>
        </div>

        <ol className="stepper" aria-label={request.title}>
          {STEPS.map((step: Step, i) => (
            <li className={`step-item ${stepState(i)}`} key={step} aria-current={i === active ? "step" : undefined}>
              <span className="step-node tabular">{i < active ? "✓" : i + 1}</span>
              <div className="step-content">
                <div className="step-row-head">
                  <span className="step-name">
                    {t((step === "submitted" && error && i === active ? "tx.step.notSubmitted" : `tx.step.${step}`) as MessageKey)}
                  </span>
                  <span className="step-tag">
                    {i === active && !error && !done ? <DotSpinner /> : null}
                    {t(tag(i))}
                  </span>
                </div>
                {i === active || (step === "submitted" && txHash && i <= active) ? (
                  <p className="step-desc">
                    {t(`tx.step.${step}.desc` as MessageKey, { wallet: connection?.wallet.name ?? "" })}
                  </p>
                ) : null}
                {step === "submitted" && txHash && active >= 2 && !(error && active === 2) ? (
                  <div className="step-hash-box">
                    <TxLink hash={txHash} />
                    <CopyButton text={txHash} label={t("tx.copyHash")} />
                  </div>
                ) : null}
                {slow && i === active && (step === "building" || step === "signing") ? (
                  <div className="tx-wallet-hint" role="status">
                    <strong>{t(`tx.slow.${step}.title` as MessageKey, { wallet: connection?.wallet.name ?? "" })}</strong>
                    <p>{t(`tx.slow.${step}.text` as MessageKey, { wallet: connection?.wallet.name ?? "" })}</p>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={restart}>
                      {t(`tx.slow.${step}.again` as MessageKey)}
                    </button>
                  </div>
                ) : null}
                {step === "confirmed" && phase === "confirming" && !error ? (
                  <p className="step-desc">{t("tx.waitingConfirmation")}</p>
                ) : null}
              </div>
            </li>
          ))}
        </ol>

        {error ? (
          <div className="tx-error-panel visible" role="alert">
            <p className="tx-error-title">{t("tx.errorTitle")}</p>
            <p className="tx-error-msg">
              {t(`error.${error.key}` as MessageKey)}
              {phase === "confirming" ? ` ${t("tx.notConfirmedYet")}` : ""}
            </p>
            <details>
              <summary className="tx-error-code">{error.code ?? t("system.detail")}</summary>
              <p className="tx-error-msg mono" style={{ fontSize: 12, marginTop: 8, wordBreak: "break-word" }}>
                {error.detail}
              </p>
            </details>
          </div>
        ) : null}

        {busy && confirmCancel ? (
          <div className="tx-cancel-confirm" role="alertdialog" aria-labelledby="tx-cancel-title">
            <strong id="tx-cancel-title">{t(cancellable ? "tx.cancelTitle" : "tx.hideTitle")}</strong>
            <p>{t(cancellable ? "tx.cancelText" : "tx.hideText")}</p>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => {
                  setConfirmCancel(false);
                  cancel();
                }}
              >
                {t(cancellable ? "tx.cancelYes" : "tx.hideYes")}
              </button>
              <button type="button" className="btn btn-subtle btn-sm" onClick={() => setConfirmCancel(false)}>
                {t("tx.cancelNo")}
              </button>
            </div>
          </div>
        ) : null}

        <div className="voucher-tear" />
        <div className="tx-foot">
          <span style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
            {done ? t("tx.doneFoot", { network }) : error ? t("tx.errorFoot") : t("tx.keepOpen")}
          </span>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
            {error ? (
              <button type="button" className="btn btn-primary btn-sm" onClick={retry}>
                {t("tx.retry")}
              </button>
            ) : null}
            {!busy ? (
              <button type="button" className="btn btn-subtle btn-sm" onClick={close}>
                {t("tx.close")}
              </button>
            ) : !confirmCancel ? (
              <button type="button" className="btn btn-subtle btn-sm" onClick={() => setConfirmCancel(true)}>
                {t(cancellable ? "tx.cancel" : "tx.hide")}
              </button>
            ) : null}
          </div>
        </div>
      </article>
    </Modal>
  );
}

/** A ring of dots turning while a step is in progress (decorative). */
function DotSpinner() {
  return (
    <span className="dot-spinner" aria-hidden="true">
      {Array.from({ length: 8 }, (_, i) => (
        <i key={i} style={{ transform: `rotate(${i * 45}deg)` }} />
      ))}
    </span>
  );
}
