import type { IntentRecord, WalletPolicy, WalletState } from "agent-wallet-sdk";
import { useCallback, useEffect, useMemo, useState } from "react";

import { useI18n } from "../app/i18n";
import { useLiveRefresh } from "../app/live";
import { useRemembered } from "../app/remembered";
import { useSession } from "../app/session";
import { type BuiltTx, useTx } from "../app/tx";
import { useWalletData, type WalletData } from "../app/useWalletData";
import { FundsModal, type FundsAction } from "../components/FundsModal";
import { ArrowDown, ArrowUp, Info, Layers, PauseCircle, Refresh } from "../components/Icons";
import { SettingsNotice, WarnBanner } from "../components/Notices";
import { PolicyFields } from "../components/PolicyFields";
import { BottomNav, networkName, type Tab, TopBar } from "../components/TopBar";
import { Ada, CopyButton, CopyChip, ErrorCard, Loading, Stamp, type StampKind, TxLink } from "../components/ui";
import { Voucher } from "../components/Voucher";
import type { MessageKey } from "../i18n";
import { formatAda, formatDate, formatDateTime, formatDuration, shortAddress, shortHash } from "../lib/format";
import { addressUrl } from "../lib/links";
import { routeHash } from "../lib/route";
import { formatOutRef } from "../lib/walletId";
import {
  checkAgentField,
  formToPolicy,
  isPolicyFormDirty,
  policyChanges,
  policyToForm,
  type PolicyErrors,
  type PolicyForm,
} from "../lib/policyForm";
import {
  type ActivityKind,
  activityItems,
  pendingRequests,
  settledRequests,
  windowView,
} from "../lib/viewModels";

// One Agent Wallet: overview, the agent's requests, activity and policy.

export function WalletScreen({
  id,
  tab,
  onTab,
  onHome,
}: {
  id: string;
  tab: Tab;
  onTab(tab: Tab): void;
  onHome(): void;
}) {
  const { t } = useI18n();
  const data = useWalletData(id);
  const { state, protocolPaused, intents } = data;
  const now = Date.now();
  const pending = useMemo(
    () =>
      state.status === "ready" && intents.status === "ready"
        ? pendingRequests(state.state, intents.data, now, protocolPaused === true)
        : [],
    // `now` changes every render; the list only needs the data.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state, intents, protocolPaused],
  );
  const nav = state.status === "ready" ? { tab, onTab, pending: intents.status === "ready" ? pending.length : null } : null;

  return (
    <>
      <TopBar nav={nav} onHome={onHome} />
      <main className="app-shell">
        <WalletBody data={data} id={id} tab={tab} onTab={onTab} onHome={onHome} pending={pending} />
        <p className="sr-only" aria-live="polite">
          {state.status === "loading" ? t("system.loadingWallet") : ""}
        </p>
      </main>
      {nav ? <BottomNav nav={nav} /> : null}
    </>
  );
}

function WalletBody({
  data,
  id,
  tab,
  onTab,
  onHome,
  pending,
}: {
  data: WalletData;
  id: string;
  tab: Tab;
  onTab(tab: Tab): void;
  onHome(): void;
  pending: ReturnType<typeof pendingRequests>;
}) {
  const { t } = useI18n();
  const { config, networkIssue } = useSession();
  const { remove } = useRemembered();
  const { state, deployment } = data;

  if (state.status === "loading") {
    return (
      <div aria-busy="true">
        <Loading label={t("system.loadingWallet")} />
        <div className="panel-grid">
          <div className="balance-card" style={{ minHeight: 220 }}>
            <div className="skel-on-dark" style={{ height: 18, width: "40%", marginBottom: 22 }} />
            <div className="skel-on-dark" style={{ height: 46, width: "65%" }} />
          </div>
          <div className="card">
            <div className="skel" style={{ height: 16, width: "50%", marginBottom: 16 }} />
            <div className="skel" style={{ height: 30, width: "70%", marginBottom: 12 }} />
            <div className="skel" style={{ height: 11, width: "100%" }} />
          </div>
        </div>
      </div>
    );
  }
  if (state.status === "error") {
    return (
      <ErrorCard
        titleKey="system.networkErrorTitle"
        textKey="system.networkErrorText"
        vars={{ provider: config.provider.kind }}
        detail={`${t(`error.${state.error.key}` as MessageKey)}\n${state.error.detail}`}
        onRetry={() => void data.reload()}
      />
    );
  }
  if (state.status === "notFound" || state.status === "closed") {
    const closed = state.status === "closed";
    const url = deployment ? addressUrl({ network: config.network, devnet: config.devnet }, deployment.address) : null;
    return (
      <article className="voucher accent-closed closed-cert">
        <div className="closed-head">
          <div>
            <h1 className="page-title">{closed ? t("system.closedTitle") : t("system.notFoundTitle")}</h1>
            <p className="page-sub">
              {closed ? t("system.closedText") : t("system.notFoundText", { address: deployment ? shortAddress(deployment.address) : "" })}
            </p>
          </div>
          {closed ? (
            <Stamp kind="bloqueado" seal>
              {t("system.closedStamp")}
            </Stamp>
          ) : null}
        </div>
        <div className="closed-body">
          <div className="diag-table">
            <div className="diag-row">
              <span className="diag-k">Id</span>
              <span className="diag-v mono">{id}</span>
            </div>
            {deployment ? (
              <div className="diag-row">
                <span className="diag-k">{t("system.closedAddress")}</span>
                <span className="diag-v mono">
                  {url ? (
                    <a href={url} target="_blank" rel="noreferrer noopener">
                      {shortAddress(deployment.address)} ↗
                    </a>
                  ) : (
                    shortAddress(deployment.address)
                  )}
                </span>
              </div>
            ) : null}
            <div className="diag-row">
              <span className="diag-k">{t("system.network")}</span>
              <span className="diag-v">{networkName(config, t)}</span>
            </div>
          </div>
        </div>
        <div className="voucher-tear" />
        <div className="closed-foot">
          <button
            type="button"
            className="btn btn-subtle btn-sm"
            onClick={() => {
              remove(id);
              onHome();
            }}
          >
            {t("system.closedForget")}
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={onHome}>
            {t("nav.home")}
          </button>
        </div>
      </article>
    );
  }

  const ws = state.state;
  return (
    <>
      <SettingsNotice />
      {networkIssue === "otherTestnet" ? (
        <WarnBanner>{t("wrongNet.otherTestnet", { expected: networkName(config, t) })}</WarnBanner>
      ) : null}
      {data.protocolPaused === null && config.settings ? (
        <WarnBanner>{t("system.settingsNotFound", { network: networkName(config, t) })}</WarnBanner>
      ) : null}
      {!data.isOwner ? (
        <div className="rule-callout" style={{ marginBottom: 20 }} role="note">
          <Info />
          <span>{t("panel.readOnly")}</span>
        </div>
      ) : null}
      {tab === "panel" ? <PanelTab data={data} ws={ws} pending={pending} onTab={onTab} /> : null}
      {tab === "requests" ? <RequestsTab data={data} ws={ws} pending={pending} /> : null}
      {tab === "activity" ? <ActivityTab data={data} /> : null}
      {tab === "policy" ? <PolicyTab data={data} ws={ws} /> : null}
    </>
  );
}

// ---------------------------------------------------------------------------
// Owner transactions on this wallet

function useWalletTx(data: WalletData) {
  const { run, busy } = useTx();
  const { refreshWallet } = useSession();
  const address = data.deployment?.address;
  const send = (
    title: string,
    subtitle: string | undefined,
    build: () => Promise<BuiltTx>,
    confirmed?: () => void,
  ) =>
    run({
      title,
      subtitle,
      build,
      // Wait for the new state UTxO, unless the tx closed the wallet or does not touch it.
      waitAddress: (built) => (built.outputs.some((o) => o.label === "state") ? address : undefined),
      onConfirmed: () => {
        confirmed?.();
        void data.reload();
        void refreshWallet();
      },
    });
  return { send, busy };
}

// ---------------------------------------------------------------------------
// Agent fees: the agent pays the fee and collateral of its transactions from
// its own address (a script transaction's collateral cannot come from the
// script), so the owner can move some ADA there from the Agent Wallet.

/** What the agent should keep for fees and collateral. */
const AGENT_FEES_LOW = 2_000_000n;
/** What one "load fees" moves from the Agent Wallet to the agent. */
const AGENT_FEES_TOPUP = 5_000_000n;
/** Minimum ADA the state UTxO keeps after a top-up (min-UTxO margin). */
const STATE_MIN_AFTER = 2_000_000n;

function useAgentFeeBalance(agentAddress: string | undefined): { lovelace: bigint | null; reload(): Promise<void> } {
  const { provider } = useSession();
  const [lovelace, setLovelace] = useState<bigint | null>(null);
  const reload = useCallback(async () => {
    if (!agentAddress) return;
    try {
      const utxos = await provider.fetchAddressUTxOs(agentAddress);
      setLovelace(
        utxos.reduce((sum, u) => sum + BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0"), 0n),
      );
    } catch {
      // kept as shown; the next refresh tries again
    }
  }, [agentAddress, provider]);
  useEffect(() => {
    setLovelace(null);
    void reload();
  }, [reload]);
  useLiveRefresh(reload, agentAddress !== undefined);
  return { lovelace, reload };
}

function AgentFeesCard({
  data,
  ws,
  send,
  busy,
}: {
  data: WalletData;
  ws: WalletState;
  send: ReturnType<typeof useWalletTx>["send"];
  busy: boolean;
}) {
  const { t, locale } = useI18n();
  const agentAddress = data.agentAddress;
  const fees = useAgentFeeBalance(agentAddress);
  if (!agentAddress) return null;
  const low = fees.lovelace !== null && fees.lovelace < AGENT_FEES_LOW;
  const canTopUp = data.isOwner && ws.lovelace >= AGENT_FEES_TOPUP + STATE_MIN_AFTER;
  const topUp = () =>
    send(
      t("fees.tx"),
      t("fees.txSub", { amount: formatAda(AGENT_FEES_TOPUP, locale) }),
      () => data.wallet!.withdraw(AGENT_FEES_TOPUP, { to: agentAddress }),
      () => void fees.reload(),
    );
  return (
    <article className={`card agent-fees-card${low ? " is-low" : ""}`} aria-label={t("fees.title")}>
      <h2 className="card-label">
        <span>{t("fees.title")}</span>
      </h2>
      <div className="agent-fees-addr">
        <span className="mono" title={agentAddress}>
          {shortAddress(agentAddress, 12, 6)}
        </span>
        <CopyButton text={agentAddress} />
      </div>
      <div className="agent-fees-amount tabular">
        {fees.lovelace === null ? "—" : formatAda(fees.lovelace, locale)} <span>{t("common.ada")}</span>
      </div>
      <p className="agent-fees-text">{low ? t("fees.low") : t("fees.text")}</p>
      {data.isOwner ? (
        <button type="button" className={`btn btn-sm ${low ? "btn-primary" : "btn-secondary"}`} onClick={topUp} disabled={busy || !canTopUp}>
          {t("fees.load", { amount: formatAda(AGENT_FEES_TOPUP, locale) })}
        </button>
      ) : null}
    </article>
  );
}

// ---------------------------------------------------------------------------
// Overview

function PanelTab({
  data,
  ws,
  pending,
  onTab,
}: {
  data: WalletData;
  ws: WalletState;
  pending: ReturnType<typeof pendingRequests>;
  onTab(tab: Tab): void;
}) {
  const { t, locale } = useI18n();
  const { connection } = useSession();
  const { send, busy } = useWalletTx(data);
  const [funds, setFunds] = useState<"deposit" | "withdraw" | null>(null);
  const now = Date.now();
  const win = windowView(ws, now);
  const expired = now >= ws.agentValidUntil;
  const wallet = data.wallet!;

  const togglePause = () =>
    send(ws.paused ? t("panel.txResume") : t("panel.txPause"), undefined, () => (ws.paused ? wallet.unpause() : wallet.pause()));

  const onFunds = (action: FundsAction) => {
    setFunds(null);
    if (action.kind === "deposit") {
      send(t("funds.txDeposit"), `${formatAda(action.lovelace, locale)} ADA`, () => wallet.deposit(action.lovelace));
    } else if (action.kind === "withdraw") {
      send(t("funds.txWithdraw"), `${formatAda(action.lovelace, locale)} ADA`, () => wallet.withdraw(action.lovelace));
    } else {
      send(t("funds.txClose"), `${formatAda(ws.lovelace, locale)} ADA`, () => wallet.withdraw("all"));
    }
  };

  return (
    <section aria-labelledby="panel-heading">
      {ws.paused ? (
        <div className="paused-banner visible" role="status">
          <div className="paused-banner-copy">
            <PauseCircle />
            <span>{t("panel.pausedBanner")}</span>
          </div>
          {data.isOwner ? (
            <button type="button" className="btn btn-sm btn-secondary" onClick={togglePause} disabled={busy}>
              {t("panel.resume")}
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="page-head">
        <div>
          <h1 className="page-title" id="panel-heading">
            {t("panel.title")}
          </h1>
          <p className="page-sub">{t("panel.subtitle")}</p>
        </div>
        <button type="button" className="btn btn-sm btn-subtle" onClick={() => void data.reload()}>
          <Refresh /> {t("panel.refresh")}
        </button>
      </div>

      <div className="panel-grid">
        <div className="panel-col">
          <article className="balance-card" aria-label={t("panel.balanceTitle")}>
            <div className="balance-top">
              <span className="balance-kicker">{t("panel.balanceTitle")}</span>
              <span className="nft-pill" title={ws.policyId}>
                <Layers />
                {t("panel.nftPill", { policy: shortHash(ws.policyId, 6, 4) })}
              </span>
            </div>
            <div className="balance-figure-row">
              <span className="balance-amount tabular">{formatAda(ws.lovelace, locale)}</span>
              <span className="balance-unit">{t("common.ada")}</span>
            </div>
            <div className="balance-addr-row">
              <CopyChip text={data.deployment!.address} display={shortAddress(data.deployment!.address)} title={t("panel.copyAddress")} />
            </div>
            {(() => {
              // The wallet id (its seed UTxO) opens it from any browser: in
              // "Open", with `just use-wallet <id>`, or as a link.
              const walletId = formatOutRef(data.deployment!.seed);
              const link = `${window.location.origin}${window.location.pathname}${routeHash({ name: "wallet", id: walletId, tab: "panel" })}`;
              return (
                <div className="balance-id-row">
                  <span className="balance-id-label">{t("panel.walletId")}</span>
                  <CopyChip text={walletId} display={shortHash(walletId, 8, 6)} title={t("panel.copyWalletId")} />
                  <CopyChip text={link} display={t("panel.copyLink")} title={t("panel.copyLinkTitle")} />
                </div>
              );
            })()}
            <div className="balance-actions">
              <button type="button" className="btn btn-on-dark-primary" onClick={() => setFunds("deposit")} disabled={busy}>
                <ArrowDown />
                {t("panel.deposit")}
              </button>
              {data.isOwner ? (
                <button type="button" className="btn btn-on-dark-ghost" onClick={() => setFunds("withdraw")} disabled={busy}>
                  <ArrowUp />
                  {t("panel.withdraw")}
                </button>
              ) : null}
            </div>
            {data.isOwner ? <p className="owner-withdraw-hint">{t("panel.ownerHint")}</p> : null}
          </article>

          <section aria-labelledby="panel-pending-title">
            <div className="section-header-inline">
              <h2 className="section-title-sm" id="panel-pending-title">
                {t("panel.pendingTitle")}
                {data.intents.status === "ready" ? (
                  <span className={`nav-badge tabular ${pending.length === 0 ? "empty" : ""}`}>{pending.length}</span>
                ) : null}
              </h2>
              <button type="button" className="link-btn" onClick={() => onTab("requests")}>
                {t("panel.seeAll")}
              </button>
            </div>
            <PendingList data={data} ws={ws} pending={pending} limit={2} />
          </section>
        </div>

        <div className="panel-col">
          <article className="card" aria-label={t("panel.windowTitle")}>
            <h2 className="card-label">
              <span>{t("panel.windowTitle")}</span>
              <span className="tabular">{win.percent}%</span>
            </h2>
            <div className="window-numbers">
              <span className="window-spent">
                <Ada lovelace={win.spent} minDecimals={0} />
              </span>
              <span className="window-limit">
                {t("panel.windowOf")}{" "}
                <strong>
                  <Ada lovelace={win.limit} minDecimals={0} />
                </strong>
              </span>
            </div>
            <div
              className="progress-track"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={win.percent}
              aria-label={t("panel.windowTitle")}
            >
              <div className="progress-fill" style={{ width: `${win.percent}%` }} />
            </div>
            <div className="window-meta">
              <span>
                {win.resetsAt !== null ? t("panel.windowResetsIn", { time: formatDuration(win.resetsAt - now) }) : t("panel.windowIdle")}
              </span>
              <span>{t("panel.windowLength", { length: formatDuration(ws.windowLength) })}</span>
            </div>
            <div className="rule-callout">
              <Info />
              <span>{t("panel.windowRule")}</span>
            </div>
          </article>

          <div className="kpi-pair">
            <article className="kpi-box">
              <div className="card-label" style={{ marginBottom: 6 }}>
                {t("panel.maxPerTx")}
              </div>
              <div className="kpi-val">
                <Ada lovelace={ws.maxPerTx} minDecimals={0} />
              </div>
              <div className="kpi-sub">{t("panel.maxPerTxSub")}</div>
            </article>
            <article className="kpi-box">
              <div className="card-label" style={{ marginBottom: 6 }}>
                {t("panel.expiry")}
              </div>
              <div className="kpi-val tabular">{formatDate(ws.agentValidUntil, locale)}</div>
              <div className="kpi-sub" style={expired ? { color: "var(--reject-ink)" } : undefined}>
                {expired ? t("panel.expired") : t("panel.expiresIn", { time: formatDuration(ws.agentValidUntil - now) })}
              </div>
            </article>
          </div>

          <AgentFeesCard data={data} ws={ws} send={send} busy={busy} />

          <article className={`agent-control-card ${ws.paused ? "is-paused" : ""}`} aria-label={t("panel.agentStatus")}>
            <div className="agent-status-row">
              <span className="card-label" style={{ margin: 0 }}>
                {t("panel.agentStatus")}
              </span>
              <span className={`status-pill ${ws.paused ? "paused" : "active"}`}>
                <span className="status-dot" aria-hidden="true" />
                {ws.paused ? t("panel.agentPaused") : t("panel.agentActive")}
              </span>
            </div>
            <button
              type="button"
              className="pause-toggle-btn"
              aria-pressed={ws.paused}
              onClick={togglePause}
              disabled={!data.isOwner || busy}
            >
              <span>
                <span className="pause-toggle-title">{ws.paused ? t("panel.resume") : t("panel.pause")}</span>
                <span className="pause-toggle-desc">{ws.paused ? t("panel.resumeDesc") : t("panel.pauseDesc")}</span>
              </span>
              <span className={`switch-track ${ws.paused ? "paused-track" : "on"}`} aria-hidden="true">
                <span className="switch-thumb" />
              </span>
            </button>
            <div className="agent-expiry-foot">
              <span>{t("panel.agentKey")}</span>
              <strong className="mono" title={ws.agent}>
                {shortHash(ws.agent, 10, 4)}
              </strong>
            </div>
            <div className="agent-expiry-foot" style={{ marginTop: 0, borderTop: 0, paddingTop: 4 }}>
              <span>{t("panel.protocol")}</span>
              <strong style={data.protocolPaused ? { color: "var(--reject-ink)" } : undefined}>
                {data.protocolPaused === undefined
                  ? t("common.loading")
                  : data.protocolPaused === null
                    ? t("panel.protocolUnknown")
                    : data.protocolPaused
                      ? t("panel.protocolPaused")
                      : t("panel.protocolOn")}
              </strong>
            </div>
          </article>
        </div>
      </div>

      {funds ? (
        <FundsModal
          mode={funds}
          walletLovelace={connection?.lovelace ?? null}
          agentLovelace={ws.lovelace}
          onSubmit={onFunds}
          onClose={() => setFunds(null)}
        />
      ) : null}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Requests

function PendingList({
  data,
  ws,
  pending,
  limit,
}: {
  data: WalletData;
  ws: WalletState;
  pending: ReturnType<typeof pendingRequests>;
  limit?: number;
}) {
  const { t, locale } = useI18n();
  const { send, busy } = useWalletTx(data);
  const { intents } = data;

  if (data.agentAddress === undefined) return <AgentAddressCard data={data} ws={ws} />;
  if (intents.status === "error") {
    if (intents.error.key === "agentAddressMismatch") return <AgentAddressCard data={data} ws={ws} mismatch />;
    return (
      <div className="empty-vouchers" role="alert">
        <h3>{t("system.networkErrorTitle")}</h3>
        <p>{t(`error.${intents.error.key}` as MessageKey)}</p>
        <button type="button" className="btn btn-sm btn-secondary" style={{ marginTop: 12 }} onClick={() => void data.reload()}>
          {t("common.retry")}
        </button>
      </div>
    );
  }
  if (intents.status !== "ready") {
    return (
      <div className="voucher" aria-busy="true" style={{ padding: 22 }}>
        <div className="skel-paper" style={{ height: 16, width: "40%", marginBottom: 12 }} />
        <div className="skel-paper" style={{ height: 50, width: "100%" }} />
      </div>
    );
  }
  if (pending.length === 0) {
    return (
      <div className="empty-vouchers">
        <h3>{t("panel.allClear")}</h3>
        <p>{t("panel.allClearText")}</p>
      </div>
    );
  }
  const wallet = data.wallet!;
  const approve = (i: IntentRecord) =>
    send(t("requests.txApprove"), `${formatAda(i.amount, locale)} ADA → ${shortAddress(i.to, 12, 4)}`, () => wallet.ownerApprove(i.id));
  const reject = (i: IntentRecord) =>
    send(t("requests.txReject"), `${formatAda(i.amount, locale)} ADA → ${shortAddress(i.to, 12, 4)}`, () => wallet.ownerReject(i.id));

  return (
    <div className="voucher-stack">
      {pending.slice(0, limit ?? pending.length).map((r) => (
        <Voucher
          key={r.intent.id}
          intent={r.intent}
          cause={r.cause}
          canApprove={r.canApprove}
          onApprove={data.isOwner ? () => approve(r.intent) : undefined}
          onReject={data.isOwner ? () => reject(r.intent) : undefined}
          disabled={busy}
        />
      ))}
    </div>
  );
}

function AgentAddressCard({ data, ws, mismatch }: { data: WalletData; ws: WalletState; mismatch?: boolean }) {
  const { t } = useI18n();
  const [value, setValue] = useState("");
  const [invalid, setInvalid] = useState(false);
  return (
    <form
      className="aside-voucher is-warn"
      onSubmit={(e) => {
        e.preventDefault();
        setInvalid(!data.setAgentAddress(value.trim()));
      }}
    >
      <h3 className="section-title-sm" style={{ marginBottom: 8 }}>
        {t("requests.agentAddressTitle")}
      </h3>
      <p className="list-desc">
        {mismatch ? t("error.agentAddressMismatch") : null} {t("requests.agentAddressText", { keyHash: shortHash(ws.agent, 10, 6) })}
      </p>
      <div className="seed-input-row">
        <input
          className="input mono"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          aria-label={t("open.agentLabel")}
          aria-invalid={invalid}
          autoComplete="off"
          spellCheck={false}
        />
        <button type="submit" className="btn btn-primary btn-sm">
          {t("requests.agentAddressSave")}
        </button>
      </div>
      {invalid ? <span className="field-error visible">{t("requests.agentAddressInvalid")}</span> : null}
    </form>
  );
}

function RequestsTab({ data, ws, pending }: { data: WalletData; ws: WalletState; pending: ReturnType<typeof pendingRequests> }) {
  const { t } = useI18n();
  const settled = data.intents.status === "ready" ? settledRequests(data.intents.data) : [];
  return (
    <section aria-labelledby="requests-heading">
      <div className="page-head">
        <div>
          <h1 className="page-title" id="requests-heading">
            {t("requests.title")}
          </h1>
          <p className="page-sub">{t("requests.subtitle")}</p>
        </div>
        <button type="button" className="btn btn-sm btn-subtle" onClick={() => void data.reload()}>
          <Refresh /> {t("panel.refresh")}
        </button>
      </div>
      <h2 className="section-title-sm" style={{ marginBottom: 14 }}>
        {t("requests.pending")}
      </h2>
      <PendingList data={data} ws={ws} pending={pending} />
      {settled.length > 0 ? (
        <>
          <h2 className="section-title-sm" style={{ margin: "28px 0 14px" }}>
            {t("requests.settled")}
          </h2>
          <div className="voucher-stack">
            {settled.map((i) => (
              <Voucher key={i.id} intent={i} />
            ))}
          </div>
        </>
      ) : null}
      <p className="field-hint" style={{ marginTop: 18 }}>
        {t("requests.limitNote")}
      </p>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Activity

const FILTERS: { kind: ActivityKind | "all"; key: MessageKey }[] = [
  { kind: "all", key: "activity.all" },
  { kind: "auto", key: "activity.auto" },
  { kind: "approved", key: "activity.approved" },
  { kind: "rejected", key: "activity.rejected" },
  { kind: "deposit", key: "activity.deposits" },
  { kind: "withdrawal", key: "activity.withdrawals" },
];

const STAMPS: Record<ActivityKind, { kind: StampKind; key: MessageKey; note: MessageKey }> = {
  auto: { kind: "automatico", key: "stamp.auto", note: "activity.countsWindow" },
  approved: { kind: "aprobado", key: "stamp.approved", note: "activity.manual" },
  rejected: { kind: "rechazado", key: "stamp.rejected", note: "activity.rejectNote" },
  deposit: { kind: "automatico", key: "stamp.deposit", note: "activity.depositNote" },
  withdrawal: { kind: "pendiente", key: "stamp.withdrawal", note: "activity.withdrawalNote" },
  other: { kind: "bloqueado", key: "stamp.other", note: "activity.noReason" },
};

function ActivityTab({ data }: { data: WalletData }) {
  const { t, locale } = useI18n();
  const [filter, setFilter] = useState<ActivityKind | "all">("all");
  const { history, intents } = data;
  const items = useMemo(
    () =>
      history.status === "ready"
        ? activityItems(history.data, intents.status === "ready" ? intents.data : [])
        : [],
    [history, intents],
  );
  const shown = filter === "all" ? items : items.filter((i) => i.kind === filter);

  return (
    <section aria-labelledby="activity-heading">
      <div className="page-head">
        <div>
          <h1 className="page-title" id="activity-heading">
            {t("activity.title")}
          </h1>
          <p className="page-sub">{t("activity.subtitle")}</p>
        </div>
        <button type="button" className="btn btn-sm btn-subtle" onClick={() => void data.reload()}>
          <Refresh /> {t("panel.refresh")}
        </button>
      </div>
      <div className="filter-row" role="group" aria-label={t("activity.filterLabel")}>
        {FILTERS.map((f) => (
          <button key={f.kind} type="button" className="filter-pill" aria-pressed={filter === f.kind} onClick={() => setFilter(f.kind)}>
            {t(f.key)}
          </button>
        ))}
      </div>

      {history.status === "error" ? (
        <ErrorCard
          titleKey="system.networkErrorTitle"
          textKey={`error.${history.error.key}` as MessageKey}
          detail={history.error.detail}
          onRetry={() => void data.reload()}
        />
      ) : history.status !== "ready" ? (
        <div className="activity-list" aria-busy="true">
          {[0, 1, 2].map((k) => (
            <div className="activity-item" key={k}>
              <div>
                <div className="skel" style={{ height: 14, width: "45%", marginBottom: 10 }} />
                <div className="skel" style={{ height: 12, width: "70%" }} />
              </div>
            </div>
          ))}
        </div>
      ) : shown.length === 0 ? (
        <div className="empty-vouchers">
          <p>{items.length === 0 ? t("activity.empty") : t("activity.emptyFilter")}</p>
        </div>
      ) : (
        <div className="activity-list">
          {shown.map((item) => {
            const st = STAMPS[item.kind];
            return (
              <article className="activity-item" key={item.key}>
                <div style={{ minWidth: 0 }}>
                  <div className="activity-top">
                    <Stamp kind={st.kind}>{t(st.key)}</Stamp>
                    {item.to ? (
                      <span className="activity-addr" title={item.to}>
                        {t("activity.to", { address: shortAddress(item.to, 16, 6) })}
                      </span>
                    ) : null}
                  </div>
                  {item.reason ? <p className="activity-motivo">“{item.reason}”</p> : null}
                  <div className="activity-foot">
                    <span>{item.time ? formatDateTime(item.time, locale) : t("activity.unknownTime")}</span>
                    <TxLink hash={item.txHash} prefix="tx " />
                  </div>
                </div>
                <div className="activity-right">
                  <div className={`activity-amount ${item.direction === 0 ? "is-none" : ""}`}>
                    {item.direction === 1 ? "+" : item.direction === -1 ? "−" : ""}
                    <Ada lovelace={item.amount} />
                  </div>
                  <div className={`activity-cupo ${item.kind === "auto" ? "counts" : ""}`}>{t(st.note)}</div>
                </div>
              </article>
            );
          })}
        </div>
      )}
      <p className="field-hint" style={{ marginTop: 18 }}>
        {t("activity.limitNote")}
      </p>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Policy

function PolicyTab({ data, ws }: { data: WalletData; ws: WalletState }) {
  const { t } = useI18n();
  const { networkId, connection } = useSession();
  const { send, busy } = useWalletTx(data);
  // The agent's address, when the app knows it and it is the datum's agent.
  const knownAgent = useMemo(() => {
    const a = data.agentAddress;
    if (!a) return "";
    const r = checkAgentField(a, { networkId, currentAgent: ws.agent });
    return r.ok && !r.change ? a : "";
  }, [data.agentAddress, networkId, ws.agent]);
  const initial = useMemo(() => policyToForm(ws, knownAgent), [ws, knownAgent]);
  const [form, setForm] = useState<PolicyForm>(initial);
  const [errors, setErrors] = useState<PolicyErrors>({});
  const [message, setMessage] = useState<MessageKey | null>(null);
  // The known agent address is shown shortened, with copy / modify; the input
  // appears only to change it (or when the app does not know the address).
  const [editingAgent, setEditingAgent] = useState(false);
  const showAgentInput = editingAgent || !knownAgent;
  const dirty = data.isOwner && isPolicyFormDirty(form, initial);
  const agentField = checkAgentField(form.agent, {
    networkId,
    currentAgent: ws.agent,
    ownerKeyHash: connection?.keyHash ?? undefined,
  });

  const save = () => {
    const result = formToPolicy(form, { networkId, now: Date.now(), requireFuture: false });
    if (!result.ok || !agentField.ok) {
      setErrors(result.ok ? {} : result.errors);
      setMessage("policy.fixErrors");
      return;
    }
    setErrors({});
    const changes: Partial<WalletPolicy> = policyChanges(ws, result.policy);
    if (agentField.change) changes.agent = agentField.keyHash;
    const newAddress = agentField.address;
    const remember = newAddress && newAddress !== data.agentAddress ? newAddress : undefined;
    if (Object.keys(changes).length === 0) {
      // Only the current agent's address was given: remember it, no tx needed.
      if (remember) data.setAgentAddress(remember);
      setMessage(remember ? null : "policy.noChanges");
      return;
    }
    setMessage(null);
    send(
      t("policy.txTitle"),
      undefined,
      () => data.wallet!.updatePolicy(changes),
      remember ? () => data.rememberAgentAddress(remember) : undefined,
    );
  };

  return (
    <section aria-labelledby="policy-heading">
      <div className="page-head">
        <div>
          <h1 className="page-title" id="policy-heading">
            {t("policy.title")}
          </h1>
          <p className="page-sub">{t("policy.subtitle")}</p>
        </div>
      </div>
      <div style={{ display: "grid", gap: 22 }}>
        <PolicyFields form={form} onChange={setForm} errors={errors} networkId={networkId} readOnly={!data.isOwner} />
      </div>
      <article className="card" style={{ marginTop: 22 }}>
        <div className="list-head">
          <h3>{t("policy.agentTitle")}</h3>
        </div>
        <p className="list-desc">{t("policy.agentText")}</p>
        {!showAgentInput ? (
          <div className="field">
            <span className="field-label-text">{t("policy.agentLabel")}</span>
            <div className="addr-row agent-row">
              <div className="addr-row-info">
                <div className="addr-row-code" title={knownAgent}>
                  {shortAddress(knownAgent, 16, 8)}
                </div>
              </div>
              <div className="agent-row-actions">
                <CopyButton text={knownAgent} />
                {data.isOwner ? (
                  <button type="button" className="btn-ghost-sm" onClick={() => setEditingAgent(true)}>
                    {t("policy.agentModify")}
                  </button>
                ) : null}
              </div>
            </div>
            <span className="field-hint">{t("policy.agentKey", { keyHash: ws.agent })}</span>
          </div>
        ) : (
        <div className="field">
          <label htmlFor="pf-agent">{t("policy.agentLabel")}</label>
          <input
            id="pf-agent"
            className="input mono"
            value={form.agent ?? ""}
            onChange={(e) => setForm({ ...form, agent: e.target.value })}
            placeholder={t("create.agentPlaceholder", { prefix: networkId === 1 ? "addr1" : "addr_test1" })}
            aria-invalid={!agentField.ok}
            disabled={!data.isOwner}
            autoComplete="off"
            spellCheck={false}
          />
          {!agentField.ok ? (
            <span className="field-error visible">{t(`policyError.${agentField.code}` as MessageKey)}</span>
          ) : agentField.change ? (
            <>
              <span className="field-hint">{t("policy.agentNewKey", { keyHash: agentField.keyHash })}</span>
              {agentField.ownKey ? <span className="field-error visible">{t("create.ownKeyWarning")}</span> : null}
            </>
          ) : (
            <span className="field-hint">{t("policy.agentKey", { keyHash: ws.agent })}</span>
          )}
          {knownAgent ? (
            <div>
              <button
                type="button"
                className="btn-ghost-sm"
                onClick={() => {
                  setForm({ ...form, agent: initial.agent });
                  setEditingAgent(false);
                }}
              >
                {t("policy.agentCancelEdit")}
              </button>
            </div>
          ) : null}
        </div>
        )}
      </article>
      <div className={`policy-save-bar${dirty ? " is-dirty" : ""}`}>
        <div className="policy-save-note">
          {dirty ? (
            <div className="policy-dirty-note" role="status">
              <strong>{t("policy.unsavedTitle")}</strong> {t("policy.unsavedText")}
            </div>
          ) : null}
          {data.isOwner ? t("policy.saveNote") : t("policy.readOnly")}
          {message ? (
            <div className={message === "policy.fixErrors" ? "field-error visible" : "field-hint"} role="status">
              {t(message)}
            </div>
          ) : null}
        </div>
        {data.isOwner ? (
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <button
              type="button"
              className="btn btn-subtle"
              onClick={() => {
                setForm(initial);
                setErrors({});
                setMessage(null);
                setEditingAgent(false);
              }}
              disabled={busy}
            >
              {t("policy.reset")}
            </button>
            <button type="button" className="btn btn-primary" onClick={save} disabled={busy}>
              {t("policy.save")}
            </button>
          </div>
        ) : null}
      </div>
    </section>
  );
}
