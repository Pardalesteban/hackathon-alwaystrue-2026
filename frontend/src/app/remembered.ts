import { useCallback, useState } from "react";

import { forget, listRemembered, remember, type RememberedWallet } from "../lib/storage";
import { useSession } from "./session";

// The remembered Agent Wallets (identifiers only) of this network and
// protocol Settings instance.

const store: Pick<Storage, "getItem" | "setItem"> = {
  getItem: (k) => {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  setItem: (k, v) => {
    try {
      localStorage.setItem(k, v);
    } catch {
      // storage unavailable: nothing is remembered
    }
  },
};

export function useRemembered() {
  const { config, settingsRef } = useSession();
  const scope = settingsRef?.policyId ?? "";
  const read = useCallback(
    () => (scope ? listRemembered(store, config.network, scope) : []),
    [config.network, scope],
  );
  const [list, setList] = useState<RememberedWallet[]>(read);
  const add = useCallback(
    (id: string, agentAddress?: string) => {
      if (!scope) return;
      remember(store, { id, network: config.network, settingsPolicyId: scope, agentAddress }, Date.now());
      setList(read());
    },
    [config.network, scope, read],
  );
  const remove = useCallback(
    (id: string) => {
      if (!scope) return;
      forget(store, id, config.network, scope);
      setList(read());
    },
    [config.network, scope, read],
  );
  const find = useCallback((id: string) => read().find((w) => w.id === id), [read]);
  return { list, add, remove, find };
}
