import { useI18n } from "../app/i18n";
import { useSession } from "../app/session";
import type { MessageKey } from "../i18n";
import { Alert } from "./Icons";
import { Cli, Stamp } from "./ui";

/** Blocking: the blueprint (on-chain build) is missing (AGENTS.md golden rule 2). */
export function BlueprintMissing() {
  const { t } = useI18n();
  return (
    <div className="sys-blocking-card" role="alert">
      <div className="sys-blocking-stripe" />
      <div className="sys-blocking-body">
        <Stamp kind="rechazado">blueprint/plutus.json</Stamp>
        <h1 className="sys-title">{t("system.blueprintTitle")}</h1>
        <p className="sys-desc">{t("system.blueprintText")}</p>
        <Cli commands={[t("system.blueprintCmd")]} title="Terminal" note={t("system.blueprintNote")} />
      </div>
    </div>
  );
}

/** Blocking: VITE_CARDANO_NETWORK is not a network this app knows. */
export function ConfigError({ value }: { value: string }) {
  const { t } = useI18n();
  return (
    <div className="sys-blocking-card" role="alert">
      <div className="sys-blocking-stripe" />
      <div className="sys-blocking-body">
        <h1 className="sys-title">{t("system.configTitle")}</h1>
        <p className="sys-desc">{t("system.configText", { value })}</p>
      </div>
    </div>
  );
}

/** Non-blocking: the protocol Settings is not configured (or malformed). */
export function SettingsNotice() {
  const { t } = useI18n();
  const { config } = useSession();
  if (!config.settingsIssue) return null;
  const [title, text]: [MessageKey, MessageKey] =
    config.settingsIssue === "missing"
      ? ["system.settingsMissingTitle", "system.settingsMissingText"]
      : ["system.settingsInvalidTitle", "system.settingsInvalidText"];
  return (
    <section className="nonblocking-banner" role="status">
      <div className="nonblocking-top">
        <div>
          <Stamp kind="pendiente">Settings</Stamp>
          <h2 className="nonblocking-title">{t(title)}</h2>
          <p className="nonblocking-text">{t(text)}</p>
        </div>
      </div>
      <Cli
        commands={
          config.settingsIssue === "missing"
            ? [t("system.settingsCmd1"), t("system.settingsCmd2")]
            : [t("system.settingsCmd2")]
        }
        title="Terminal"
      />
    </section>
  );
}

/** A warning strip (amber), e.g. the wallet looks like it is on another testnet. */
export function WarnBanner({ children }: { children: React.ReactNode }) {
  return (
    <div className="paused-banner visible" role="status">
      <div className="paused-banner-copy">
        <Alert size={20} />
        <span>{children}</span>
      </div>
    </div>
  );
}
