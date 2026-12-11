import { MAX_LIST_LEN } from "agent-wallet-sdk";
import { useState } from "react";

import { useI18n } from "../app/i18n";
import type { MessageKey } from "../i18n";
import { shortAddress } from "../lib/format";
import { checkAddress, type PolicyErrors, type PolicyForm, WINDOW_PRESETS } from "../lib/policyForm";
import { Close } from "./Icons";

// The policy form (limits, window, expiry, whitelist, blacklist), shared by
// the create flow and the policy editor.

type Props = {
  form: PolicyForm;
  onChange(form: PolicyForm): void;
  errors: PolicyErrors;
  networkId: number;
  readOnly?: boolean;
};

export function PolicyFields({ form, onChange, errors, networkId, readOnly }: Props) {
  const { t } = useI18n();
  const set = (patch: Partial<PolicyForm>) => onChange({ ...form, ...patch });
  const preset = WINDOW_PRESETS.find((h) => String(h) === form.windowHours.trim());
  const [custom, setCustom] = useState(preset === undefined);
  const err = (code: string | undefined) => (code ? t(`policyError.${code}` as MessageKey) : null);

  return (
    <>
      <article className="card">
        <div className="list-head" style={{ marginBottom: 16 }}>
          <h3>{t("policy.limitsTitle")}</h3>
        </div>
        <fieldset disabled={readOnly} style={{ border: 0, padding: 0, margin: 0 }}>
          <div className="form-grid">
            <AmountField
              id="pf-max-tx"
              label={t("policy.maxPerTx")}
              hint={t("policy.maxPerTxHint")}
              value={form.maxPerTxAda}
              onChange={(v) => set({ maxPerTxAda: v })}
              error={err(errors.maxPerTx)}
            />
            <AmountField
              id="pf-max-window"
              label={t("policy.maxPerWindow")}
              hint={t("policy.maxPerWindowHint")}
              value={form.maxPerWindowAda}
              onChange={(v) => set({ maxPerWindowAda: v })}
              error={err(errors.maxPerWindow)}
            />
            <div className="field">
              <label id="pf-window-label">{t("policy.window")}</label>
              <div className="segmented-row" role="group" aria-labelledby="pf-window-label">
                {WINDOW_PRESETS.map((h) => (
                  <button
                    key={h}
                    type="button"
                    className="seg-btn"
                    aria-pressed={!custom && preset === h}
                    onClick={() => {
                      setCustom(false);
                      set({ windowHours: String(h) });
                    }}
                  >
                    {t(`policy.preset.${h}` as MessageKey)}
                  </button>
                ))}
                <button type="button" className="seg-btn" aria-pressed={custom} onClick={() => setCustom(true)}>
                  {t("policy.windowCustom")}
                </button>
              </div>
              {custom ? (
                <div className="input-wrap" style={{ marginTop: 8 }}>
                  <input
                    className="input tabular"
                    inputMode="decimal"
                    value={form.windowHours}
                    onChange={(e) => set({ windowHours: e.target.value })}
                    aria-label={`${t("policy.window")} (${t("policy.windowHours")})`}
                    aria-invalid={!!errors.windowLength}
                  />
                  <span className="input-unit">{t("policy.windowHours")}</span>
                </div>
              ) : null}
              {errors.windowLength ? (
                <span className="field-error visible">{err(errors.windowLength)}</span>
              ) : (
                <span className="field-hint">{t("policy.windowHint")}</span>
              )}
            </div>
            <div className="field">
              <label htmlFor="pf-until">{t("policy.agentValidUntil")}</label>
              <input
                id="pf-until"
                className="input"
                type="datetime-local"
                value={form.agentValidUntil}
                onChange={(e) => set({ agentValidUntil: e.target.value })}
                aria-invalid={!!errors.agentValidUntil}
              />
              {errors.agentValidUntil ? (
                <span className="field-error visible">{err(errors.agentValidUntil)}</span>
              ) : (
                <span className="field-hint">{t("policy.agentValidUntilHint")}</span>
              )}
            </div>
          </div>
        </fieldset>
      </article>

      <div className="policy-lists-grid">
        <AddressList
          title={t("policy.whitelist")}
          description={t("policy.whitelistDesc")}
          list={form.whitelist}
          onChange={(whitelist) => set({ whitelist })}
          error={errors.whitelist}
          networkId={networkId}
          readOnly={readOnly}
          idPrefix="wl"
        />
        <AddressList
          title={t("policy.blacklist")}
          description={t("policy.blacklistDesc")}
          list={form.blacklist}
          onChange={(blacklist) => set({ blacklist })}
          error={errors.blacklist}
          networkId={networkId}
          readOnly={readOnly}
          idPrefix="bl"
        />
      </div>
    </>
  );
}

function AmountField(props: { id: string; label: string; hint: string; value: string; onChange(v: string): void; error: string | null }) {
  const { t } = useI18n();
  return (
    <div className="field">
      <label htmlFor={props.id}>{props.label}</label>
      <div className="input-wrap">
        <input
          id={props.id}
          className="input tabular"
          inputMode="decimal"
          value={props.value}
          onChange={(e) => props.onChange(e.target.value)}
          aria-invalid={props.error !== null}
          placeholder="0"
        />
        <span className="input-unit">{t("common.ada")}</span>
      </div>
      {props.error ? <span className="field-error visible">{props.error}</span> : <span className="field-hint">{props.hint}</span>}
    </div>
  );
}

function AddressList(props: {
  title: string;
  description: string;
  list: string[];
  onChange(list: string[]): void;
  error: PolicyErrors["whitelist"];
  networkId: number;
  readOnly?: boolean;
  idPrefix: string;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState("");
  const [draftError, setDraftError] = useState<string | null>(null);
  const full = props.list.length >= MAX_LIST_LEN;
  const prefix = props.networkId === 1 ? "addr1" : "addr_test1";

  const add = (e: React.FormEvent) => {
    e.preventDefault();
    const a = draft.trim();
    const code = checkAddress(a, props.networkId) ?? (props.list.includes(a) ? "duplicate" : null);
    if (code) {
      setDraftError(t(`policyError.${code}` as MessageKey));
      return;
    }
    props.onChange([...props.list, a]);
    setDraft("");
    setDraftError(null);
  };

  return (
    <article className="card">
      <div className="list-head">
        <h3>{props.title}</h3>
        <span className={`count-pill tabular ${full ? "at-max" : ""}`}>
          {props.list.length} / {MAX_LIST_LEN}
        </span>
      </div>
      <p className="list-desc">{props.description}</p>
      <div className="addr-list">
        {props.list.length === 0 ? <div className="addr-empty-mini">{t("policy.listEmpty")}</div> : null}
        {props.list.map((address, i) => (
          <div className="addr-row" key={`${address}-${i}`}>
            <div className="addr-row-info">
              <div className="addr-row-code" title={address}>
                {shortAddress(address, 16, 8)}
              </div>
              {props.error && props.error.index === i ? (
                <span className="field-error visible">{t(`policyError.${props.error.code}` as MessageKey)}</span>
              ) : null}
            </div>
            {!props.readOnly ? (
              <button
                type="button"
                className="btn-remove"
                aria-label={`${t("policy.remove")} ${address}`}
                onClick={() => props.onChange(props.list.filter((_, k) => k !== i))}
              >
                <Close size={16} />
              </button>
            ) : null}
          </div>
        ))}
        {props.error && props.error.index === -1 ? (
          <span className="field-error visible">{t(`policyError.${props.error.code}` as MessageKey)}</span>
        ) : null}
      </div>
      {!props.readOnly ? (
        <form className="add-addr-form" style={{ gridTemplateColumns: "1fr auto" }} onSubmit={add} noValidate>
          <input
            id={`${props.idPrefix}-new`}
            className="input mono"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={t("policy.addressPlaceholder", { prefix })}
            aria-label={`${props.title}: ${t("policy.addAddress")}`}
            aria-invalid={draftError !== null}
            disabled={full}
            autoComplete="off"
            spellCheck={false}
          />
          <button type="submit" className="btn btn-secondary btn-sm" disabled={full}>
            {t("policy.addAddress")}
          </button>
          {draftError ? (
            <span className="field-error visible" style={{ gridColumn: "1 / -1" }}>
              {draftError}
            </span>
          ) : null}
        </form>
      ) : null}
    </article>
  );
}
