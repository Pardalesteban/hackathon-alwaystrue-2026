import {
  type Blueprint,
  type ChainProvider,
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
  connect(wallet: InstalledWallet): Promise<void>;
  disconnect(): void;
  refreshWallet(): Promise<void>;
  rescanWallets(): void;
};

const Ctx = createContext<Session | null>(null);
const LAST_WALLET_KEY = "agent-wallet:last-wallet";

/** Wallet extensions inject `window.cardano` asynchronously: look a few times. */
function useInstalledWallets(): [InstalledWallet[] | null, () => void] {
  const [wallets, setWallets] = useState<InstalledWallet[] | null>(null);
  const [scan, setScan] = useState(0);
  useEffect(() => {
    let tries = 0;
    setWallets(null);
    const look = () => {
      const found = installedWallets((globalThis as { cardano?: unknown }).cardano);
      if (found.length > 0 || tries >= 6) {
        setWallets(found);
        return true;
      }
      tries++;
      return false;
    };
    if (look()) return;
    const timer = setInterval(() => {
      if (look()) clearInterval(timer);
    }, 300);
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
  const history = useMemo(() => historyFor(provider), [provider]);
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
    async (wallet: InstalledWallet) => {
      const injected = walletProvider(wallet.key);
      if (!injected) return;
      setConnecting(wallet);
      setConnectError(null);
      setNetworkIssue(null);
      try {
        const api = await injected.enable();
        const walletNetworkId = await api.getNetworkId();
        if (walletNetworkId !== networkId) {
          setNetworkIssue(walletNetworkId === 1 ? "mainnet" : "testnet");
          setConnection(await readConnection(wallet, api));
          return;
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
      } catch (error) {
        setConnectError(describeError(error));
        setConnection(null);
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
    setConnection(await readConnection(connection.wallet, connection.api));
  }, [connection]);

  // Reconnect the last connected wallet on load. isEnabled() is not relied on
  // (extensions differ in what it reports), so enable() is asked directly: it
  // returns at once while the site's authorization holds and shows the
  // extension's prompt otherwise. The owner
  // stops this with "disconnect", which forgets the wallet.
  useEffect(() => {
    if (!wallets || connection || connecting) return;
    let key: string | null = null;
    try {
      key = localStorage.getItem(LAST_WALLET_KEY);
    } catch {
      key = null;
    }
    const wallet = wallets.find((w) => w.key === key);
    if (!wallet || !walletProvider(wallet.key)) return;
    void connect(wallet);
    // Only on the first wallet scan.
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
