import { useI18n } from "../app/i18n";
import { useSession } from "../app/session";
import type { MessageKey } from "../i18n";
import type { AppConfig } from "../lib/config";
import { shortAddress } from "../lib/format";
import { Doc, Grid, Pulse, Shield, ShieldCheck } from "./Icons";
import { McpHelpButton } from "./McpHelp";

export type Tab = "panel" | "requests" | "activity" | "policy";

export function networkName(config: AppConfig, t: (k: MessageKey) => string): string {
  return config.devnet ? t("network.devnet") : t(`network.${config.network}` as MessageKey);
}

const TABS: { tab: Tab; key: MessageKey }[] = [
  { tab: "panel", key: "nav.panel" },
  { tab: "requests", key: "nav.requests" },
  { tab: "activity", key: "nav.activity" },
  { tab: "policy", key: "nav.policy" },
];

type NavProps = {
  tab: Tab | null;
  onTab(tab: Tab): void;
  pending: number | null;
};

export function TopBar({ nav, onHome }: { nav: NavProps | null; onHome(): void }) {
  const { t, lang, setLang } = useI18n();
  const { config, connection, disconnect } = useSession();
  return (
    <header className="topbar">
      <div className="topbar-inner">
        <button type="button" className="brand-lockup" onClick={onHome} aria-label={t("nav.brandHome")}>
          <span className="brand-mark" aria-hidden="true">
            <ShieldCheck />
          </span>
          <span className="brand-text">
            <span className="brand-name">{t("app.name")}</span>
            <span className="brand-net">{networkName(config, t)}</span>
          </span>
        </button>

        {nav ? (
          <nav className="desktop-nav" aria-label={t("nav.main")}>
            {TABS.map(({ tab, key }) => (
              <button
                key={tab}
                type="button"
                className="nav-btn"
                aria-current={nav.tab === tab ? "page" : undefined}
                onClick={() => nav.onTab(tab)}
              >
                {t(key)}
                {tab === "requests" && nav.pending !== null ? (
                  <span className={`nav-badge tabular ${nav.pending === 0 ? "empty" : ""}`}>{nav.pending}</span>
                ) : null}
              </button>
            ))}
          </nav>
        ) : null}

        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <McpHelpButton />
          <button
            type="button"
            className="btn-ghost-sm"
            onClick={() => setLang(lang === "es" ? "en" : "es")}
            aria-label={t("lang.toggleLabel")}
          >
            {lang === "es" ? "EN" : "ES"}
          </button>
          {connection ? (
            <div className="wallet-pill">
              <span className="wallet-pill-id">
                <span className="wallet-dot" aria-hidden="true" />
                <span>{connection.wallet.name}</span>
                <span className="mono wallet-pill-addr" title={connection.address}>
                  {shortAddress(connection.address, 12, 4)}
                </span>
              </span>
              <button type="button" className="btn-ghost-sm" onClick={disconnect}>
                {t("wallet.disconnect")}
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </header>
  );
}

const TAB_ICONS: Record<Tab, () => React.ReactElement> = {
  panel: () => <Grid />,
  requests: () => <Doc size={20} />,
  activity: () => <Pulse />,
  policy: () => <Shield size={20} />,
};

export function BottomNav({ nav }: { nav: NavProps }) {
  const { t } = useI18n();
  return (
    <nav className="bottom-nav" aria-label={t("nav.mobile")}>
      <div className="bottom-nav-grid">
        {TABS.map(({ tab, key }) => (
          <button
            key={tab}
            type="button"
            className="bnav-btn"
            aria-current={nav.tab === tab ? "page" : undefined}
            onClick={() => nav.onTab(tab)}
          >
            {tab === "requests" && nav.pending ? <span className="bnav-badge tabular">{nav.pending}</span> : null}
            {TAB_ICONS[tab]()}
            <span>{t(key)}</span>
          </button>
        ))}
      </div>
    </nav>
  );
}
