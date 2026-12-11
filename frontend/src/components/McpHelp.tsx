import { useState } from "react";

import { useI18n } from "../app/i18n";
import type { MessageKey } from "../i18n";
import { Help } from "./Icons";
import { Cli, CloseButton, Modal } from "./ui";

// How to connect the Agent Wallet MCP server to each AI client. The server is
// the same for all of them (stdio: `node <repo>/mcp/dist/index.js`); only where
// each client keeps its MCP configuration changes. The web app cannot know the
// repo's folder: commands run from the repo root use $PWD, config files take
// the absolute path that `just agent` prints.

type Client = "claudeCode" | "claudeDesktop" | "codex" | "cursor" | "vscode" | "gemini" | "other";

const CLIENTS: Client[] = ["claudeCode", "claudeDesktop", "codex", "cursor", "vscode", "gemini", "other"];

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
  vscode: {
    file: "MCP: Open User Configuration (mcp.json)",
    commands: [
      `{
  "servers": {
    "agent-wallet": {
      "type": "stdio",
      "command": "node",
      "args": ["${SERVER}"]
    }
  }
}`,
    ],
  },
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
  const [client, setClient] = useState<Client>("claudeCode");
  const snippet = SNIPPETS[client];
  return (
    <Modal labelledBy="mcp-help-title" onClose={onClose} className="action-modal mcp-help-modal">
      <div className="mcp-help-head">
        <h3 id="mcp-help-title">{t("mcpHelp.title")}</h3>
        <CloseButton onClick={onClose} label={t("tx.close")} />
      </div>
      <p>{t("mcpHelp.intro")}</p>

      <ol className="mcp-help-steps">
        <li>
          <strong>{t("mcpHelp.step1")}</strong>
          <Cli commands={["just build", "just agent"]} title="Terminal" note={t("mcpHelp.step1Note")} />
        </li>
        <li>
          <strong>{t("mcpHelp.step2")}</strong>
          <div className="segmented-row mcp-help-clients" role="group" aria-label={t("mcpHelp.step2")}>
            {CLIENTS.map((c) => (
              <button key={c} type="button" className="seg-btn" aria-pressed={client === c} onClick={() => setClient(c)}>
                {t(`mcpHelp.client.${c}` as MessageKey)}
              </button>
            ))}
          </div>
          {snippet.file ? (
            <p className="field-hint">
              {t("mcpHelp.fileHint")} <code className="mono">{snippet.file}</code>
            </p>
          ) : null}
          <Cli
            commands={snippet.commands}
            title={client === "claudeCode" ? "Terminal" : t("mcpHelp.config")}
            prompt={client === "claudeCode"}
            note={t(`mcpHelp.note.${client}` as MessageKey)}
          />
        </li>
        <li>
          <strong>{t("mcpHelp.step3")}</strong>
          <p className="field-hint">{t("mcpHelp.step3Text")}</p>
        </li>
      </ol>
      <p className="field-hint">{t("mcpHelp.verify")}</p>
    </Modal>
  );
}
