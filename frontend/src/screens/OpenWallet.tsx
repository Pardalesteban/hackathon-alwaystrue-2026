import { useState } from "react";

import { useI18n } from "../app/i18n";
import { useRemembered } from "../app/remembered";
import { useSession } from "../app/session";
import { Search } from "../components/Icons";
import { Stamp } from "../components/ui";
import type { MessageKey } from "../i18n";
import { discoverWallets } from "../lib/discovery";
import { describeError } from "../lib/errors";
import { shortAddress } from "../lib/format";
import { parseAgentAddress } from "../lib/policyForm";
import { formatOutRef, parseOutRef } from "../lib/walletId";

const DISCOVER_LIMIT = 20;

export function OpenWallet({ onOpenWallet, onBack }: { onOpenWallet(id: string): void; onBack(): void }) {
  const { t } = useI18n();
  const { history, connection, settingsRef, networkId, blueprint, config } = useSession();
  const { list, add, remove } = useRemembered();
  const [id, setId] = useState("");
  const [agent, setAgent] = useState("");
  const [idError, setIdError] = useState(false);
  const [agentError, setAgentError] = useState<MessageKey | null>(null);
  const [discover, setDiscover] = useState<{ state: "idle" | "busy" | "done" | "error"; found?: number; error?: string }>({
    state: "idle",
  });
  const prefix = networkId === 1 ? "addr1" : "addr_test1";

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const ref = parseOutRef(id);
    setIdError(ref === null);
    let agentAddress: string | undefined;
    if (agent.trim()) {
      const parsed = parseAgentAddress(agent, networkId);
      if (!parsed.ok) {
        setAgentError(`policyError.${parsed.code}`);
        return;
      }
      agentAddress = parsed.address;
    }
    setAgentError(null);
    if (!ref) return;
    const walletId = formatOutRef(ref);
    add(walletId, agentAddress);
    onOpenWallet(walletId);
  };

  const runDiscovery = async () => {
    if (!connection || !settingsRef || !blueprint) return;
    setDiscover({ state: "busy" });
    try {
      const seeds = await discoverWallets(history, connection.address, settingsRef, networkId, blueprint, DISCOVER_LIMIT);
      for (const seed of seeds) add(formatOutRef(seed));
      setDiscover({ state: "done", found: seeds.length });
    } catch (error) {
      setDiscover({ state: "error", error: t(`error.${describeError(error).key}` as MessageKey) });
    }
  };

  return (
    <section aria-labelledby="open-title">
      <div className="page-head">
        <div>
          <h1 className="page-title" id="open-title">
            {t("open.title")}
          </h1>
          <p className="page-sub">{t("open.subtitle")}</p>
        </div>
        <button type="button" className="btn btn-sm btn-subtle" onClick={onBack}>
          {t("nav.back")}
        </button>
      </div>

      <div className="open-layout">
        <form className="card" onSubmit={submit} noValidate>
          <div className="field" style={{ marginBottom: 14 }}>
            <label htmlFor="open-id">{t("open.idLabel")}</label>
            <div className="seed-input-row">
              <input
                id="open-id"
                className="input mono"
                value={id}
                onChange={(e) => setId(e.target.value)}
                placeholder={t("open.idPlaceholder")}
                aria-invalid={idError}
                aria-describedby="open-id-error"
                autoComplete="off"
                spellCheck={false}
              />
              <button type="submit" className="btn btn-primary">
                {t("open.submit")}
              </button>
            </div>
            <span id="open-id-error" className={`field-error ${idError ? "visible" : ""}`}>
              {t("open.idInvalid")}
            </span>
          </div>
          <div className="field">
            <label htmlFor="open-agent">{t("open.agentLabel")}</label>
            <input
              id="open-agent"
              className="input mono"
              value={agent}
              onChange={(e) => setAgent(e.target.value)}
              placeholder={t("policy.addressPlaceholder", { prefix })}
              aria-invalid={agentError !== null}
              autoComplete="off"
              spellCheck={false}
            />
            {agentError ? <span className="field-error visible">{t(agentError)}</span> : <span className="field-hint">{t("open.agentHint")}</span>}
          </div>
        </form>

        <div className="card">
          <div className="list-head">
            <h3>
              <Search /> {t("open.discoverTitle")}
            </h3>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void runDiscovery()} disabled={discover.state === "busy" || !connection}>
              {discover.state === "busy" ? t("open.discovering") : t("open.discoverButton")}
            </button>
          </div>
          <p className="list-desc" style={{ marginBottom: 0 }}>
            {t("open.discoverText", { count: DISCOVER_LIMIT })}
          </p>
          {discover.state === "done" ? (
            <p className="field-hint" role="status" style={{ marginTop: 10 }}>
              {discover.found ? t("open.discoverFound", { count: discover.found }) : t("open.discoverNone", { count: DISCOVER_LIMIT })}
            </p>
          ) : null}
          {discover.state === "error" ? (
            <p className="field-error visible" role="alert" style={{ marginTop: 10 }}>
              {discover.error}
            </p>
          ) : null}
        </div>

        <section aria-labelledby="remembered-title">
          <div className="remembered-head">
            <h2 className="remembered-title" id="remembered-title">
              {t("open.rememberedTitle")}
              <span className="count-pill tabular">{list.length}</span>
            </h2>
          </div>
          {list.length === 0 ? (
            <div className="empty-state">
              <h3>{t("open.emptyTitle")}</h3>
              <p>{t("open.emptyText")}</p>
            </div>
          ) : (
            <div className="remembered-list">
              {list.map((w) => (
                <article className="wallet-row-card" key={w.id}>
                  <div style={{ minWidth: 0 }}>
                    <div className="wallet-row-top">
                      <Stamp kind="automatico">{config.network.toUpperCase()}</Stamp>
                    </div>
                    <div className="wallet-row-seed" title={w.id}>
                      <span>{w.id}</span>
                    </div>
                    <div className="wallet-row-meta">
                      <span>{w.agentAddress ? t("open.agentKnown", { address: shortAddress(w.agentAddress, 14, 6) }) : t("open.agentUnknown")}</span>
                    </div>
                  </div>
                  <div className="wallet-row-actions">
                    <button type="button" className="btn btn-subtle btn-sm" onClick={() => remove(w.id)}>
                      {t("open.remove")}
                    </button>
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => onOpenWallet(w.id)}>
                      {t("open.openOne")}
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      </div>
    </section>
  );
}
