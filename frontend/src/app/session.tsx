import {
  type Blueprint,
  type ChainProvider,
  cachedHistory,
  createProvider,
  historyFor,
  NETWORK_IDS,
  paymentKeyHash,
  resolveNetwork,
  type SettingsRef,
  settingsRefFor,
  type TxHistorySource,
} from "agent-wallet-sdk";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  type Cip30Api,
  hexAddressToBech32,
  type InstalledWallet,
  installedWallets,
  lovelaceFromCborValue,
  walletProvider,
} from "../lib/cip30";
import type { AppConfig } from "../lib/config";
import { type DescribedError, describeError } from "../lib/errors";
import { hideSpent } from "../lib/spent";
import { useLiveRefresh } from "./live";

type NetworkInput = Awaited<ReturnType<typeof resolveNetwork>>;

// The chain session: the provider, the network and the protocol Settings from
// the configuration, and the owner's connected CIP-30 wallet.

export type Connection = {
  wallet: InstalledWallet;
  api: Cip30Api;
  /** Bech32 change address of the connected wallet. */
  address: string;
  /** Its payment key hash (null for a script address). */
  keyHash: string | null;
  /** Wallet balance from CIP-30 `getBalance` (null if unreadable). */
  lovelace: bigint | null;
};

/**
 * `mainnet` / `testnet`: the wallet's network id is not the app's (blocking).
 * `otherTestnet`: same id, but the wallet's funds are not on this network's
 * chain (likely preview vs preprod): a warning.
 */
export type NetworkIssue = "mainnet" | "testnet" | "otherTestnet" | null;

type Session = {
  config: AppConfig;
  blueprint: Blueprint | null;
  provider: ChainProvider;
  history: TxHistorySource;
  /** The network to build for; null until resolved (a local devnet's clock is read). */
  network: NetworkInput | null;
  networkId: 0 | 1;
  settingsRef: SettingsRef | null;
  wallets: InstalledWallet[] | null;
  connection: Connection | null;
  connecting: InstalledWallet | null;
  connectError: DescribedError | null;
  networkIssue: NetworkIssue;
  /** Whether it connected. */
  connect(wallet: InstalledWallet): Promise<boolean>;
  disconnect(): void;
  refreshWallet(): Promise<void>;
  rescanWallets(): void;
};

const Ctx = createContext<Session | null>(null);
const LAST_WALLET_KEY = "agent-wallet:last-wallet";

/**
 * Wallet extensions inject `window.cardano` asynchronously, and a sleeping
 * extension (Lace's background worker) can take seconds: the list is answered
 * after ~2 s (empty if none yet) and kept up to date for 15 s, so a wallet that
 * shows up late is still found (and reconnected).
 */
const SCAN_EVERY_MS = 300;
const SCAN_ANSWER_AFTER = 7; // looks (~2 s)
const SCAN_FOR_MS = 15_000;

function useInstalledWallets(): [InstalledWallet[] | null, () => void] {
  const [wallets, setWallets] = useState<InstalledWallet[] | null>(null);
  const [scan, setScan] = useState(0);
  useEffect(() => {
    let looks = 0;
    let shown = "";
    setWallets(null);
    const look = () => {
      looks++;
      const found = installedWallets((globalThis as { cardano?: unknown }).cardano);
      const keys = found.map((w) => w.key).join(",");
      if ((found.length > 0 || looks >= SCAN_ANSWER_AFTER) && keys !== shown) {
        shown = keys;
        setWallets(found);
      } else if (looks === SCAN_ANSWER_AFTER) {
        setWallets(found);
      }
      if (looks * SCAN_EVERY_MS >= SCAN_FOR_MS) clearInterval(timer);
    };
    const timer = setInterval(look, SCAN_EVERY_MS);
    look();
    return () => clearInterval(timer);
  }, [scan]);
  return [wallets, () => setScan((s) => s + 1)];
}

async function readConnection(wallet: InstalledWallet, api: Cip30Api): Promise<Connection> {
  const address = hexAddressToBech32(await api.getChangeAddress());
  let keyHash: string | null = null;
  try {
    keyHash = paymentKeyHash(address);
  } catch {
    keyHash = null;
  }
  let lovelace: bigint | null = null;
  try {
    lovelace = lovelaceFromCborValue(await api.getBalance());
  } catch {
    lovelace = null;
  }
  return { wallet, api, address, keyHash, lovelace };
}

export function SessionProvider({
  config,
  blueprint,
  children,
}: {
  config: AppConfig;
  blueprint: Blueprint | null;
  children: ReactNode;
}) {
  const provider = useMemo(() => createProvider(config.provider), [config.provider]);
  // Transactions in a block never change: each is read once per page load.
  const history = useMemo(() => cachedHistory(historyFor(provider)), [provider]);
  const networkId = NETWORK_IDS[config.network];
  const settingsRef = useMemo(() => {
    if (!config.settings) return null;
    try {
      return settingsRefFor(config.settings, networkId);
    } catch {
      return null;
    }
  }, [config.settings, networkId]);

  const [network, setNetwork] = useState<NetworkInput | null>(
    config.provider.kind === "yaci" ? null : config.network,
  );
  useEffect(() => {
    if (config.provider.kind !== "yaci") return;
    let alive = true;
    resolveNetwork({ network: config.network, provider: config.provider }, provider)
      .then((n) => alive && setNetwork(n))
      .catch(() => alive && setNetwork(null));
    return () => {
      alive = false;
    };
  }, [config, provider]);

  const [wallets, rescanWallets] = useInstalledWallets();
  const [connection, setConnection] = useState<Connection | null>(null);
  const [connecting, setConnecting] = useState<InstalledWallet | null>(null);
  const [connectError, setConnectError] = useState<DescribedError | null>(null);
  const [networkIssue, setNetworkIssue] = useState<NetworkIssue>(null);

  const connect = useCallback(
    async (wallet: InstalledWallet): Promise<boolean> => {
      const injected = walletProvider(wallet.key);
      if (!injected) return false;
      setConnecting(wallet);
      setConnectError(null);
      setNetworkIssue(null);
      try {
        // Inputs of the transactions this page sent stay hidden until the wallet syncs.
        const api = hideSpent(await injected.enable());
        const walletNetworkId = await api.getNetworkId();
        if (walletNetworkId !== networkId) {
          setNetworkIssue(walletNetworkId === 1 ? "mainnet" : "testnet");
          setConnection(await readConnection(wallet, api));
          return true;
        }
        const conn = await readConnection(wallet, api);
        setConnection(conn);
        try {
          localStorage.setItem(LAST_WALLET_KEY, wallet.key);
        } catch {
          // not remembered: the owner picks the wallet again next time
        }
        // Same network id, different testnet: funds in the wallet, none on this chain.
        if (conn.lovelace !== null && conn.lovelace > 0n) {
          provider
            .fetchAddressUTxOs(conn.address)
            .then((utxos) => {
              if (utxos.length === 0) setNetworkIssue("otherTestnet");
            })
            .catch(() => undefined);
        }
        return true;
      } catch (error) {
        setConnectError(describeError(error));
        setConnection(null);
        return false;
      } finally {
        setConnecting(null);
      }
    },
    [networkId, provider],
  );

  const disconnect = useCallback(() => {
    setConnection(null);
    setNetworkIssue(null);
    try {
      localStorage.removeItem(LAST_WALLET_KEY);
    } catch {
      // nothing to forget
    }
  }, []);

  const refreshWallet = useCallback(async () => {
    if (!connection) return;
    const next = await readConnection(connection.wallet, connection.api);
    // Same address and balance: keep the object, nothing re-renders.
    setConnection((current) =>
      current && current.api === next.api && current.address === next.address && current.lovelace === next.lovelace
        ? current
        : next,
    );
  }, [connection]);

  // The owner's balance follows the chain (payments in, fees out) without a reload.
  useLiveRefresh(refreshWallet, connection !== null);

  // Reconnect the last connected wallet on load. isEnabled() is not relied on
  // (extensions differ in what it reports), so enable() is asked directly: it
  // returns at once while the site's authorization holds and shows the
  // extension's prompt otherwise. The owner
  // stops this with "disconnect", which forgets the wallet.
  // It is tried once, when that wallet shows up (even late), and once more
  // after a moment if the extension was not ready to answer.
  const reconnected = useRef(false);
  useEffect(() => {
    if (!wallets || connection || connecting || reconnected.current) return;
    let key: string | null = null;
    try {
      key = localStorage.getItem(LAST_WALLET_KEY);
    } catch {
      key = null;
    }
    const wallet = wallets.find((w) => w.key === key);
    if (!wallet || !walletProvider(wallet.key)) return;
    reconnected.current = true;
    void (async () => {
      if (await connect(wallet)) return;
      await new Promise((resolve) => setTimeout(resolve, 1500));
      await connect(wallet);
    })();
    // Only when the list of wallets changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wallets]);

  const value: Session = {
    config,
    blueprint,
    provider,
    history,
    network,
    networkId,
    settingsRef,
    wallets,
    connection,
    connecting,
    connectError,
    networkIssue,
    connect,
    disconnect,
    refreshWallet,
    rescanWallets,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): Session {
  const value = useContext(Ctx);
  if (!value) throw new Error("useSession outside SessionProvider");
  return value;
}
