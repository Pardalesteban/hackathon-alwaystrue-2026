import { type FormEvent, useState } from "react";

import { useI18n } from "../app/i18n";
import { useSession } from "../app/session";
import type { MessageKey } from "../i18n";
import { shortAddress } from "../lib/format";
import { type FindResult, findMcpServer, mcpAddress, remoteSnippet } from "../lib/mcpServer";
import { Help } from "./Icons";
import { Cli, CloseButton, CopyButton, Modal, Spinner } from "./ui";

// How to connect the Agent Wallet MCP server to each AI client. The server is
// the same for all of them (stdio: `node <repo>/mcp/dist/index.js`); only where
// each client keeps its MCP configuration changes. The web app cannot know the
// repo's folder: commands run from the repo root use $PWD, config files take
// the absolute path that `just agent` prints.
//
// Over HTTP (another machine, Docker, Vercel) the server is reached the same
// way whatever hosts it: an IP or a domain, at <base>/mcp with a bearer token.
// The guide finds it by its public /health (see ../lib/mcpServer.ts).

type Where = "local" | "remote";

const SERVER_KEY = "agent-wallet:mcp-server";

type Host = "mac" | "docker" | "vercel";

const HOSTS: Host[] = ["mac", "docker", "vercel"];

const HOST_COMMANDS: Record<Host, string[]> = {
  mac: ["just build", "just -f mcp/Justfile agent-http 0.0.0.0"],
  docker: [
    "just build && just -f mcp/Justfile docker-build",
    "docker run -d --name agent-wallet-mcp -p 8787:8787 -v agent-wallet-data:/data -e DEMETER_API_KEY=<key> agent-wallet-mcp",
  ],
  vercel: ["just build", "just -f mcp/Justfile vercel-deploy"],
};
const URL_PLACEHOLDER = "https://TU-SERVIDOR/mcp";

type Client = "claudeCode" | "claudeDesktop" | "codex" | "cursor" | "gemini" | "other";

const CLIENTS: Client[] = ["claudeCode", "claudeDesktop", "codex", "cursor", "gemini", "other"];

const SERVER = "/RUTA/DEL/REPO/mcp/dist/index.js";

const mcpServersJson = `{
  "mcpServers": {
    "agent-wallet": {
      "command": "node",
      "args": ["${SERVER}"]
    }
  }
}`;

const SNIPPETS: Record<Client, { file?: string; commands: string[] }> = {
  claudeCode: { commands: ['claude mcp add -s user agent-wallet -- node "$PWD/mcp/dist/index.js"'] },
  claudeDesktop: {
    file: "~/Library/Application Support/Claude/claude_desktop_config.json",
    commands: [mcpServersJson],
  },
  codex: {
    file: "~/.codex/config.toml",
    commands: [`[mcp_servers.agent-wallet]\ncommand = "node"\nargs = ["${SERVER}"]`],
  },
  cursor: { file: "~/.cursor/mcp.json", commands: [mcpServersJson] },
  gemini: { file: "~/.gemini/settings.json", commands: [mcpServersJson] },
  other: { commands: [mcpServersJson] },
};

/** Top-bar button that opens the guide. */
export function McpHelpButton() {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="btn-ghost-sm help-btn" onClick={() => setOpen(true)} aria-haspopup="dialog">
        <Help />
        <span className="help-btn-label">{t("mcpHelp.button")}</span>
      </button>
      {open ? <McpHelpModal onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function McpHelpModal({ onClose }: { onClose(): void }) {
  const { t } = useI18n();
  const [where, setWhere] = useState<Where>(() => (readSaved() ? "remote" : "local"));
  const [client, setClient] = useState<Client>("claudeCode");
  return (
    <Modal labelledBy="mcp-help-title" onClose={onClose} className="action-modal mcp-help-modal">
      <div className="mcp-help-head">
        <h3 id="mcp-help-title">{t("mcpHelp.title")}</h3>
        <CloseButton onClick={onClose} label={t("tx.close")} />
      </div>
      <p>{t("mcpHelp.intro")}</p>
      <div className="segmented-row mcp-help-tabs mcp-help-where" role="group" aria-label={t("mcpHelp.where")}>
        {(["local", "remote"] as const).map((w) => (
          <button key={w} type="button" className="seg-btn" aria-pressed={where === w} onClick={() => setWhere(w)}>
            {t(`mcpHelp.where.${w}` as MessageKey)}
          </button>
        ))}
      </div>
      {where === "local" ? (
        <LocalSteps client={client} setClient={setClient} />
      ) : (
        <RemoteSteps client={client} setClient={setClient} />
      )}
      <p className="field-hint">{t("mcpHelp.verify")}</p>
    </Modal>
  );
}

function ClientTabs({ client, setClient }: { client: Client; setClient(c: Client): void }) {
  const { t } = useI18n();
  return (
    <div className="segmented-row mcp-help-tabs" role="group" aria-label={t("mcpHelp.step2")}>
      {CLIENTS.map((c) => (
        <button key={c} type="button" className="seg-btn" aria-pressed={client === c} onClick={() => setClient(c)}>
          {t(`mcpHelp.client.${c}` as MessageKey)}
        </button>
      ))}
    </div>
  );
}

function LocalSteps({ client, setClient }: { client: Client; setClient(c: Client): void }) {
  const { t } = useI18n();
  const snippet = SNIPPETS[client];
  return (
    <ol className="mcp-help-steps">
      <li>
        <strong>{t("mcpHelp.step1")}</strong>
        <Cli commands={["just build", "just agent"]} title="Terminal" />
        <p className="field-hint">{t("mcpHelp.step1Note")}</p>
      </li>
      <li>
        <strong>{t("mcpHelp.step2")}</strong>
        <ClientTabs client={client} setClient={setClient} />
        {snippet.file ? (
          <p className="field-hint">
            {t("mcpHelp.fileHint")} <code className="mono">{snippet.file}</code>
          </p>
        ) : null}
        <Cli
          commands={snippet.commands}
          title={client === "claudeCode" ? "Terminal" : t("mcpHelp.config")}
          prompt={client === "claudeCode"}
        />
        <p className="field-hint">{t(`mcpHelp.note.${client}` as MessageKey)}</p>
      </li>
      <li>
        <strong>{t("mcpHelp.step3")}</strong>
        <p className="field-hint">{t("mcpHelp.step3Text")}</p>
      </li>
    </ol>
  );
}

function readSaved(): string {
  try {
    return localStorage.getItem(SERVER_KEY) ?? "";
  } catch {
    return "";
  }
}

function save(value: string): void {
  try {
    localStorage.setItem(SERVER_KEY, value);
  } catch {
    // private mode: nothing to keep
  }
}

function RemoteSteps({ client, setClient }: { client: Client; setClient(c: Client): void }) {
  const { t } = useI18n();
  const { config } = useSession();
  const [input, setInput] = useState(readSaved);
  const [searching, setSearching] = useState(false);
  const [found, setFound] = useState<FindResult | null>(null);
  const [host, setHost] = useState<Host>("mac");

  const search = async (e?: FormEvent) => {
    e?.preventDefault();
    setSearching(true);
    setFound(null);
    const result = await findMcpServer(input);
    setFound(result);
    setSearching(false);
    if (result.ok) save(input.trim());
  };

  const url = found?.ok ? found.address.mcp : (mcpAddress(input)?.mcp ?? URL_PLACEHOLDER);
  const snippet = remoteSnippet(client, url);

  return (
    <ol className="mcp-help-steps">
      <li>
        <strong>{t("mcpHelp.remote.step1")}</strong>
        <div className="segmented-row mcp-help-tabs" role="group" aria-label={t("mcpHelp.remote.step1")}>
          {HOSTS.map((h) => (
            <button key={h} type="button" className="seg-btn" aria-pressed={host === h} onClick={() => setHost(h)}>
              {t(`mcpHelp.remote.host.${h}` as MessageKey)}
            </button>
          ))}
        </div>
        <Cli commands={HOST_COMMANDS[host]} title="Terminal" />
        <p className="field-hint">{t(`mcpHelp.remote.hostNote.${host}` as MessageKey)}</p>
      </li>
      <li>
        <strong>{t("mcpHelp.remote.step2")}</strong>
        <form className="mcp-find-row" onSubmit={search}>
          <input
            className="input mono"
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              setFound(null);
            }}
            placeholder={t("mcpHelp.remote.placeholder")}
            aria-label={t("mcpHelp.remote.step2")}
            autoComplete="off"
            spellCheck={false}
          />
          <button type="submit" className="btn-primary" disabled={searching || mcpAddress(input) === null}>
            {searching ? <Spinner /> : null}
            {t(searching ? "mcpHelp.remote.searching" : "mcpHelp.remote.search")}
          </button>
        </form>
        <p className="field-hint">{t("mcpHelp.remote.addressHint")}</p>
        {found ? <FoundCard result={found} appNetwork={config.network} /> : null}
      </li>
      <li>
        <strong>{t("mcpHelp.remote.step3")}</strong>
        <ClientTabs client={client} setClient={setClient} />
        {snippet.file ? (
          <p className="field-hint">
            {t("mcpHelp.fileHint")} <code className="mono">{snippet.file}</code>
          </p>
        ) : null}
        <Cli
          commands={[snippet.text]}
          title={client === "claudeCode" ? "Terminal" : t("mcpHelp.config")}
          prompt={client === "claudeCode"}
        />
        <p className="field-hint">{t("mcpHelp.remote.tokenNote")}</p>
      </li>
      <li>
        <strong>{t("mcpHelp.remote.step4")}</strong>
        <p className="field-hint">
          {found?.ok && found.health.walletId
            ? t("mcpHelp.remote.step4Ready", { id: found.health.walletId })
            : t("mcpHelp.step3Text")}
        </p>
      </li>
    </ol>
  );
}

function FoundCard({ result, appNetwork }: { result: FindResult; appNetwork: string }) {
  const { t } = useI18n();
  if (!result.ok) {
    return (
      <div className="mcp-found is-error" role="alert">
        {t(`mcpHelp.remote.error.${result.reason}` as MessageKey)}
      </div>
    );
  }
  const h = result.health;
  return (
    <div className="mcp-found is-ok" role="status">
      <p className="mcp-found-title">
        {t("mcpHelp.remote.found")}
        {h.version ? <span className="mcp-found-version">v{h.version}</span> : null}
      </p>
      {!h.configured ? <p className="mcp-found-warn">{t("mcpHelp.remote.notConfigured")}</p> : null}
      {h.network && h.network !== appNetwork ? (
        <p className="mcp-found-warn">{t("mcpHelp.remote.otherNetwork", { server: h.network, app: appNetwork })}</p>
      ) : null}
      <dl className="mcp-found-facts">
        <dt>{t("mcpHelp.remote.url")}</dt>
        <dd className="mono">{result.address.mcp}</dd>
        {h.network ? (
          <>
            <dt>{t("mcpHelp.remote.network")}</dt>
            <dd>{h.network}</dd>
          </>
        ) : null}
        {h.agentAddress ? (
          <>
            <dt>{t("mcpHelp.remote.agent")}</dt>
            <dd className="mcp-found-agent">
              <span className="mono" title={h.agentAddress}>
                {shortAddress(h.agentAddress, 16, 8)}
              </span>
              <CopyButton text={h.agentAddress} />
            </dd>
          </>
        ) : null}
        <dt>{t("mcpHelp.remote.wallet")}</dt>
        <dd className={h.walletId ? "mono" : undefined}>{h.walletId ?? t("mcpHelp.remote.noWallet")}</dd>
      </dl>
      {h.agentAddress ? <p className="field-hint mcp-found-hint">{t("mcpHelp.remote.agentHint")}</p> : null}
    </div>
  );
}
