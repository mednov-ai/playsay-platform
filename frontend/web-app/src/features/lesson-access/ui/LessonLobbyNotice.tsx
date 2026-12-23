import { ChevronDown, ChevronUp, UserRoundPlus } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Button } from "../../../components/ui/button";
import { ApiError, isApiStatus } from "../../../shared/api/errors";
import { admitLessonGuest, approveLessonLobby, denyLessonLobby } from "../../../shared/api/lessonAccess";
import { useAppTranslation } from "../../../shared/i18n";
import { useLessonAdmissions } from "../hooks/useLessonAdmissions";

type RosterStudent = { subject: string; displayName?: string | null; username?: string | null };

/** Entry requests shown inside the classroom to the person who manages the lesson. */
export function LessonLobbyNotice({ lessonId, participants }: { lessonId: string; participants: RosterStudent[] }) {
  const { t } = useAppTranslation();
  const listId = useId();
  const { forget, overview, refresh } = useLessonAdmissions(lessonId);
  const [collapsed, setCollapsed] = useState(false);
  const [busyAttempt, setBusyAttempt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [selection, setSelection] = useState<Record<string, string>>({});
  const announced = useRef(new Set<string>());
  const noticeRef = useRef<HTMLElement>(null);
  const pending = overview?.pendingLobby ?? [];
  const visible = pending.length > 0;

  // The classroom reserves exactly this height, so that the strip never covers its controls.
  useLayoutEffect(() => {
    const notice = noticeRef.current;
    const shell = notice?.parentElement;
    if (!visible || !notice || !shell || typeof ResizeObserver === "undefined") return;
    const reserve = () => shell.style.setProperty("--playsay-lobby-notice-height", `${notice.offsetHeight}px`);
    reserve();
    const observer = new ResizeObserver(reserve);
    observer.observe(notice);
    return () => {
      observer.disconnect();
      shell.style.removeProperty("--playsay-lobby-notice-height");
    };
  }, [visible]);

  useEffect(() => {
    void refresh().catch(() => undefined);
  }, [refresh]);

  useEffect(() => {
    const arrived = pending.filter((entry) => !announced.current.has(entry.attemptId));
    announced.current = new Set(pending.map((entry) => entry.attemptId));
    if (arrived.length > 0) {
      setCollapsed(false);
      setAnnouncement(t("schedule.lessonAccessPanel.wantsToJoin", { name: arrived.map((entry) => entry.displayLabel).join(", ") }));
    } else if (pending.length === 0) {
      setAnnouncement("");
      setError(null);
    }
  }, [overview]);

  async function decide(attemptId: string, action: () => Promise<unknown>) {
    setBusyAttempt(attemptId);
    setError(null);
    try {
      await action();
      forget(attemptId);
    } catch (caught) {
      // Someone already decided on this request, or the guest has left.
      if (isApiStatus(caught, 404)) forget(attemptId);
      else setError(caught instanceof ApiError ? caught.message : t("schedule.lessonAccessPanel.error"));
    } finally {
      setBusyAttempt(null);
      void refresh().catch(() => undefined);
    }
  }

  return (
    <>
      <p className="sr-only" role="status">{announcement}</p>
      {visible ? (
        <section aria-label={t("schedule.lessonAccessPanel.requestsTitle", { count: pending.length })} className="playsay-lobby-notice" ref={noticeRef}>
          <button
            aria-controls={listId}
            aria-expanded={!collapsed}
            className="playsay-lobby-notice-toggle"
            onClick={() => setCollapsed((current) => !current)}
            type="button"
          >
            <UserRoundPlus aria-hidden="true" className="h-4 w-4" />
            <span>{t("schedule.lessonAccessPanel.requestsTitle", { count: pending.length })}</span>
            {collapsed ? <ChevronDown aria-hidden="true" className="h-4 w-4" /> : <ChevronUp aria-hidden="true" className="h-4 w-4" />}
          </button>
          {error ? <p className="playsay-lobby-notice-error" role="alert">{error}</p> : null}
          <ul hidden={collapsed} id={listId}>
            {collapsed ? null : pending.map((entry) => {
              const name = entry.displayLabel;
              const student = selection[entry.attemptId] ?? "";
              return (
                <li key={entry.attemptId}>
                  <p>
                    <strong>{name}</strong>
                    {entry.guest ? (
                      <span>{t(entry.kickedGuestRetry ? "schedule.lessonAccessPanel.guestRetryBadge" : "schedule.lessonAccessPanel.guestBadge")}</span>
                    ) : null}
                  </p>
                  {entry.guest ? null : (
                    <select
                      aria-label={t("schedule.lessonAccessPanel.mapStudent")}
                      className="playsay-input"
                      onChange={(event) => setSelection((current) => ({ ...current, [entry.attemptId]: event.target.value }))}
                      value={student}
                    >
                      <option value="">{t("schedule.lessonAccessPanel.chooseStudent")}</option>
                      {participants.map((participant) => (
                        <option key={participant.subject} value={participant.subject}>
                          {participant.displayName ?? participant.username ?? participant.subject}
                        </option>
                      ))}
                    </select>
                  )}
                  <div>
                    {entry.guest ? (
                      <Button
                        aria-label={t("schedule.lessonAccessPanel.admitGuestNamed", { name })}
                        disabled={busyAttempt !== null}
                        onClick={() => void decide(entry.attemptId, () => admitLessonGuest(lessonId, entry.attemptId))}
                        type="button"
                      >{t("schedule.lessonAccessPanel.letIn")}</Button>
                    ) : (
                      <Button
                        aria-label={t("schedule.lessonAccessPanel.approveNamed", { name })}
                        disabled={busyAttempt !== null || !student}
                        onClick={() => void decide(entry.attemptId, () => approveLessonLobby(lessonId, entry.attemptId, student))}
                        type="button"
                      >{t("schedule.lessonAccessPanel.letIn")}</Button>
                    )}
                    <Button
                      aria-label={t("schedule.lessonAccessPanel.denyNamed", { name })}
                      disabled={busyAttempt !== null}
                      onClick={() => void decide(entry.attemptId, () => denyLessonLobby(lessonId, entry.attemptId))}
                      type="button"
                      variant="outline"
                    >{t("schedule.lessonAccessPanel.deny")}</Button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
    </>
  );
}
