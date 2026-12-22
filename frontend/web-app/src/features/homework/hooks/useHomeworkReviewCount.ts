import { useEffect, useState } from "react";
import { fetchHomeworkReviewCount } from "../../../shared/api/playsay";
import { subscribeHomeworkAssignmentChanges } from "../model/homeworkRealtime";

const fallbackRefreshMs = 60_000;

/** How many submitted works wait for this teacher. Refreshes on homework events, on return to the page and periodically. */
export function useHomeworkReviewCount(enabled: boolean, userKey?: string | null): number {
  const [count, setCount] = useState(0);

  useEffect(() => {
    if (!enabled) {
      setCount(0);
      return undefined;
    }
    let cancelled = false;
    const refresh = () => {
      fetchHomeworkReviewCount()
        .then((next) => { if (!cancelled) setCount(next); })
        .catch(() => undefined);
    };
    const refreshWhenVisible = () => { if (document.visibilityState === "visible") refresh(); };

    refresh();
    const unsubscribe = subscribeHomeworkAssignmentChanges(refresh);
    const intervalId = window.setInterval(refreshWhenVisible, fallbackRefreshMs);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      cancelled = true;
      unsubscribe();
      window.clearInterval(intervalId);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [enabled, userKey]);

  return count;
}
