import { useEffect, useState } from "react";
import {
  openMyHomeworkAttempt,
  signalMyHomeworkAttempt,
  type HomeworkAttemptSession,
} from "../../../shared/api/playsay";
import { HTML_GAME_ACTIVITY_EVENT } from "../../materials/ui/blocks/HtmlGameFrame";

export type HomeworkAttemptTotals = {
  activeSeconds: number;
  gameActiveSeconds: number;
  gameThresholdSeconds: number;
};

const initialTotals: HomeworkAttemptTotals = { activeSeconds: 0, gameActiveSeconds: 0, gameThresholdSeconds: 30 };
const actionEvents = ["pointerdown", "keydown", "touchstart"] as const;
const presenceEvents = ["pointermove", "wheel", "scroll"] as const;
const minimumFinalGapMs = 5_000;

/**
 * Tells the server that the learner is really working on the open homework.
 * Signals go out only while the page is visible and the learner was active recently;
 * the server measures the time itself, so nothing here can inflate it.
 */
export function useHomeworkAttemptSignals(assignmentId: string | null): HomeworkAttemptTotals {
  const [totals, setTotals] = useState<HomeworkAttemptTotals>(initialTotals);

  useEffect(() => {
    setTotals(initialTotals);
    if (!assignmentId) return undefined;

    let closed = false;
    let session: HomeworkAttemptSession | null = null;
    let timer: number | undefined;
    let actions = 0;
    let lastActivityAt = Date.now();
    let lastSignalAt = Date.now();
    let lastGameAt = 0;
    let gameBlockId: string | null = null;

    const markPresence = () => { lastActivityAt = Date.now(); };
    const markAction = () => { lastActivityAt = Date.now(); actions += 1; };
    const markGame = (event: Event) => {
      const blockId = (event as CustomEvent<{ blockId?: unknown }>).detail?.blockId;
      if (typeof blockId !== "string") return;
      lastGameAt = Date.now();
      lastActivityAt = lastGameAt;
      gameBlockId = blockId;
      actions += 1;
    };

    const signal = (final = false) => {
      if (!session) return;
      const now = Date.now();
      const active = now - lastActivityAt <= session.idleTimeoutSeconds * 1_000;
      if (!active || (!final && document.visibilityState !== "visible")) return;
      if (final && (now - lastSignalAt < minimumFinalGapMs || lastActivityAt <= lastSignalAt)) return;
      const input = { actions, gameBlockId: lastGameAt >= lastSignalAt ? gameBlockId : null };
      actions = 0;
      lastSignalAt = now;
      signalMyHomeworkAttempt(assignmentId, session.sessionId, input, undefined, final)
        .then((result) => {
          if (!closed) setTotals((current) => ({ ...current, ...result }));
        })
        .catch(() => undefined);
    };

    openMyHomeworkAttempt(assignmentId)
      .then((opened) => {
        if (closed) return;
        session = opened;
        lastSignalAt = Date.now();
        setTotals({
          activeSeconds: opened.activeSeconds,
          gameActiveSeconds: opened.gameActiveSeconds,
          gameThresholdSeconds: opened.gameThresholdSeconds,
        });
        timer = window.setInterval(signal, opened.signalIntervalSeconds * 1_000);
      })
      .catch(() => undefined);

    const leave = () => signal(true);
    actionEvents.forEach((name) => document.addEventListener(name, markAction, { capture: true, passive: true }));
    presenceEvents.forEach((name) => document.addEventListener(name, markPresence, { capture: true, passive: true }));
    document.addEventListener(HTML_GAME_ACTIVITY_EVENT, markGame);
    window.addEventListener("pagehide", leave);

    return () => {
      leave();
      closed = true;
      window.clearInterval(timer);
      actionEvents.forEach((name) => document.removeEventListener(name, markAction, { capture: true }));
      presenceEvents.forEach((name) => document.removeEventListener(name, markPresence, { capture: true }));
      document.removeEventListener(HTML_GAME_ACTIVITY_EVENT, markGame);
      window.removeEventListener("pagehide", leave);
    };
  }, [assignmentId]);

  return totals;
}
