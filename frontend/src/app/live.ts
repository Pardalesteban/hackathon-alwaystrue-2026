import { useEffect, useRef } from "react";

// Keeps what the page shows in step with the chain without reloading: runs
// `refresh` every `intervalMs` while the page is visible, and at once when it
// becomes visible or focused again. One run at a time; errors are the
// callback's to handle (a failed background refresh keeps what is shown).

/** How often the open wallet and the owner's balance are re-read. */
export const LIVE_INTERVAL_MS = 15_000;

export function useLiveRefresh(refresh: () => unknown, enabled: boolean, intervalMs = LIVE_INTERVAL_MS): void {
  const latest = useRef(refresh);
  latest.current = refresh;
  useEffect(() => {
    if (!enabled) return;
    let running = false;
    const tick = async () => {
      if (running || document.visibilityState !== "visible") return;
      running = true;
      try {
        await latest.current();
      } catch {
        // kept as shown; the next tick tries again
      } finally {
        running = false;
      }
    };
    const timer = setInterval(() => void tick(), intervalMs);
    const onVisible = () => {
      if (document.visibilityState === "visible") void tick();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [enabled, intervalMs]);
}
