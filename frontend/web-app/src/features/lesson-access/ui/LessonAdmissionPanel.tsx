import { useEffect, useRef, useState } from "react";
import { Ban, Check, Copy, Loader2, RefreshCw, RotateCw, UserCheck, UserRound, UserX } from "lucide-react";
import { Button } from "../../../components/ui/button";
import type { ScheduledLesson } from "../../../shared/api/playsay";
import {
  admitLessonGuest,
  approveLessonLobby,
  changeLessonAdmission,
  denyLessonLobby,
  revokeLessonAccessLink,
  rotateLessonAccessLink,
  updateLessonGuestSettings,
  type LessonAdmissionOverview,
  type LessonGuestSettings,
} from "../../../shared/api/lessonAccess";
import { ApiError } from "../../../shared/api/errors";
import { useLessonAdmissions } from "../hooks/useLessonAdmissions";
import { LessonGuestSettingsFields } from "./LessonGuestSettingsFields";
import { fetchLessonAccessLink } from "../../../shared/api/schedule";
import { useAppTranslation } from "../../../shared/i18n";
import { copyTextFromPromise } from "../../../shared/lib/clipboard";
import type { LessonAccessOrigin } from "../../../shared/api/types";

export function LessonAdmissionPanel({ lesson }: { lesson: ScheduledLesson }) {
  const { t } = useAppTranslation();
  const { overview, refresh: loadAdmissions } = useLessonAdmissions(lesson.id, announceAutomaticGuests);
  const [selection, setSelection] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState<string | null>(null);
  const [guestDraft, setGuestDraft] = useState<LessonGuestSettings | null>(null);
  const knownAutoSeats = useRef<Set<number> | null>(null);
  const [lessonCode, setLessonCode] = useState<string | null>(null);

  async function loadLessonCode() {
    try {
      setLessonCode((await fetchLessonAccessLink(lesson.id)).code ?? null);
    } catch {
      setLessonCode(null);
    }
  }

  async function refresh() {
    setBusy(true);
    try {
      await loadAdmissions();
      setMessage(null);
    } catch {
      setMessage(t("schedule.lessonAccessPanel.error"));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    void refresh();
    void loadLessonCode();
  }, [lesson.id]);

  async function act(action: () => Promise<unknown>, successKey: string) {
    setBusy(true);
    try {
      const result = await action() as { status?: string } | undefined;
      setMessage(result?.status === "KICKED_PARTIAL_CLEANUP"
        ? t("schedule.lessonAccessPanel.partialKick")
        : t(successKey));
    } catch (caught) {
      setMessage(errorText(caught));
    } finally {
      await loadAdmissions().catch(() => undefined);
      setBusy(false);
    }
  }

  function errorText(caught: unknown): string {
    if (!(caught instanceof ApiError)) return t("schedule.lessonAccessPanel.error");
    return caught.errorCode === "LESSON_GUEST_SETTINGS_INVALID" && lesson.type === "INDIVIDUAL"
      ? t("schedule.lessonAccessPanel.guestSettingsRejected")
      : caught.message;
  }

  function announceAutomaticGuests(next: LessonAdmissionOverview) {
    const autoSeats = (next.guests ?? []).filter((seat) => seat.admittedBy === "AUTO" && seat.state === "ADMITTED");
    const previous = knownAutoSeats.current;
    knownAutoSeats.current = new Set(autoSeats.map((seat) => seat.seatNo));
    if (!previous) return;
    const arrived = autoSeats.filter((seat) => !previous.has(seat.seatNo));
    if (arrived.length > 0) {
      setAnnouncement(t("schedule.lessonAccessPanel.guestAutoJoined", { name: arrived.map((seat) => seat.displayLabel).join(", ") }));
    }
  }

  async function saveGuestSettings() {
    if (!guestDraft) return;
    await act(async () => {
      const saved = await updateLessonGuestSettings(lesson.id, guestDraft);
      setGuestDraft(null);
      return saved;
    }, "schedule.lessonAccessPanel.guestSettingsSaved");
  }

  const savedGuestSettings = overview?.guestSettings ?? null;
  const guestSettings = guestDraft ?? savedGuestSettings;
  const activeGuests = (overview?.guests ?? []).filter((seat) => seat.state === "ADMITTED");

  async function copyCode() {
    if (!lessonCode) return;
    const result = await copyTextFromPromise(Promise.resolve(lessonCode));
    setMessage(t(result.copied ? "schedule.lessonAccessPanel.codeCopied" : "schedule.lessonAccessPanel.copyFailed"));
  }

  async function copyLink(origin: LessonAccessOrigin) {
    setBusy(true);
    try {
      const result = await copyTextFromPromise(fetchLessonAccessLink(lesson.id).then((link) => (
        origin === "SCHOOL" ? link.urls.school : link.urls.ru
      )));
      setMessage(t(result.copied ? "schedule.lessonAccessPanel.copied" : "schedule.lessonAccessPanel.copyFailed"));
    } catch {
      setMessage(t("schedule.lessonAccessPanel.error"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mt-4 rounded-2xl border border-border bg-background p-4" aria-labelledby="lesson-admission-title">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-extrabold" id="lesson-admission-title">{t("schedule.lessonAccessPanel.title")}</h2>
        <Button aria-label={t("common.actions.refresh")} className="h-10 w-10 p-0" disabled={busy} onClick={() => void refresh()} type="button" variant="outline">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
        </Button>
      </div>
      <p className="mt-1 text-sm text-muted-foreground">{t("schedule.lessonAccessPanel.description")}</p>

      {lessonCode ? (
        <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
          <span className="font-semibold">{t("schedule.lessonAccessPanel.lessonCode")}</span>
          <strong className="rounded-lg bg-muted px-2 py-1 font-mono text-base tracking-wider" translate="no">{lessonCode}</strong>
          <Button disabled={busy} onClick={() => void copyCode()} type="button" variant="outline"><Copy className="h-4 w-4" />{t("schedule.lessonAccessPanel.copyCode")}</Button>
        </div>
      ) : null}

      <div className="mt-3 flex flex-wrap gap-2">
        <Button disabled={busy} onClick={() => void copyLink("RU")} type="button" variant="outline"><Copy className="h-4 w-4" />{t("schedule.lessonAccessPanel.copyRu")}</Button>
        <Button disabled={busy} onClick={() => void copyLink("SCHOOL")} type="button" variant="outline"><Copy className="h-4 w-4" />{t("schedule.lessonAccessPanel.copySchool")}</Button>
        <Button disabled={busy} onClick={() => void act(async () => {
          const result = await rotateLessonAccessLink(lesson.id);
          await loadLessonCode();
          return result;
        }, "schedule.lessonAccessPanel.rotated")} type="button" variant="outline"><RotateCw className="h-4 w-4" />{t("schedule.lessonAccessPanel.rotate")}</Button>
        <Button disabled={busy} onClick={() => void act(async () => {
          const result = await revokeLessonAccessLink(lesson.id);
          setLessonCode(null);
          return result;
        }, "schedule.lessonAccessPanel.revoked")} type="button" variant="outline"><Ban className="h-4 w-4" />{t("schedule.lessonAccessPanel.revoke")}</Button>
      </div>

      {savedGuestSettings ? (
        <p className="mt-3 text-sm">
          <span className="font-semibold">{t("schedule.guestAccess.title")}: </span>
          <span>{savedGuestSettings.enabled
            ? t(savedGuestSettings.autoAdmit ? "schedule.guestAccess.summaryAuto" : "schedule.guestAccess.summaryApproval", { count: savedGuestSettings.maxGuests })
            : t("schedule.guestAccess.summaryOff")}</span>
        </p>
      ) : null}

      {guestSettings ? (
        <div className="mt-4 grid gap-3 rounded-xl border border-border p-3">
          <LessonGuestSettingsFields
            besideStudent={lesson.participants.length > 0}
            disabled={busy}
            lessonType={lesson.type}
            onChange={setGuestDraft}
            value={guestSettings}
          />
          {guestDraft ? (
            <div className="flex gap-2">
              <Button disabled={busy} onClick={() => void saveGuestSettings()} type="button">{t("common.actions.save")}</Button>
              <Button disabled={busy} onClick={() => setGuestDraft(null)} type="button" variant="outline">{t("common.actions.cancel")}</Button>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="mt-4 grid gap-3">
        {overview?.pendingLobby.map((entry) => (
          <div className="rounded-xl border border-border p-3" key={entry.attemptId}>
            <strong className="text-sm">{entry.displayLabel}</strong>
            {entry.guest ? (
              <span className="ml-2 rounded-full bg-muted px-2 py-0.5 text-xs font-bold text-muted-foreground">
                {t(entry.kickedGuestRetry ? "schedule.lessonAccessPanel.guestRetryBadge" : "schedule.lessonAccessPanel.guestBadge")}
              </span>
            ) : null}
            <select
              aria-label={t("schedule.lessonAccessPanel.mapStudent")}
              className="playsay-input mt-2"
              onChange={(event) => setSelection((current) => ({ ...current, [entry.attemptId]: event.target.value }))}
              value={selection[entry.attemptId] ?? ""}
            >
              <option value="">{t("schedule.lessonAccessPanel.chooseStudent")}</option>
              {lesson.participants.map((participant) => (
                <option key={participant.subject} value={participant.subject}>
                  {participant.displayName ?? participant.username ?? participant.subject}
                </option>
              ))}
            </select>
            <div className="mt-2 flex gap-2">
              <Button disabled={busy || !selection[entry.attemptId]} onClick={() => void act(
                () => approveLessonLobby(lesson.id, entry.attemptId, selection[entry.attemptId]),
                "schedule.lessonAccessPanel.approved",
              )} type="button"><Check className="h-4 w-4" />{t("schedule.lessonAccessPanel.approve")}</Button>
              {entry.guest ? (
                <Button disabled={busy} onClick={() => void act(
                  () => admitLessonGuest(lesson.id, entry.attemptId),
                  "schedule.lessonAccessPanel.guestAdmitted",
                )} type="button" variant="outline"><UserRound className="h-4 w-4" />{t("schedule.lessonAccessPanel.admitGuest")}</Button>
              ) : null}
              <Button disabled={busy} onClick={() => void act(() => denyLessonLobby(lesson.id, entry.attemptId), "schedule.lessonAccessPanel.denied")} type="button" variant="outline"><UserX className="h-4 w-4" />{t("schedule.lessonAccessPanel.deny")}</Button>
            </div>
          </div>
        ))}
        {overview && overview.pendingLobby.length === 0 ? <p className="text-sm text-muted-foreground">{t("schedule.lessonAccessPanel.noPending")}</p> : null}
      </div>

      {activeGuests.length > 0 ? (
        <div className="mt-4 grid gap-2">
          <h3 className="text-sm font-extrabold">{t("schedule.lessonAccessPanel.guestsTitle")}</h3>
          {activeGuests.map((seat) => (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-muted/50 p-3" key={seat.seatNo}>
              <span className="text-sm font-semibold">
                {seat.displayLabel} · {t(seat.admittedBy === "AUTO" ? "schedule.lessonAccessPanel.guestJoinedAutomatically" : "schedule.lessonAccessPanel.guestBadge")}
              </span>
              {seat.subject ? (
                <Button disabled={busy} onClick={() => void act(
                  () => changeLessonAdmission(lesson.id, seat.subject as string, "kick"),
                  "schedule.lessonAccessPanel.kicked",
                )} type="button" variant="outline"><UserX className="h-4 w-4" />{t("schedule.lessonAccessPanel.kick")}</Button>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}

      <div className="mt-4 grid gap-2">
        {lesson.participants.map((participant) => {
          const admission = overview?.admissions.find((item) => item.subject === participant.subject);
          const kicked = admission?.status === "KICKED";
          return (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-muted/50 p-3" key={participant.subject}>
              <span className="text-sm font-semibold">{participant.displayName ?? participant.username ?? participant.subject} · {admission?.status ?? "PENDING"}</span>
              <Button disabled={busy} onClick={() => void act(
                () => changeLessonAdmission(lesson.id, participant.subject, kicked ? "readmit" : "kick", admission?.revision),
                kicked ? "schedule.lessonAccessPanel.readmitted" : "schedule.lessonAccessPanel.kicked",
              )} type="button" variant="outline">
                {kicked ? <UserCheck className="h-4 w-4" /> : <UserX className="h-4 w-4" />}
                {t(kicked ? "schedule.lessonAccessPanel.readmit" : "schedule.lessonAccessPanel.kick")}
              </Button>
            </div>
          );
        })}
      </div>
      {message ? <p aria-live="polite" className="mt-3 text-xs font-semibold text-muted-foreground">{message}</p> : null}
      <p aria-live="assertive" className="sr-only">{announcement}</p>
      {announcement ? <p className="mt-2 text-xs font-bold text-primary">{announcement}</p> : null}
    </section>
  );
}
