import { useI18n } from "../app/i18n";
import { useSession } from "../app/session";
import { Check, Doc, PauseBars, ShieldCheck, WalletIcon } from "../components/Icons";
import { networkName } from "../components/TopBar";
import { Spinner } from "../components/ui";
import type { MessageKey } from "../i18n";

const LACE_URL = "https://www.lace.io/";

export function ConnectScreen() {
  const { t } = useI18n();
  const { config, wallets, connect, connecting, connectError, rescanWallets } = useSession();
  const network = networkName(config, t);

  return (
    <section aria-labelledby="connect-heading">
      <div className="connect-wrap">
        <div className="connect-card">
          <div className="eyebrow">
            <Check size={14} />
            {t("connect.eyebrow", { network })}
          </div>
          <h1 className="connect-title" id="connect-heading">
            {t("connect.title1")}
            <br />
            {t("connect.title2")}
          </h1>
          <p className="connect-subtitle">{t("connect.subtitle")}</p>

          {connecting ? (
            <div className="connecting-box" role="status" aria-live="polite">
              <span className="spinner-ring" aria-hidden="true" />
              <div>
                <strong>{t("connect.connecting", { wallet: connecting.name })}</strong>
                <div className="field-hint">{t("connect.connectingHint")}</div>
              </div>
            </div>
          ) : wallets === null ? (
            <div style={{ marginBottom: 20 }}>
              <div className="skel-status" role="status">
                <Spinner />
                {t("connect.searching")}
              </div>
            </div>
          ) : wallets.length === 0 ? (
            <div className="aside-voucher is-warn" style={{ marginBottom: 20 }}>
              <h2 className="section-title-sm" style={{ marginBottom: 8 }}>
                {t("connect.noneTitle")}
              </h2>
              <p className="connect-note" style={{ fontSize: 14, marginBottom: 16 }}>
                {t("connect.noneText", { network })}
              </p>
              <div className="connect-cta-row" style={{ marginBottom: 0 }}>
                <a className="btn btn-primary btn-sm" href={LACE_URL} target="_blank" rel="noreferrer noopener">
                  {t("connect.installLace")}
                </a>
                <button type="button" className="btn btn-secondary btn-sm" onClick={rescanWallets}>
                  {t("connect.reload")}
                </button>
              </div>
            </div>
          ) : (
            <>
              <h2 className="card-label">{t("connect.walletsTitle")}</h2>
              <div className="wallet-list" role="list">
                {wallets.map((w) => (
                  <div className={`wallet-row ${w.key === "lace" ? "is-primary" : ""}`} role="listitem" key={w.key}>
                    <div className="wallet-row-left">
                      <div className="wallet-icon" aria-hidden="true">
                        {w.icon ? <img src={w.icon} alt="" width={28} height={28} /> : <WalletIcon />}
                      </div>
                      <div className="wallet-meta">
                        <div className="wallet-name-row">
                          <span className="wallet-name">{w.name}</span>
                          {w.key === "lace" ? <span className="wallet-tag">{t("connect.recommended")}</span> : null}
                        </div>
                        <div className="wallet-sub">
                          <span className="detected-dot" aria-hidden="true" />
                          <span>{t("connect.installed", { version: w.apiVersion ? `v${w.apiVersion}` : "" })}</span>
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      className={`btn btn-sm ${w.key === "lace" ? "btn-primary" : "btn-secondary"}`}
                      onClick={() => void connect(w)}
                    >
                      {t("connect.connectTo", { wallet: w.name })}
                    </button>
                  </div>
                ))}
              </div>
            </>
          )}

          {connectError ? (
            <div className="tx-error-panel visible" role="alert" style={{ margin: "0 0 20px" }}>
              <p className="tx-error-title">{t("connect.error")}</p>
              <p className="tx-error-msg">{t(`error.${connectError.key}` as MessageKey)}</p>
            </div>
          ) : null}

          <span className="connect-note">{t("connect.cip30Note", { network })}</span>

          <div className="connect-pillars" style={{ marginTop: 20 }}>
            <Pillar icon={<Check />} title={t("connect.pillar1Title")} text={t("connect.pillar1Text")} />
            <Pillar icon={<Doc />} title={t("connect.pillar2Title")} text={t("connect.pillar2Text")} />
            <Pillar icon={<PauseBars />} title={t("connect.pillar3Title")} text={t("connect.pillar3Text")} />
          </div>
        </div>

        <aside className="aside-voucher" aria-labelledby="how-title">
          <div className="aside-head">
            <span id="how-title">{t("connect.asideTitle").toUpperCase()}</span>
            <ShieldCheck size={16} />
          </div>
          <p className="specimen-quote">{t("app.tagline")}</p>
          <div className="aside-list">
            {(["connect.aside1", "connect.aside2", "connect.aside3"] as const).map((k) => (
              <div className="aside-list-item" key={k}>
                <Check size={14} />
                <span>{t(k)}</span>
              </div>
            ))}
          </div>
        </aside>
      </div>
    </section>
  );
}

function Pillar({ icon, title, text }: { icon: React.ReactNode; title: string; text: string }) {
  return (
    <div className="pillar">
      <div className="pillar-icon" aria-hidden="true">
        {icon}
      </div>
      <div>
        <strong>{title}</strong>
        <span>{text}</span>
      </div>
    </div>
  );
}

export function WrongNetworkScreen() {
  const { t } = useI18n();
  const { config, networkIssue, connection, disconnect, connect } = useSession();
  const expected = networkName(config, t);
  const actual = networkIssue === "mainnet" ? t("wrongNet.mainnet") : t("wrongNet.testnet");
  return (
    <div className="sys-blocking-card" role="alert">
      <div className="sys-blocking-stripe" />
      <div className="sys-blocking-body">
        <h1 className="sys-title">{t("wrongNet.title")}</h1>
        <p className="sys-desc">{t("wrongNet.text", { expected, actual })}</p>
        <div className="net-compare">
          <div className="net-side">
            <div className="net-side-k">{t("wrongNet.actual")}</div>
            <div className="net-side-v is-wrong">{actual}</div>
          </div>
          <div className="net-vs">≠</div>
          <div className="net-side">
            <div className="net-side-k">{t("wrongNet.expected")}</div>
            <div className="net-side-v is-right">{expected}</div>
          </div>
        </div>
        <ol className="guide-steps">
          {(["wrongNet.step1", "wrongNet.step2", "wrongNet.step3"] as const).map((k, i) => (
            <li className="guide-step" key={k}>
              <span className="guide-num">{i + 1}</span>
              <span>{t(k, { expected })}</span>
            </li>
          ))}
        </ol>
        <div className="sys-actions">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              const wallet = connection?.wallet;
              disconnect();
              if (wallet) void connect(wallet);
            }}
          >
            {t("wrongNet.retry")}
          </button>
          <button type="button" className="btn btn-subtle" onClick={disconnect}>
            {t("wallet.disconnect")}
          </button>
        </div>
      </div>
    </div>
  );
}
