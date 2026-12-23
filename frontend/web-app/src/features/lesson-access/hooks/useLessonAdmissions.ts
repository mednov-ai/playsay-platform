import { useCallback, useEffect, useRef, useState } from "react";
import { fetchLessonAdmissions, type LessonAdmissionOverview } from "../../../shared/api/lessonAccess";
import { isApiStatus } from "../../../shared/api/errors";
import { LESSON_LOBBY_CHANGED_EVENT } from "../model/lobbyEvent";

/** Fallback for a missed realtime message; also bounds how late a request can appear. */
const ADMISSIONS_POLL_MS = 5000;

/**
 * Entry requests and admissions of one lesson for its manager, shared by the preparation screen and
 * the classroom. Refreshes on `lesson.lobby.changed` and polls in case the event was missed.
 */
export function useLessonAdmissions(lessonId: string, onLoaded?: (next: LessonAdmissionOverview) => void) {
  const [overview, setOverview] = useState<LessonAdmissionOverview | null>(null);
  const requestRef = useRef(0);
  const forbiddenRef = useRef(false);
  const onLoadedRef = useRef(onLoaded);
  onLoadedRef.current = onLoaded;

  /** Rejects when loading fails; the last known overview stays on screen. */
  const refresh = useCallback(async () => {
    const request = ++requestRef.current;
    try {
      const next = await fetchLessonAdmissions(lessonId);
      // An answer that a newer request has overtaken may still list a decided entry.
      if (request !== requestRef.current) return;
      forbiddenRef.current = false;
      onLoadedRef.current?.(next);
      setOverview(next);
    } catch (caught) {
      if (request === requestRef.current && (isApiStatus(caught, 403) || isApiStatus(caught, 404))) {
        forbiddenRef.current = true;
        setOverview(null);
      }
      throw caught;
    }
  }, [lessonId]);

  /** Hides a decided request at once, before the next answer from the server. */
  const forget = useCallback((attemptId: string) => {
    requestRef.current += 1;
    setOverview((current) => current && {
      ...current,
      pendingLobby: current.pendingLobby.filter((entry) => entry.attemptId !== attemptId),
    });
  }, []);

  useEffect(() => {
    forbiddenRef.current = false;
    setOverview(null);
    const refreshQuietly = () => {
      if (!forbiddenRef.current) void refresh().catch(() => undefined);
    };
    const onLobbyChanged = (event: Event) => {
      if ((event as CustomEvent<string>).detail === lessonId) refreshQuietly();
    };
    const timer = window.setInterval(refreshQuietly, ADMISSIONS_POLL_MS);
    window.addEventListener(LESSON_LOBBY_CHANGED_EVENT, onLobbyChanged);
    window.addEventListener("online", refreshQuietly);
    return () => {
      // Answers for the previous lesson must not land on the next one.
      requestRef.current += 1;
      window.clearInterval(timer);
      window.removeEventListener(LESSON_LOBBY_CHANGED_EVENT, onLobbyChanged);
      window.removeEventListener("online", refreshQuietly);
    };
  }, [lessonId, refresh]);

  return { forget, overview, refresh };
}
