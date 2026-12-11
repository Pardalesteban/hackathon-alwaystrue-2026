import { type ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { useI18n } from "../app/i18n";
import { useSession } from "../app/session";
import { formatAda, shortHash } from "../lib/format";
import { txUrl } from "../lib/links";
import type { MessageKey } from "../i18n";
import { Close, Copy } from "./Icons";

// Small shared pieces of the visual system.

export type StampKind = "aprobado" | "rechazado" | "automatico" | "pendiente" | "bloqueado";

export function Stamp({ kind, children, seal }: { kind: StampKind; children: ReactNode; seal?: boolean }) {
  return <span className={`${seal ? "stamp-seal" : "stamp"} stamp--${kind}`}>{children}</span>;
}

/** Lovelace as ADA, tabular. */
export function Ada({ lovelace, unit = true, minDecimals }: { lovelace: bigint; unit?: boolean; minDecimals?: number }) {
  const { locale, t } = useI18n();
  return (
    <span className="tabular">
      {formatAda(lovelace, locale, minDecimals)}
      {unit ? ` ${t("common.ada")}` : ""}
    </span>
  );
}

/** A tx hash: a Cardanoscan link (when the network has one), else the hash. */
export function TxLink({ hash, prefix = "" }: { hash: string; prefix?: string }) {
  const { config } = useSession();
  const url = txUrl({ network: config.network, devnet: config.devnet }, hash);
  const label = `${prefix}${shortHash(hash)}`;
  if (!url) return <span className="tx-link mono">{label}</span>;
  return (
    <a className="tx-link" href={url} target="_blank" rel="noreferrer noopener" title={hash}>
      {label} ↗
    </a>
  );
}

export function CopyButton({ text, label, className = "btn-ghost-sm" }: { text: string; label?: string; className?: string }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={className}
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      {copied ? t("panel.copied") : (label ?? t("common.copy"))}
    </button>
  );
}

export function CopyChip({ text, display, title }: { text: string; display: string; title: string }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="addr-chip mono"
      title={title}
      onClick={() =>
        void navigator.clipboard?.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        })
      }
    >
      {copied ? t("panel.copied") : display}
      <Copy />
    </button>
  );
}

/** A dialog over a dimmed backdrop; Escape and the backdrop close it. */
export function Modal({
  labelledBy,
  onClose,
  children,
  className = "action-modal",
}: {
  labelledBy: string;
  onClose?: () => void;
  children: ReactNode;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>("button, input, a")?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose?.();
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      previous?.focus?.();
    };
  }, [onClose]);
  // Rendered into <body>: an ancestor with a filter or transform (the sticky,
  // blurred top bar) would otherwise become the backdrop's containing block.
  return createPortal(
    <div
      className="modal-backdrop open"
      role="dialog"
      aria-modal="true"
      aria-labelledby={labelledBy}
      onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}
    >
      <div className={className} ref={ref}>
        {children}
      </div>
    </div>,
    document.body,
  );
}

export function CloseButton({ onClick, label }: { onClick(): void; label: string }) {
  return (
    <button type="button" className="modal-close" onClick={onClick} aria-label={label}>
      <Close />
    </button>
  );
}

/** A shell command in the dark CLI box. */
/** Terminal commands with a copy button; `copyText` (default: the commands) is what gets copied. */
export function Cli({
  commands,
  title,
  note,
  copyText,
  prompt = true,
}: {
  commands: string[];
  title?: string;
  note?: string;
  copyText?: string;
  /** Show the "$" prompt (off for file contents). */
  prompt?: boolean;
}) {
  return (
    <div className="cli-box">
      {title ? (
        <div className="cli-head">
          <span>{title}</span>
          <CopyButton text={copyText ?? commands.join("\n")} className="btn-on-dark-sm" />
        </div>
      ) : null}
      {commands.map((c) => (
        <p className="cli-cmd" key={c}>
          {prompt ? <span className="cli-prompt">$</span> : null}
          {c}
        </p>
      ))}
      {note ? <p className="cli-note">{note}</p> : null}
    </div>
  );
}

export function Spinner() {
  return <span className="mini-spin" aria-hidden="true" />;
}

/** A loading line with a spinner. */
export function Loading({ label }: { label: string }) {
  return (
    <div className="skel-status" role="status" aria-live="polite">
      <Spinner />
      {label}
    </div>
  );
}

/** A failed read, with retry and the technical detail. */
export function ErrorCard({
  titleKey,
  textKey,
  vars,
  detail,
  onRetry,
}: {
  titleKey: MessageKey;
  textKey: MessageKey;
  vars?: Record<string, string>;
  detail?: string;
  onRetry?: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="sys-blocking-card" role="alert">
      <div className="sys-blocking-stripe" />
      <div className="sys-blocking-body">
        <Stamp kind="rechazado">{t("tx.tag.error")}</Stamp>
        <h2 className="sys-title">{t(titleKey, vars)}</h2>
        <p className="sys-desc">{t(textKey, vars)}</p>
        {detail ? (
          <details>
            <summary className="field-hint">{t("system.detail")}</summary>
            <pre className="cli-note mono" style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
              {detail}
            </pre>
          </details>
        ) : null}
        {onRetry ? (
          <div className="sys-actions">
            <button type="button" className="btn btn-primary" onClick={onRetry}>
              {t("system.retry")}
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
