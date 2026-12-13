import { type createWallet, waitForTx } from "agent-wallet-sdk";
import { createContext, type ReactNode, useCallback, useContext, useRef, useState } from "react";

import { type DescribedError, describeError } from "../lib/errors";
import { markSpent } from "../lib/spent";
import { useSession } from "./session";

// Every transaction goes through here: building → signing in the owner's
// wallet → submitted (hash) → confirmed (in a block), with a readable error
// at the step that failed. The SDK builds; the connected CIP-30 wallet signs;
// the chain provider submits.

export type BuiltTx = Awaited<ReturnType<typeof createWallet>>["built"];

export type TxPhase = "building" | "signing" | "submitting" | "confirming" | "confirmed";

export type TxRequest = {
  title: string;
  /** One line under the title (payee, amount, …). */
  subtitle?: string;
  build(): Promise<BuiltTx>;
  /** An address whose UTxOs must show the tx before it counts as confirmed. */
  waitAddress?(built: BuiltTx): string | undefined;
  onConfirmed?(txHash: string): void;
};

export type TxState = {
  request: TxRequest;
  phase: TxPhase;
  error: DescribedError | null;
  txHash: string | null;
  /** 0, then +1 on every restart. */
  attempt: number;
};

type TxApi = {
  current: TxState | null;
  run(request: TxRequest): void;
  retry(): void;
  close(): void;
  /**
   * Abandon the transaction in progress. Before it is submitted nothing reaches
   * the chain (a signature that arrives later is discarded); once submitted it
   * cannot be undone, and this only stops following it.
   */
  cancel(): void;
  /**
   * Start the transaction in progress over (build and ask for the signature
   * again), for a wallet that lost the request: its window shows nothing and
   * the old request never answers. Only before it is submitted; a signature
   * that still arrives for the old one is discarded, never submitted.
   */
  restart(): void;
  busy: boolean;
  /** True while cancelling still prevents the tx from reaching the chain. */
  cancellable: boolean;
};

const Ctx = createContext<TxApi | null>(null);

/**
 * Build, retrying twice when the wallet's state UTxO is not found: right after
 * a transaction moves it, the provider's index can lag a block behind and
 * report the wallet as closed for a few seconds.
 */
async function buildWithLagRetry(request: TxRequest): Promise<BuiltTx> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await request.build();
    } catch (error) {
      if (attempt >= 2 || describeError(error).key !== "walletClosed") throw error;
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}

export function TxProvider({ children }: { children: ReactNode }) {
  const { provider } = useSession();
  const [current, setCurrent] = useState<TxState | null>(null);
  const built = useRef<BuiltTx | null>(null);
  // The run being executed (one per start or restart); a cancelled or
  // replaced one is no longer here, and whatever it was waiting for is ignored.
  const active = useRef<object | null>(null);

  const execute = useCallback(
    async (request: TxRequest, from: TxPhase) => {
      let phase: TxPhase = from;
      const runToken = {};
      active.current = runToken;
      const live = () => active.current === runToken;
      const set = (patch: Partial<TxState>) =>
        setCurrent((s) => (s && s.request === request ? { ...s, ...patch } : s));
      try {
        if (phase === "building" || phase === "signing") {
          phase = "building";
          set({ phase, error: null });
          built.current = null;
          const tx = await buildWithLagRetry(request);
          if (!live()) return;
          phase = "signing";
          set({ phase });
          await tx.sign();
          // Cancelled while the wallet was open: never submit it.
          if (!live()) return;
          built.current = tx;
          phase = "submitting";
        }
        const tx = built.current!;
        if (phase === "submitting") {
          set({ phase, error: null, txHash: tx.txHash });
          try {
            await tx.submit();
          } catch (submitError) {
            // The submit call can fail after the network took the bytes (an
            // answer lost on the way back). Before reporting an error, look
            // for the transaction on chain for a while: if it is there, it was
            // sent. The hash is the body's, so this is the same transaction.
            if (!live()) return;
            // REJECTED: the ledger refused it and it is not on chain (Mesh checks).
            if ((submitError as { code?: string } | null)?.code === "REJECTED") throw submitError;
            set({ phase: "confirming", error: null, txHash: tx.txHash });
            const landed = await waitForTx(provider, tx.txHash, request.waitAddress?.(tx), 90_000).then(
              () => true,
              () => false,
            );
            if (!landed) throw submitError;
          }
          // Taken by the network: its inputs are gone, whatever the wallet still lists.
          markSpent(tx.inputs);
          phase = "confirming";
        }
        set({ phase: "confirming", error: null, txHash: tx.txHash });
        await waitForTx(provider, tx.txHash, request.waitAddress?.(tx));
        if (!live()) return;
        set({ phase: "confirmed" });
        request.onConfirmed?.(tx.txHash);
      } catch (error) {
        if (!live()) return;
        set({ phase, error: describeError(error) });
      }
    },
    [provider],
  );

  const run = useCallback(
    (request: TxRequest) => {
      setCurrent({ request, phase: "building", error: null, txHash: null, attempt: 0 });
      void execute(request, "building");
    },
    [execute],
  );

  const retry = useCallback(() => {
    if (!current || !current.error) return;
    void execute(current.request, current.phase);
  }, [current, execute]);

  const close = useCallback(() => {
    setCurrent(null);
    built.current = null;
  }, []);

  const cancel = useCallback(() => {
    active.current = null;
    setCurrent(null);
    built.current = null;
  }, []);

  const restart = useCallback(() => {
    if (!current || (current.phase !== "building" && current.phase !== "signing")) return;
    built.current = null;
    setCurrent({ request: current.request, phase: "building", error: null, txHash: null, attempt: current.attempt + 1 });
    void execute(current.request, "building");
  }, [current, execute]);

  const busy = current !== null && current.error === null && current.phase !== "confirmed";
  const cancellable = busy && (current.phase === "building" || current.phase === "signing");
  return (
    <Ctx.Provider value={{ current, run, retry, close, cancel, restart, busy, cancellable }}>{children}</Ctx.Provider>
  );
}

export function useTx(): TxApi {
  const value = useContext(Ctx);
  if (!value) throw new Error("useTx outside TxProvider");
  return value;
}
