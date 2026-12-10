import { type createWallet, waitForTx } from "agent-wallet-sdk";
import { createContext, type ReactNode, useCallback, useContext, useRef, useState } from "react";

import { type DescribedError, describeError } from "../lib/errors";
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
};

type TxApi = {
  current: TxState | null;
  run(request: TxRequest): void;
  retry(): void;
  close(): void;
  busy: boolean;
};

const Ctx = createContext<TxApi | null>(null);

export function TxProvider({ children }: { children: ReactNode }) {
  const { provider } = useSession();
  const [current, setCurrent] = useState<TxState | null>(null);
  const built = useRef<BuiltTx | null>(null);

  const execute = useCallback(
    async (request: TxRequest, from: TxPhase) => {
      let phase: TxPhase = from;
      const set = (patch: Partial<TxState>) =>
        setCurrent((s) => (s && s.request === request ? { ...s, ...patch } : s));
      try {
        if (phase === "building" || phase === "signing") {
          phase = "building";
          set({ phase, error: null });
          built.current = null;
          const tx = await request.build();
          phase = "signing";
          set({ phase });
          await tx.sign();
          built.current = tx;
          phase = "submitting";
        }
        const tx = built.current!;
        if (phase === "submitting") {
          set({ phase, error: null, txHash: tx.txHash });
          await tx.submit();
          phase = "confirming";
        }
        set({ phase: "confirming", error: null, txHash: tx.txHash });
        await waitForTx(provider, tx.txHash, request.waitAddress?.(tx));
        set({ phase: "confirmed" });
        request.onConfirmed?.(tx.txHash);
      } catch (error) {
        set({ phase, error: describeError(error) });
      }
    },
    [provider],
  );

  const run = useCallback(
    (request: TxRequest) => {
      setCurrent({ request, phase: "building", error: null, txHash: null });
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

  const busy = current !== null && current.error === null && current.phase !== "confirmed";
  return <Ctx.Provider value={{ current, run, retry, close, busy }}>{children}</Ctx.Provider>;
}

export function useTx(): TxApi {
  const value = useContext(Ctx);
  if (!value) throw new Error("useTx outside TxProvider");
  return value;
}
