import { useCallback, useEffect, useRef } from "react";

/** A longer pause says nothing about how hard the word was. */
const MAX_ANSWER_DURATION_MS = 120_000;

/** Time the exercise was actually visible, restarted whenever [key] changes. */
export function useActiveDuration(key: string): () => number {
  const elapsed = useRef(0);
  const visibleSince = useRef<number | null>(null);

  const read = useCallback(() => {
    const current = visibleSince.current === null ? 0 : performance.now() - visibleSince.current;
    return Math.min(MAX_ANSWER_DURATION_MS, Math.round(elapsed.current + current));
  }, []);

  useEffect(() => {
    elapsed.current = 0;
    visibleSince.current = document.visibilityState === "hidden" ? null : performance.now();
    function onVisibilityChange() {
      if (document.visibilityState === "hidden") {
        elapsed.current = read();
        visibleSince.current = null;
      } else visibleSince.current ??= performance.now();
    }
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [key, read]);

  return read;
}
