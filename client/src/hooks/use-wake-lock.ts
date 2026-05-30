import { useEffect, useRef } from "react";

// Minimal webm video (silent, ~1s) that loops to prevent screen sleep.
// This is the approach NoSleep.js uses internally but we control it directly.
const WEBM_SRC = "data:video/webm;base64,GkXfo0AgQoaBAUL3gQFC8oEEQvOBCEKCQAR3ZWJtQoeBAkKFgQIYU4BnQI0VSalmQCgq17FAAw9CQE2AQAZ3aGFtbXlXQUAGd2hhbW15RIlACECPQAAAAAAAFlSua0AxrkAu14EBY8WBAZyBACK1nEADdW5markup";

// More compatible: use a tiny canvas-captured MediaStream as video source
function createWakeLockVideo(): HTMLVideoElement {
  const video = document.createElement("video");
  video.setAttribute("playsinline", "");
  video.setAttribute("muted", "");
  video.muted = true;
  video.loop = true;
  video.style.position = "fixed";
  video.style.top = "0";
  video.style.left = "0";
  video.style.width = "1px";
  video.style.height = "1px";
  video.style.opacity = "0.01";
  video.style.pointerEvents = "none";
  video.style.zIndex = "-1";

  // Create a tiny canvas stream as the video source — works on all browsers
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext("2d")!;
  ctx.fillRect(0, 0, 1, 1);
  const stream = canvas.captureStream(1); // 1 fps
  video.srcObject = stream;

  return video;
}

/** Keep screen on: uses native Wake Lock API if available (HTTPS + supported browser), otherwise falls back to a looping video trick (works over HTTP / Firefox Android). */
export function useWakeLock(enabled: boolean) {
  const lock = useRef<WakeLockSentinel | null>(null);
  const video = useRef<HTMLVideoElement | null>(null);
  const activated = useRef(false);

  useEffect(() => {
    if (!enabled) return;

    const hasNative = "wakeLock" in navigator && window.isSecureContext;

    if (hasNative) {
      const acquire = () => {
        navigator.wakeLock.request("screen").then((s) => { lock.current = s; }).catch(() => {});
      };
      const onVis = () => { if (document.visibilityState === "visible") acquire(); };
      acquire();
      document.addEventListener("visibilitychange", onVis);
      return () => {
        document.removeEventListener("visibilitychange", onVis);
        lock.current?.release();
        lock.current = null;
      };
    }

    // Fallback: looping video via canvas stream — must start from user gesture
    const el = createWakeLockVideo();
    video.current = el;
    document.body.appendChild(el);

    const activate = () => {
      if (activated.current) return;
      el.play().then(() => { activated.current = true; }).catch(() => {});
    };

    // Try immediately (may work if already had interaction)
    activate();

    // Also listen for next interaction
    document.addEventListener("click", activate);
    document.addEventListener("touchstart", activate);

    // Re-play on visibility change (some browsers pause background videos)
    const onVis = () => {
      if (document.visibilityState === "visible") {
        el.play().catch(() => {});
      }
    };
    document.addEventListener("visibilitychange", onVis);

    return () => {
      document.removeEventListener("click", activate);
      document.removeEventListener("touchstart", activate);
      document.removeEventListener("visibilitychange", onVis);
      el.pause();
      el.srcObject = null;
      el.remove();
      video.current = null;
      activated.current = false;
    };
  }, [enabled]);
}
