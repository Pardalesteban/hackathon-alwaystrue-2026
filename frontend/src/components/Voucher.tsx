import type { IntentRecord } from "agent-wallet-sdk";

import { useI18n } from "../app/i18n";
import type { MessageKey } from "../i18n";
import { formatDateTime, shortAddress, shortHash } from "../lib/format";
import type { RequestCause } from "../lib/viewModels";
import { Ada, Stamp, TxLink } from "./ui";

// An agent request as an ivory voucher with a perforated stub (design: d-mixto).

type Props = {
  intent: IntentRecord;
  cause?: RequestCause;
  canApprove?: boolean;
  /** Owner actions; absent for read-only viewers and settled requests. */
  onApprove?(): void;
  onReject?(): void;
  disabled?: boolean;
};

export function Voucher({ intent, cause, canApprove = true, onApprove, onReject, disabled }: Props) {
  const { t, locale } = useI18n();
  const pending = intent.status === "pending";
  const time = intent.blockTime || intent.createdAt;
  const resolvedClass = intent.status === "approved" ? "resolved-approve" : intent.status === "rejected" ? "resolved-reject" : "";

  return (
    <article className={`voucher ${resolvedClass}`}>
      <div className="voucher-head">
        <div style={{ minWidth: 0 }}>
          <div className="voucher-meta-top">
            <span className="voucher-serial" title={intent.id}>
              {shortHash(intent.id, 8, 4)}
            </span>
            {pending && cause ? <span className="voucher-reason-tag">{t(`cause.${cause}` as MessageKey)}</span> : null}
          </div>
          <h3 className="voucher-dest-name mono" title={intent.to}>
            {shortAddress(intent.to, 18, 8)}
          </h3>
          <div className="voucher-dest-addr">{time ? formatDateTime(time, locale) : t("activity.unknownTime")}</div>
        </div>
        <div className="voucher-amount-block">
          <div className="voucher-amount">
            <Ada lovelace={intent.amount} unit={false} />
            <span> {t("common.ada")}</span>
          </div>
          <div className="voucher-window-note">{t("requests.windowNote")}</div>
        </div>
      </div>

      <div className="voucher-motivo">
        <div className="voucher-motivo-label">
          <span>{t("requests.reasonLabel")}</span>
          <span className="mono">CIP-20 · 674</span>
        </div>
        <p className="voucher-motivo-text">“{intent.reason}”</p>
      </div>

      <div className="voucher-tear" />

      <div className="voucher-foot">
        {pending ? (
          <>
            <span className="voucher-date">
              {canApprove ? t("requests.requiresSignature") : t("requests.cannotApprove", { cause: cause ? t(`cause.${cause}` as MessageKey) : "" })}
            </span>
            {onApprove && onReject ? (
              <div className="voucher-actions">
                <button type="button" className="btn btn-reject btn-sm" onClick={onReject} disabled={disabled}>
                  {t("requests.reject")}
                </button>
                <button type="button" className="btn btn-approve btn-sm" onClick={onApprove} disabled={disabled || !canApprove}>
                  {t("requests.approve")}
                </button>
              </div>
            ) : null}
          </>
        ) : (
          <div className="voucher-resolved-bar">
            <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
              <Stamp kind={intent.status === "approved" ? "aprobado" : "rechazado"}>
                {intent.status === "approved" ? t("stamp.approved") : t("stamp.rejected")}
              </Stamp>
              <span className="voucher-date">
                {intent.status === "approved" ? t("requests.approvedNote") : t("requests.rejectedNote")}
              </span>
            </div>
            {intent.resolvedBy ? <TxLink hash={intent.resolvedBy} /> : null}
          </div>
        )}
      </div>
    </article>
  );
}
