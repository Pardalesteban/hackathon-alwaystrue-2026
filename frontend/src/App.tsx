import { useCallback, useEffect, useState } from "react";

import { useI18n } from "./app/i18n";
import { useSession } from "./app/session";
import { BlueprintMissing, ConfigError } from "./components/Notices";
import { TopBar } from "./components/TopBar";
import { TxModal } from "./components/TxModal";
import { ConnectScreen, WrongNetworkScreen } from "./screens/ConnectScreen";
import { CreateWallet } from "./screens/CreateWallet";
import { HomeScreen } from "./screens/HomeScreen";
import { OpenWallet } from "./screens/OpenWallet";
import { WalletScreen } from "./screens/WalletScreen";
import { parseRoute, type Route, routeHash } from "./lib/route";


function useRoute(): [Route, (r: Route) => void] {
  const [route, setRoute] = useState(() => parseRoute(window.location.hash));
  useEffect(() => {
    const onHash = () => setRoute(parseRoute(window.location.hash));
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const go = useCallback((r: Route) => {
    const hash = routeHash(r);
    if (window.location.hash !== hash) window.location.hash = hash;
    setRoute(r);
    window.scrollTo(0, 0);
  }, []);
  return [route, go];
}

/** Shell for screens shown before a session can exist (no top bar wallet pill). */
export function BareShell({ children }: { children: React.ReactNode }) {
  const { t } = useI18n();
  return (
    <main className="app-shell" aria-label={t("app.name")}>
      {children}
    </main>
  );
}

export function NoBlueprintApp() {
  return (
    <BareShell>
      <BlueprintMissing />
    </BareShell>
  );
}

export function BadConfigApp({ value }: { value: string }) {
  return (
    <BareShell>
      <ConfigError value={value} />
    </BareShell>
  );
}

export function App() {
  const { connection, networkIssue } = useSession();
  const [route, go] = useRoute();
  const home = () => go({ name: "home" });
  const openWallet = (id: string) => go({ name: "wallet", id, tab: "panel" });

  const blocking = !connection ? <ConnectScreen /> : networkIssue === "mainnet" || networkIssue === "testnet" ? <WrongNetworkScreen /> : null;

  if (!blocking && route.name === "wallet") {
    return (
      <>
        <WalletScreen id={route.id} tab={route.tab} onTab={(tab) => go({ ...route, tab })} onHome={home} />
        <TxModal />
      </>
    );
  }

  return (
    <>
      <TopBar nav={null} onHome={home} />
      <main className="app-shell">
        {blocking ??
          (route.name === "create" ? (
            <CreateWallet onDone={openWallet} onCancel={home} />
          ) : route.name === "open" ? (
            <OpenWallet onOpenWallet={openWallet} onBack={home} />
          ) : (
            <HomeScreen onCreate={() => go({ name: "create" })} onOpen={() => go({ name: "open" })} onOpenWallet={openWallet} />
          ))}
      </main>
      <TxModal />
    </>
  );
}
