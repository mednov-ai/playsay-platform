import { useState } from "react";
import type { LessonRoomSession } from "../model/session";
import { serverClockSynchronized } from "../../../shared/lib/serverClock";
import { useAppTranslation } from "../../../shared/i18n";

/** The offer opens when the lesson ends on schedule: the last ten minutes before each access deadline (server rule). */
export const LESSON_EXTENSION_OFFER_MS = 600_000;

function countdown(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function LessonExtensionOffer({ session, nowMs, onExtend, canManageSchedule = false }: {
  session: LessonRoomSession; nowMs: number; onExtend: (lessonId: string, revision: number) => Promise<void>; canManageSchedule?: boolean;
}) {
  const { t, i18n } = useAppTranslation();
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const deadline = session.accessEndsAt ? Date.parse(session.accessEndsAt) : Number.NaN;
  const revision = session.accessRevision;
  const validRevision = typeof revision === "number" && Number.isSafeInteger(revision) && revision >= 0;
  const offerKey = `${session.lessonId}:${revision ?? "unknown"}`;
  if (!serverClockSynchronized()) return <aside className="lesson-extension-offer" role="status">{t("lessonExtension.syncFailed")}</aside>;
  if (canManageSchedule && (session.canExtend == null || (session.canExtend &&
      (!Number.isFinite(nowMs) || !Number.isFinite(deadline) || !validRevision)))) {
    return <aside className="lesson-extension-offer" role="status">{t("lessonExtension.policyUnavailable")}</aside>;
  }
  if (!session.canExtend || typeof revision !== "number" || !validRevision || !Number.isFinite(nowMs) ||
      !Number.isFinite(deadline) || nowMs < deadline - LESSON_EXTENSION_OFFER_MS || nowMs >= deadline || dismissed === offerKey) return null;
  const extend = async () => {
    setPending(true); setError(null);
    try { await onExtend(session.lessonId, revision); }
    catch { setError(offerKey); }
    finally { setPending(false); }
  };
  const time = new Date(deadline).toLocaleTimeString(i18n?.resolvedLanguage, { hour: "2-digit", minute: "2-digit" });
  return <aside className="lesson-extension-offer" data-prominent="true" role="alert" aria-label={t("lessonExtension.title")}>
    <p className="lesson-extension-offer-text">
      <strong>{t("lessonExtension.timeUp")}</strong>
      <span>{t("lessonExtension.closesAt", { time })}</span>
      <span className="lesson-extension-offer-countdown" aria-hidden="true">{countdown(deadline - nowMs)}</span>
    </p>
    <button type="button" className="lesson-extension-offer-extend" disabled={pending || !navigator.onLine} onClick={() => void extend()}>{t(pending ? "lessonExtension.pending" : "lessonExtension.extend")}</button>
    <button type="button" className="lesson-extension-offer-decline" disabled={pending} onClick={() => setDismissed(offerKey)}>{t("lessonExtension.decline")}</button>
    {error === offerKey ? <span className="lesson-extension-offer-error" role="alert">{t("lessonExtension.failed")}</span> : null}
  </aside>;
}
