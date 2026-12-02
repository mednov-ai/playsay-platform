import { useCallback, useEffect, useRef, useState } from "react";
import {
  fetchVocabularyOverview,
  openVocabularySocket,
  type VocabularyEntry,
  type VocabularyRealtimeMessage,
} from "../../../shared/api/playsay";

export type LessonVocabularyState = {
  lessonEntries: VocabularyEntry[];
  recentEntries: VocabularyEntry[];
  lessonTotal: number;
  loading: boolean;
  loaded: boolean;
  loadError: boolean;
  reconnecting: boolean;
  /** Entry changed by the last realtime event, for a short highlight. */
  changedEntryId: string | null;
  refresh: () => Promise<void>;
  /** Shows a confirmed change of one entry before the realtime echo arrives. */
  replaceEntry: (entry: VocabularyEntry) => void;
};

const RECONNECT_DELAY_MS = 2_000;

/**
 * Lesson vocabulary of one learner: the lesson-first overview plus a realtime subscription that reloads it
 * after every entry change and after each reconnect. Inactive (enabled=false) it neither loads nor subscribes.
 */
export function useLessonVocabulary({
  enabled,
  lessonId,
  lessonLimit,
  limit,
  ownerSubject,
}: {
  enabled: boolean;
  lessonId?: string;
  lessonLimit?: number;
  limit: number;
  ownerSubject?: string;
}): LessonVocabularyState {
  const [lessonEntries, setLessonEntries] = useState<VocabularyEntry[]>([]);
  const [recentEntries, setRecentEntries] = useState<VocabularyEntry[]>([]);
  const [lessonTotal, setLessonTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [changedEntryId, setChangedEntryId] = useState<string | null>(null);
  const requestRef = useRef(0);
  const active = enabled && Boolean(ownerSubject) && Boolean(lessonId);

  const refresh = useCallback(async () => {
    if (!active) return;
    const request = ++requestRef.current;
    setLoading(true);
    setLoadError(false);
    try {
      const overview = await fetchVocabularyOverview(ownerSubject, lessonId, limit, lessonLimit);
      if (request !== requestRef.current) return;
      setLessonEntries(overview.lessonEntries);
      setRecentEntries(overview.recentEntries);
      setLessonTotal(overview.lessonTotal ?? overview.lessonEntries.length);
      setLoaded(true);
    } catch {
      if (request === requestRef.current) setLoadError(true);
    } finally {
      if (request === requestRef.current) setLoading(false);
    }
  }, [active, lessonId, lessonLimit, limit, ownerSubject]);

  const replaceEntry = useCallback((entry: VocabularyEntry) => {
    const swap = (entries: VocabularyEntry[]) => entries.map((item) => (item.id === entry.id ? entry : item));
    setLessonEntries(swap);
    setRecentEntries(swap);
  }, []);

  useEffect(() => {
    if (active) return;
    requestRef.current += 1;
    setLessonEntries([]);
    setRecentEntries([]);
    setLessonTotal(0);
    setLoaded(false);
    setLoadError(false);
    setLoading(false);
    setReconnecting(false);
  }, [active, lessonId, ownerSubject]);

  useEffect(() => {
    if (!active) return undefined;
    void refresh();
    let stopped = false;
    let socket: WebSocket | null = null;
    let reconnectTimer: number | null = null;

    async function connect() {
      const nextSocket = await openVocabularySocket();
      if (stopped || !nextSocket) {
        nextSocket?.close();
        return;
      }
      socket = nextSocket;
      nextSocket.onopen = () => {
        setReconnecting(false);
        nextSocket.send(JSON.stringify({ type: "vocabulary.subscribe", ownerSubject, lessonId }));
      };
      nextSocket.onmessage = (event) => {
        let message: VocabularyRealtimeMessage;
        try {
          message = JSON.parse(event.data as string) as VocabularyRealtimeMessage;
        } catch {
          return;
        }
        if (message.type?.startsWith("vocabulary.entry.")) {
          if (message.ownerSubject && message.ownerSubject !== ownerSubject) return;
          setChangedEntryId(message.entry?.id ?? null);
          void refresh();
        }
        if (message.type === "vocabulary.subscribed") void refresh();
      };
      nextSocket.onerror = () => nextSocket.close();
      nextSocket.onclose = () => {
        if (stopped) return;
        setReconnecting(true);
        reconnectTimer = window.setTimeout(() => {
          reconnectTimer = null;
          void connect();
        }, RECONNECT_DELAY_MS);
      };
    }

    void connect();
    return () => {
      stopped = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      socket?.close();
    };
  }, [active, lessonId, ownerSubject, refresh]);

  useEffect(() => {
    if (!changedEntryId) return undefined;
    const timer = window.setTimeout(() => setChangedEntryId(null), 1_400);
    return () => window.clearTimeout(timer);
  }, [changedEntryId]);

  return { lessonEntries, recentEntries, lessonTotal, loading, loaded, loadError, reconnecting, changedEntryId, refresh, replaceEntry };
}
