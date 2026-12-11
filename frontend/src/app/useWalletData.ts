import {
  AgentWallet,
  type HistoryEntry,
  type IntentRecord,
  paymentCredential,
  type WalletState,
  walletDeployment,
} from "agent-wallet-sdk";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { discoverAgentAddress } from "../lib/discovery";
import { type DescribedError, describeError } from "../lib/errors";
import { parseOutRef } from "../lib/walletId";
import { useRemembered } from "./remembered";
import { useSession } from "./session";

// One Agent Wallet, read from the chain through the SDK: its state UTxO, the
// protocol kill switch, the agent's requests and the history. Nothing is
// cached beyond the identifiers in useRemembered.

export type Load<T> =
  | { status: "idle" }
  | { status: "loading"; data?: T }
  | { status: "ready"; data: T }
  | { status: "error"; error: DescribedError; data?: T };

export type WalletLoad =
  | { status: "loading" }
  | { status: "ready"; state: WalletState }
  | { status: "closed" }
  | { status: "notFound" }
  | { status: "error"; error: DescribedError };

export function useWalletData(id: string) {
  const { provider, network, networkId, settingsRef, blueprint, connection, history } = useSession();
  const { find, add } = useRemembered();
  const [agentAddress, setAgentAddressState] = useState<string | undefined>(() => find(id)?.agentAddress);

  const deployment = useMemo(() => {
    const seed = parseOutRef(id);
    if (!seed || !settingsRef || !blueprint) return null;
    return { ...walletDeployment(seed, settingsRef, networkId, blueprint), agentAddress };
  }, [id, settingsRef, blueprint, networkId, agentAddress]);

  const api = connection?.api;
  const wallet = useMemo(() => {
    if (!deployment || !network || !api || !blueprint) return null;
    return new AgentWallet({ provider, network, wallet: api, deployment, blueprint });
  }, [deployment, network, api, provider, blueprint]);

  const [state, setState] = useState<WalletLoad>({ status: "loading" });
  const [protocolPaused, setProtocolPaused] = useState<boolean | null | undefined>(undefined);
  const [intents, setIntents] = useState<Load<IntentRecord[]>>({ status: "idle" });
  const [entries, setEntries] = useState<Load<HistoryEntry[]>>({ status: "idle" });
  const generation = useRef(0);

  const load = useCallback(async () => {
    if (!wallet || !deployment) return;
    const gen = ++generation.current;
    const alive = () => gen === generation.current;
    setState((s) => (s.status === "ready" ? s : { status: "loading" }));
    let current: WalletState | null;
    try {
      [current] = await Promise.all([
        wallet.fetchState(),
        wallet
          .protocolPaused()
          .then((p) => alive() && setProtocolPaused(p))
          .catch(() => alive() && setProtocolPaused(null)),
      ]);
    } catch (error) {
      if (alive()) setState({ status: "error", error: describeError(error) });
      return;
    }
    if (!alive()) return;
    if (current === null) {
      // A closed wallet still has a history at its address; an unknown id has none.
      const refs = await history.addressTxs(deployment.address, { pages: 1, pageSize: 1 }).catch(() => []);
      if (alive()) setState({ status: refs.length > 0 ? "closed" : "notFound" });
      return;
    }
    setState({ status: "ready", state: current });

    let agent = deployment.agentAddress;
    if (agent === undefined) {
      const found = await discoverAgentAddress(history, deployment.address, current.agent).catch(() => null);
      if (!alive()) return;
      if (found) {
        add(id, found);
        setAgentAddressState(found); // re-creates the wallet, which loads again
        return;
      }
    }

    setEntries((s) => ({ status: "loading", data: "data" in s ? s.data : undefined }));
    setIntents((s) =>
      agent === undefined ? { status: "idle" } : { status: "loading", data: "data" in s ? s.data : undefined },
    );
    await Promise.all([
      agent === undefined
        ? Promise.resolve()
        : wallet
            .listIntents()
            .then((data) => alive() && setIntents({ status: "ready", data }))
            .catch((error) => alive() && setIntents({ status: "error", error: describeError(error) })),
      wallet
        .history()
        .then((data) => alive() && setEntries({ status: "ready", data }))
        .catch((error) => alive() && setEntries({ status: "error", error: describeError(error) })),
    ]);
  }, [wallet, deployment, history, add, id]);

  useEffect(() => {
    void load();
  }, [load]);

  /** Record the agent's address (checked against the datum's agent key). */
  const setAgentAddress = useCallback(
    (address: string): boolean => {
      if (state.status !== "ready") return false;
      try {
        if (paymentCredential(address) !== state.state.agent) return false;
      } catch {
        return false;
      }
      add(id, address);
      setAgentAddressState(address);
      return true;
    },
    [state, add, id],
  );

  /**
   * Remember the address of a new agent set by a confirmed policy update (the
   * datum read before it still names the old agent, so it is not checked here;
   * the intents read then checks it against the new datum).
   */
  const rememberAgentAddress = useCallback(
    (address: string) => {
      add(id, address);
      setAgentAddressState(address);
    },
    [add, id],
  );

  const isOwner = state.status === "ready" && connection?.keyHash === state.state.owner;

  return {
    deployment,
    wallet,
    state,
    protocolPaused,
    intents,
    history: entries,
    agentAddress,
    setAgentAddress,
    rememberAgentAddress,
    isOwner,
    reload: load,
  };
}

export type WalletData = ReturnType<typeof useWalletData>;
