import { useState } from "react";

import { useI18n } from "../app/i18n";
import type { MessageKey } from "../i18n";
import { parseAda } from "../lib/format";
import { Ada, CloseButton, Modal, Stamp } from "./ui";

// Deposit and withdraw dialogs (design: e-conexion, section D).

export type FundsAction =
  | { kind: "deposit"; lovelace: bigint }
  | { kind: "withdraw"; lovelace: bigint }
  | { kind: "close" };

export function FundsModal({
  mode,
  walletLovelace,
  agentLovelace,
  onSubmit,
  onClose,
}: {
  mode: "deposit" | "withdraw";
  walletLovelace: bigint | null;
  agentLovelace: bigint;
  onSubmit(action: FundsAction): void;
  onClose(): void;
}) {
  const { t } = useI18n();
  const [amount, setAmount] = useState("");
  const [total, setTotal] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const deposit = mode === "deposit";
  const value = parseAda(amount);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!deposit && total) {
      if (confirmed) onSubmit({ kind: "close" });
      return;
    }
    if (value === null || value <= 0n) return setError("funds.invalid");
    if (deposit && walletLovelace !== null && value > walletLovelace) return setError("create.depositOverBalance");
    if (!deposit && value > agentLovelace) return setError("funds.overBalance");
    if (!deposit && value === agentLovelace) return setError("funds.useTotal");
    setError(null);
    onSubmit({ kind: deposit ? "deposit" : "withdraw", lovelace: value });
  };

  return (
    <Modal labelledBy="funds-title" onClose={onClose} className="modal-shell">
      <form className="dialog-card" onSubmit={submit} noValidate>
        <div className="dialog-card-head">
          <div>
            <h3 className="dialog-card-title" id="funds-title">
              {deposit ? t("funds.depositTitle") : t("funds.withdrawTitle")}
            </h3>
            <p className="dialog-card-sub">{deposit ? t("funds.depositText") : t("funds.withdrawText")}</p>
          </div>
          <CloseButton onClick={onClose} label={t("funds.close")} />
        </div>
        <div className="dialog-card-body">
          <div className="balance-strip">
            <div className="balance-mini">
              <div className="balance-mini-k">{t("funds.walletBalance")}</div>
              <div className="balance-mini-v">{walletLovelace === null ? "—" : <Ada lovelace={walletLovelace} />}</div>
            </div>
            <div className="balance-mini">
              <div className="balance-mini-k">{t("funds.agentBalance")}</div>
              <div className="balance-mini-v">
                <Ada lovelace={agentLovelace} />
              </div>
            </div>
          </div>

          {!deposit ? (
            <div className="segmented-row" role="group" style={{ gridTemplateColumns: "1fr 1fr", marginBottom: 16 }}>
              <button type="button" className="seg-btn" aria-pressed={!total} onClick={() => setTotal(false)}>
                {t("funds.partial")}
              </button>
              <button type="button" className="seg-btn" aria-pressed={total} onClick={() => setTotal(true)}>
                {t("funds.total")}
              </button>
            </div>
          ) : null}

          {!deposit && total ? (
            <>
              <div className="burn-warning" role="alert">
                <div className="burn-warning-head">
                  <p className="burn-warning-title">{t("funds.burnTitle")}</p>
                  <Stamp kind="rechazado">{t("funds.burnStamp")}</Stamp>
                </div>
                <ul className="burn-list">
                  <li>
                    {t("funds.burn1")}{" "}
                    <strong>
                      <Ada lovelace={agentLovelace} />
                    </strong>
                  </li>
                  <li>{t("funds.burn2")}</li>
                  <li>{t("funds.burn3")}</li>
                </ul>
              </div>
              <label className="confirm-check">
                <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
                <span>{t("funds.burnConfirm")}</span>
              </label>
            </>
          ) : (
            <div className="field">
              <label htmlFor="funds-amount">{t("funds.amount")}</label>
              <div className="input-wrap">
                <input
                  id="funds-amount"
                  className={`input tabular ${error ? "is-invalid" : ""}`}
                  inputMode="decimal"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  aria-invalid={error !== null}
                  placeholder="0"
                  autoFocus
                />
                <span className="input-unit">{t("common.ada")}</span>
              </div>
              {error ? <span className="field-error visible">{t(error)}</span> : null}
              {!deposit && value !== null && value > 0n && value < agentLovelace ? (
                <div className="summary-slip" style={{ marginTop: 12 }}>
                  <div className="summary-row">
                    <span>{t("funds.remaining")}</span>
                    <strong>
                      <Ada lovelace={agentLovelace - value} />
                    </strong>
                  </div>
                </div>
              ) : null}
            </div>
          )}

          <div className="rule-callout" style={{ marginTop: 16 }}>
            <span>{t("funds.alwaysAvailable")}</span>
          </div>

          <div className="dialog-actions">
            <button type="button" className="btn btn-subtle btn-sm" onClick={onClose}>
              {t("funds.cancel")}
            </button>
            <button
              type="submit"
              className={`btn btn-sm ${!deposit && total ? "btn-danger-solid" : "btn-primary"}`}
              disabled={!deposit && total && !confirmed}
            >
              {t("funds.sign")}
            </button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
