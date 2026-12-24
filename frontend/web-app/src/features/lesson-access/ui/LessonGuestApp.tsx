import { Loader2 } from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useAppTheme } from "../../../app/AppProviders";
import { lessonGuestClassroomPath, type LessonGuestRoute } from "../../../app/routes";
import { Button } from "../../../components/ui/button";
import type { ClassroomMediaChoices, LessonRoomSession } from "../../classroom/model/session";
import { isApiStatus } from "../../../shared/api/errors";
import { enterScheduledLessonRoom, fetchScheduledLesson } from "../../../shared/api/schedule";
import type { ScheduledLesson } from "../../../shared/api/types";
import { completeLogin, consumeCompletedLoginReturnPath, readTokens, startLessonAssertionLogin } from "../../../shared/auth/oidc";
import { useAppTranslation } from "../../../shared/i18n";
import { LanguageSwitcher } from "../../../shared/i18n/ui/LanguageSwitcher";
import { ThemeToggle } from "../../../shared/theme/ThemeToggle";
import { BrandMark } from "../../../shared/ui/BrandMark";
import { rememberKickedGuestAttempt, takeGuestAttempt } from "../model/guest";

const ClassroomPreJoin = lazy(() => import("../../classroom/ui/ClassroomPreJoin").then((module) => ({ default: module.ClassroomPreJoin })));
const LiveLessonExperience = lazy(() => import("../../classroom/ui/LiveLessonExperience").then((module) => ({ default: module.LiveLessonExperience })));

type GuestState = "signing-in" | "loading" | "waiting" | "pre-join" | "in-room" | "left" | "ended" | "error";

const WAITING_POLL_MS = 5000;
const ROOM_POLL_MS = 5000;

/** Like enrolled students, a guest gets a room only after the teacher starts the lesson. */
function guestStateFor(lesson: ScheduledLesson): GuestState {
  if (lesson.status === "COMPLETED" || lesson.status === "CANCELLED") return "ended";
  return lesson.status === "IN_PROGRESS" && lesson.accessAllowed !== false ? "pre-join" : "waiting";
}

/**
 * Minimal shell for an anonymous lesson guest: only the classroom of one lesson, no school
 * navigation, profile, schedule or chat. Tokens come from the isolated guest realm (see auth.ts).
 */
export function LessonGuestApp({ route }: { route: LessonGuestRoute }) {
  const { t } = useAppTranslation();
  const theme = useAppTheme();
  const started = useRef(false);
  const [lessonId, setLessonId] = useState<string | null>(route.kind === "callback" ? null : route.lessonId);
  const [state, setState] = useState<GuestState>(route.kind === "classroom" ? "loading" : "signing-in");
  const [lesson, setLesson] = useState<ScheduledLesson | null>(null);
  const [session, setSession] = useState<LessonRoomSession | null>(null);
  const [joining, setJoining] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (route.kind === "auth") {
      const assertion = new URLSearchParams(window.location.hash.replace(/^#/, "")).get("assertion");
      window.history.replaceState({}, document.title, window.location.pathname);
      if (!assertion) {
        setState("error");
        return;
      }
      void startLessonAssertionLogin(assertion, lessonGuestClassroomPath(route.lessonId)).catch(() => setState("error"));
      return;
    }
    if (route.kind === "callback") {
      void completeLogin(new URL(window.location.href))
        .then(() => {
          const returnPath = consumeCompletedLoginReturnPath() ?? "/";
          const match = /^\/lesson-guest\/([^/]+)\/classroom\/?$/.exec(returnPath);
          if (!match) throw new Error("guest return path missing");
          window.history.replaceState({}, document.title, returnPath);
          setLessonId(decodeURIComponent(match[1]));
          setState("loading");
        })
        .catch(() => setState("error"));
    }
  }, [route]);

  useEffect(() => {
    if (state !== "loading" || !lessonId) return;
    if (!readTokens()) {
      setState("ended");
      return;
    }
    void fetchScheduledLesson(lessonId)
      .then((loaded) => {
        setLesson(loaded);
        setState(guestStateFor(loaded));
      })
      .catch((caught) => setState(isApiStatus(caught, 404) || isApiStatus(caught, 403) ? "ended" : "error"));
  }, [lessonId, state]);

  useEffect(() => {
    if (state !== "waiting" || !lessonId) return;
    const timer = window.setInterval(() => {
      void fetchScheduledLesson(lessonId)
        .then((loaded) => {
          setLesson(loaded);
          setState(guestStateFor(loaded));
        })
        .catch((caught) => {
          if (isApiStatus(caught, 404) || isApiStatus(caught, 403)) setState("ended");
        });
    }, WAITING_POLL_MS);
    return () => window.clearInterval(timer);
  }, [lessonId, state]);

  const roomLessonId = state === "in-room" ? session?.lessonId : undefined;
  useEffect(() => {
    if (!roomLessonId) return;
    let active = true;
    const finish = () => {
      setSession(null);
      setState("ended");
    };
    // A guest has no school realtime channel, so the room checks its own access and the shared board.
    const timer = window.setInterval(() => {
      window.dispatchEvent(new CustomEvent("honey-whiteboard-changed", { detail: roomLessonId }));
      void fetchScheduledLesson(roomLessonId)
        .then((loaded) => {
          if (active && guestStateFor(loaded) === "ended") finish();
        })
        .catch((caught) => {
          if (!active || !(isApiStatus(caught, 404) || isApiStatus(caught, 403))) return;
          markRemoved(roomLessonId);
          finish();
        });
    }, ROOM_POLL_MS);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [roomLessonId]);

  async function join(choices: ClassroomMediaChoices) {
    if (!lesson) return;
    setJoining(true);
    setMessage(null);
    try {
      const token = await enterScheduledLessonRoom(lesson.id);
      setSession(roomSession(lesson, token, choices, t("schedule.lessonFallbackTitle")));
      setState("in-room");
    } catch (caught) {
      if (isApiStatus(caught, 404) || isApiStatus(caught, 403)) {
        // The room also refuses a lesson that is not live yet; only a lost lesson or seat ends access.
        const current = await fetchScheduledLesson(lesson.id).catch(() => null);
        if (current && guestStateFor(current) === "waiting") {
          setLesson(current);
          setState("waiting");
          return;
        }
        markRemoved(lesson.id);
        setState("ended");
      } else {
        setMessage(t("classroom.messages.roomOpenFailed"));
      }
    } finally {
      setJoining(false);
    }
  }

  async function retryMedia() {
    if (!session) return;
    try {
      const token = await enterScheduledLessonRoom(session.lessonId);
      setSession((current) => (current ? { ...current, ...token } : current));
    } catch (caught) {
      if (isApiStatus(caught, 404) || isApiStatus(caught, 403)) {
        markRemoved(session.lessonId);
        setSession(null);
        setState("ended");
      }
    }
  }

  const inRoom = state === "in-room" && session !== null;
  return (
    <main className={`${inRoom ? "h-dvh overflow-hidden" : "min-h-screen"} bg-background text-foreground`}>
      {inRoom ? (
        <Suspense fallback={<Pending text={t("registration.lessonAccess.signingIn")} />}>
          {/* Same frame as the school classroom: without a bounded height the workspace collapses on a phone. */}
          <section className="mx-auto flex h-full w-full max-w-[92rem] flex-col gap-3 px-3 py-3 sm:px-4">
            <LiveLessonExperience
              guest
              materials={[]}
              onAssignMaterial={async () => null}
              onComplete={() => undefined}
              onLeave={() => {
                setSession(null);
                setState("left");
              }}
              onMediaLifecycleChange={() => undefined}
              onRetryMedia={() => void retryMedia()}
              profile={null}
              recoveryPhase="idle"
              session={session}
            />
          </section>
        </Suspense>
      ) : state === "pre-join" && lesson ? (
        <Suspense fallback={<Pending text={t("registration.lessonAccess.signingIn")} />}>
          <ClassroomPreJoin joining={joining} lesson={lesson} message={message} onBack={() => setState("left")} onJoin={join} />
        </Suspense>
      ) : (
        <section className="mx-auto flex min-h-screen w-full max-w-3xl flex-col gap-6 px-5 py-6 sm:px-8">
          <header className="flex flex-wrap items-center justify-between gap-3">
            <BrandMark />
            <div className="flex items-center gap-2">
              <LanguageSwitcher />
              <ThemeToggle mode={theme.mode} onModeChange={theme.setMode} resolvedTheme={theme.resolvedTheme} />
            </div>
          </header>
          <section className="grid flex-1 content-center">
            {state === "signing-in" || state === "loading" ? <Pending text={t("registration.lessonAccess.signingIn")} /> : null}
            {state === "waiting" ? <Pending text={t("registration.lessonAccess.guestWaitingForStart")} /> : null}
            {state === "left" ? (
              <div className="grid gap-4">
                <Status text={t("registration.lessonAccess.guestLeft")} />
                <Button onClick={() => setState("loading")} type="button">{t("registration.lessonAccess.guestRejoin")}</Button>
              </div>
            ) : null}
            {state === "ended" ? <Status text={t("registration.lessonAccess.guestEnded")} /> : null}
            {state === "error" ? <Status text={t("registration.lessonAccess.error")} /> : null}
          </section>
        </section>
      )}
    </main>
  );
}

function markRemoved(lessonId: string) {
  const attemptId = takeGuestAttempt(lessonId);
  if (attemptId) rememberKickedGuestAttempt(lessonId, attemptId);
}

function roomSession(
  lesson: ScheduledLesson,
  token: Awaited<ReturnType<typeof enterScheduledLessonRoom>>,
  mediaChoices: ClassroomMediaChoices,
  fallbackTitle: string,
): LessonRoomSession {
  return {
    ...token,
    accessEndsAt: lesson.accessEndsAt,
    accessRevision: lesson.accessRevision,
    canExtend: false,
    courseTitle: lesson.courseTitle ?? null,
    lessonId: lesson.id,
    lessonEndsAt: lesson.scheduledEnd ?? null,
    lessonTemplateId: lesson.lessonTemplateId ?? null,
    lessonStartsAt: lesson.scheduledStart ?? null,
    lessonStatus: lesson.status,
    lessonUpdatedAt: lesson.updatedAt,
    lessonTitle: lesson.lessonTitle ?? lesson.courseTitle ?? fallbackTitle,
    lessonType: lesson.type,
    workMode: lesson.workMode,
    materialId: lesson.materialId ?? null,
    participants: [],
    participantPresence: {},
    teacherSubject: lesson.teacherSubject ?? null,
    teacherName: lesson.teacherName ?? null,
    mediaChoices,
  };
}

function Pending({ text }: { text: string }) {
  return (
    <div aria-live="polite" className="mx-auto flex items-center gap-3 rounded-2xl border border-border bg-background p-5 font-bold shadow-sm">
      <Loader2 className="h-5 w-5 animate-spin text-primary" />
      {text}
    </div>
  );
}

function Status({ text }: { text: string }) {
  return <div aria-live="polite" className="rounded-2xl border border-border bg-muted/60 p-4 text-sm font-bold text-muted-foreground">{text}</div>;
}
