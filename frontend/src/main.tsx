import "./styles.css";

import blueprint from "virtual:agent-wallet-blueprint";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App, BadConfigApp, NoBlueprintApp } from "./App";
import { I18nProvider } from "./app/i18n";
import { SessionProvider } from "./app/session";
import { TxProvider } from "./app/tx";
import { parseConfig } from "./lib/config";

const parsed = parseConfig(import.meta.env);

function Root() {
  if (!parsed.ok) return <BadConfigApp value={parsed.badNetwork} />;
  if (!blueprint) return <NoBlueprintApp />;
  return (
    <SessionProvider config={parsed.config} blueprint={blueprint}>
      <TxProvider>
        <App />
      </TxProvider>
    </SessionProvider>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <I18nProvider>
      <Root />
    </I18nProvider>
  </StrictMode>,
);
