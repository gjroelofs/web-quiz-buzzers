import { useEffect, useRef } from "react";

/** Requests a screen wake lock while `enabled` is true. Re-acquires after visibility change (e.g. app switch). */
export function useWakeLock(enabled: boolean) {
  const lock = useRef<WakeLockSentinel | null>(null);

  useEffect(() => {
    if (!enabled || !("wakeLock" in navigator)) return;

    const acquire = () => {
      navigator.wakeLock.request("screen").then((sentinel) => {
        lock.current = sentinel;
      }).catch(() => {/* not available */});
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") acquire();
    };

    acquire();
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      lock.current?.release();
      lock.current = null;
    };
  }, [enabled]);
}
