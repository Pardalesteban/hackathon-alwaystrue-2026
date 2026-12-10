import { useI18n } from "../app/i18n";
import { useRemembered } from "../app/remembered";
import { useSession } from "../app/session";
import { ArrowRight, Check, Layers } from "../components/Icons";
import { SettingsNotice, WarnBanner } from "../components/Notices";
import { networkName } from "../components/TopBar";
import { Ada, Stamp } from "../components/ui";
import { shortAddress, shortHash } from "../lib/format";

export function HomeScreen({ onCreate, onOpen, onOpenWallet }: { onCreate(): void; onOpen(): void; onOpenWallet(id: string): void }) {
  const { t } = useI18n();
  const { config, connection, settingsRef, networkIssue } = useSession();
  const { list } = useRemembered();
  const ready = settingsRef !== null;

  return (
    <section aria-labelledby="home-title">
      <SettingsNotice />
      {networkIssue === "otherTestnet" ? (
        <WarnBanner>{t("wrongNet.otherTestnet", { expected: networkName(config, t) })}</WarnBanner>
      ) : null}
      {connection ? (
        <div className="home-connected-bar">
          <div className="home-connected-left">
            <span className="connected-badge-icon" aria-hidden="true">
              <Check />
            </span>
            <div>
              <div className="home-connected-title">{t("home.connectedAs", { wallet: connection.wallet.name })}</div>
              <div className="home-connected-addr" title={connection.address}>
                {shortAddress(connection.address, 20, 8)}
              </div>
            </div>
          </div>
          <div className="home-connected-balance">
            <div className="home-connected-balance-label">{t("wallet.balance")}</div>
            <div className="home-connected-balance-val">
              {connection.lovelace === null ? "—" : <Ada lovelace={connection.lovelace} />}
            </div>
          </div>
        </div>
      ) : null}

      <h1 className="sr-only" id="home-title">
        {t("home.title")}
      </h1>
      <div className="choice-grid">
        <article className="choice-card-dark" aria-labelledby="choice-create-title">
          <div className="choice-card-top">
            <span className="choice-pill-dark">
              <Layers />
              {t("home.createPill")}
            </span>
            <h2 className="choice-title-dark" id="choice-create-title">
              {t("home.createTitle")}
            </h2>
            <p className="choice-desc-dark">{t("home.createText")}</p>
            <div className="mini-steps-preview">
              {(["home.createStep1", "home.createStep2", "home.createStep3", "home.createStep4"] as const).map((k, i) => (
                <div className="mini-step-chip" key={k}>
                  <span className="mini-step-num tabular">{i + 1}</span>
                  <span>{t(k)}</span>
                </div>
              ))}
            </div>
          </div>
          <div className="choice-foot">
            <span className="choice-foot-note">{ready ? t("home.createFoot") : t("home.settingsNeeded")}</span>
            <button type="button" className="btn btn-on-dark-primary" onClick={onCreate} disabled={!ready}>
              {t("home.createButton")}
              <ArrowRight />
            </button>
          </div>
        </article>

        <article className="choice-card-light" aria-labelledby="choice-open-title">
          <div>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, marginBottom: 14 }}>
              <Stamp kind="automatico">{t("home.openStamp")}</Stamp>
              <span className="count-pill tabular">{t("home.rememberedCount", { count: list.length })}</span>
            </div>
            <h2 className="choice-title-light" id="choice-open-title">
              {t("home.openTitle")}
            </h2>
            <p className="choice-desc-light">{t("home.openText")}</p>
            <div className="home-recent-list">
              {list.length === 0 ? (
                <div className="home-recent-empty">{t("home.noRemembered")}</div>
              ) : (
                list.slice(0, 3).map((w) => (
                  <button type="button" className="home-recent-item" key={w.id} onClick={() => onOpenWallet(w.id)} disabled={!ready}>
                    <div>
                      <div className="home-recent-name mono">{shortHash(w.id, 10, 6)}</div>
                      <div className="home-recent-id">
                        {w.agentAddress ? t("open.agentKnown", { address: shortAddress(w.agentAddress, 12, 4) }) : t("open.agentUnknown")}
                      </div>
                    </div>
                    <ArrowRight />
                  </button>
                ))
              )}
            </div>
          </div>
          <div className="choice-foot-light">
            <span style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>{ready ? t("home.openFoot") : t("home.settingsNeeded")}</span>
            <button type="button" className="btn btn-secondary" onClick={onOpen} disabled={!ready}>
              {t("home.openButton")}
              <ArrowRight />
            </button>
          </div>
        </article>
      </div>

      <aside className="bitacora-strip">
        <div>
          <p className="bitacora-quote">{t("home.quote")}</p>
          <p className="bitacora-quote-sub">{t("home.quoteSub")}</p>
        </div>
        <div className="bitacora-facts">
          {([1, 2, 3] as const).map((n) => (
            <div className="bitacora-fact" key={n}>
              <strong>{t(`home.fact${n}Title`)}</strong>
              <span>{t(`home.fact${n}Text`)}</span>
            </div>
          ))}
        </div>
      </aside>
    </section>
  );
}
