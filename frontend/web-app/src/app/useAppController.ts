import { teacherMaterialCatalogEnabled } from "../shared/config/teacherMaterialCatalog";
import { showErrorToast } from "../shared/ui/ErrorToast";
import { serverNowMs, subscribeServerClock } from "../shared/lib/serverClock";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { workspaceTabsForProfile } from "../entities/workspace/model";
import { compareJoinableLessons, isArchivedScheduleLesson, isJoinableScheduledLesson } from "../entities/schedule/model";
import { rememberChatTargetFromLocation } from "../features/chat/model/chatDeepLink";
import {
  ApiError,
  buildLogoutUrl,
  clearTokens,
  completeLogin,
  consumeCompletedLoginReturnPath,
  consumeSkipSilentLogin,
  fetchAdminUserProfiles,
  fetchMaterials,
  fetchMe,
  fetchScheduledLessons,
  fetchStudentProfiles,
  fetchUserProfile,
  isSilentLoginUnavailable,
  isAuthCallback,
  readTokens,
  saveUserProfile,
  skipSilentLoginOnce,
  recoverSession,
  canStartSilentRecovery,
  getCredentialGeneration,
  getValidAccessToken,
  markSessionVerified,
  resetSilentRecovery,
  startLogin,
  type AdminUserProfile,
  type AppUserProfile,
  type LessonMaterial,
  type MeProfile,
  type ScheduledLesson,
  type UpdateUserProfileInput,
} from "../shared/api/playsay";
import {
  classroomLessonIdFromPath,
  isProfilePath,
  lessonPreparationIdFromPath,
  lessonPreparationPath,
  profileHistoryState,
  profilePath,
  profileReturnPathFromHistoryState,
  subscribeToPathnameHistory,
} from "./routes";
import type { SessionStatus } from "../features/profile/ui/ProfileAccountPanel";
import { useCourseWorkspaceData } from "../features/courses";
import { usePaymentInvoicesData } from "../features/payments";
import {
  type LessonRoomSession,
} from "../features/classroom";
import type { AppShellProps } from "./AppShell";
import {
  changeAppLanguage,
  consumePendingLoginLanguage,
  resolveAuthenticatedLanguage,
  useAppTranslation,
  type SupportedLanguage,
} from "../shared/i18n";
import { appQueryClient } from "./AppProviders";
import { useLessonRealtime } from "./controller/useLessonRealtime";
import { useMaterialActions } from "./controller/useMaterialActions";
import { useProfileActions } from "./controller/useProfileActions";
import { useScheduleActions } from "./controller/useScheduleActions";
import { useClassroomMediaRecovery } from "./controller/useClassroomMediaRecovery";
import { useAppShellUiStore } from "./model/useAppShellUiStore";
import { getSessionRecoveryPhase, subscribeSessionRecovery, reportSessionRecovery } from "../shared/api/sessionRecovery";
import { regionalEntryUrl } from "../shared/routing/regionalEntry";
import { clearConflictDrafts } from "../features/classroom/hooks/annotationConflictDrafts";
import { clearParallelDrafts, hasUnconfirmedParallelDrafts } from "../features/classroom/hooks/parallelDraftGuard";

export function useAppController(): AppShellProps {
  const { i18n, t } = useAppTranslation();
  const recoveryPhase = useSyncExternalStore(subscribeSessionRecovery, getSessionRecoveryPhase);
  const [bootAttempt, setBootAttempt] = useState(0);
  const [profile, setProfile] = useState<MeProfile | null>(null);
  const [appProfile, setAppProfile] = useState<AppUserProfile | null>(null);
  const [status, setStatus] = useState<SessionStatus>("checking");
  const [error, setError] = useState<string | null>(null);
  const [profileMessage, setProfileMessage] = useState<string | null>(null);
  const [profileSaving, setProfileSaving] = useState(false);
  const resetShellUi = useAppShellUiStore((state) => state.resetShellUi);
  const setWorkspaceTab = useAppShellUiStore((state) => state.setWorkspaceTab);
  const workspaceTab = useAppShellUiStore((state) => state.workspaceTab);
  const [adminUsers, setAdminUsers] = useState<AdminUserProfile[]>([]);
  const [adminMessage, setAdminMessage] = useState<string | null>(null);
  const [adminLoading, setAdminLoading] = useState(false);
  const [materials, setMaterials] = useState<LessonMaterial[]>([]);
  const legacyRequest = useRef<{scope: string; promise: Promise<void>} | null>(null);
  const [materialMessage, setMaterialMessage] = useState<string | null>(null);
  const [materialLoading, setMaterialLoading] = useState(false);
  const [scheduledLessons, setScheduledLessons] = useState<ScheduledLesson[]>([]);
  const [scheduleMessage, setScheduleMessage] = useState<string | null>(null);
  const [scheduleLoading, setScheduleLoading] = useState(false);
  const [studentUsers, setStudentUsers] = useState<AdminUserProfile[]>([]);
  const [roomSession, setRoomSession] = useState<LessonRoomSession | null>(null);
  const [roomLoadingLessonId, setRoomLoadingLessonId] = useState<string | null>(null);
  const [roomMessage, setRoomMessage] = useState<string | null>(null);
  const [currentPath, setCurrentPath] = useState(() => window.location.pathname);
  const [nowMs, setNowMs] = useState(() => serverNowMs());
  const classroomMediaRecovery = useClassroomMediaRecovery({ roomSession, setRoomSession });
  const routeLessonId = classroomLessonIdFromPath(currentPath);
  const preparationLessonId = lessonPreparationIdFromPath(currentPath);
  const isProfileRoute = isProfilePath(currentPath);

  const applySessionError = useCallback((caught: unknown, fallback: string): string => {
    const message = caught instanceof Error ? caught.message : fallback;
    if (caught instanceof ApiError && caught.errorCode === "SESSION_CHANGED") return t("sessionRecovery.retry");
    if (caught instanceof ApiError && caught.status === 401) {
      reportSessionRecovery("signInRequired");
      // Keep the current classroom mounted; new API operations remain unauthorized.
      return t("sessionRecovery.signInRequired");
    }
    return message;
  }, [t]);

  useEffect(() => {
    let cancelled = false;

    async function boot() {
      try {
        rememberChatTargetFromLocation();
        const currentUrl = new URL(window.location.href);
        if (isAuthCallback(currentUrl)) {
          await completeLogin(currentUrl);
          const returnPath = consumeCompletedLoginReturnPath() ?? "/";
          window.history.replaceState({}, document.title, returnPath);
          setCurrentPath(window.location.pathname);
        }

        if (!readTokens()) {
          if (!isAuthCallback(currentUrl) && !consumeSkipSilentLogin()) {
            await recoverSession();
            return;
          }
          if (!cancelled) {
            if (isAuthCallback(currentUrl)) {
              window.history.replaceState({}, document.title, "/");
              setCurrentPath("/");
            }
            setStatus("anonymous");
          }
          return;
        }

        const me = await fetchMe();
        const bootGeneration = getCredentialGeneration();
        const canManagePeople = me.roles.includes("TEACHER") || me.roles.includes("ADMIN");
        const currentAppProfile = await fetchUserProfile();
        if (cancelled) return;
        markSessionVerified();
        const preferredRfEntry = currentAppProfile.connectionRoutePreference === "RF"
          ? regionalEntryUrl(window.location)
          : null;
        if (!cancelled && preferredRfEntry) {
          window.location.replace(preferredRfEntry);
          return;
        }
        if (!cancelled) {
          let authenticatedAppProfile = currentAppProfile;
          const languageResolution = resolveAuthenticatedLanguage({
            pendingLanguage: consumePendingLoginLanguage(),
            profileLocale: currentAppProfile.locale,
          });

          if (languageResolution.language) {
            await changeAppLanguage(languageResolution.language);
          }

          if (languageResolution.language && languageResolution.shouldSaveProfile) {
            try {
              authenticatedAppProfile = await saveUserProfile(
                userProfileInputWithLanguage(currentAppProfile, languageResolution.language),
              );
            } catch (caught) {
              if (caught instanceof ApiError && caught.status === 401) {
                throw caught;
              }
              setProfileMessage(
                caught instanceof Error ? caught.message : i18n.t("profile.messages.saveFailed"),
              );
            }
          }

          if (cancelled) return;
          if (bootGeneration !== getCredentialGeneration()) {
            if (readTokens()) { setError(t("sessionRecovery.unavailable")); setStatus("error"); reportSessionRecovery("unavailable"); }
            return;
          }
          legacyRequest.current = null;
          setMaterials([]);
          if (profile?.subject !== me.subject) {
            clearConflictDrafts();
            appQueryClient.clear();
            setAdminUsers([]);
            setScheduledLessons([]);
            setStudentUsers([]);
            setRoomSession(null);
            resetShellUi();
          }
          setProfile(me);
          setAppProfile(authenticatedAppProfile);
          const legacyBootstrap = !teacherMaterialCatalogEnabled();
          setMaterialLoading(legacyBootstrap);
          setScheduleLoading(true);
          setAdminLoading(canManagePeople);
          setStatus("authenticated");
          // Module failures retain the verified identity and their own retry surface.
          const generation = getCredentialGeneration();
          await Promise.all([
            (me.roles.includes("ADMIN") ? fetchAdminUserProfiles() : Promise.resolve([]))
              .then((users) => { if (!cancelled && generation === getCredentialGeneration()) setAdminUsers(users); })
              .catch((caught) => { if (!cancelled && generation === getCredentialGeneration()) setAdminMessage(applySessionError(caught, t("errors.requestFailed", { status: 503 }))); }),
            legacyBootstrap ? fetchMaterials()
              .then((items) => { if (!cancelled && generation === getCredentialGeneration()) setMaterials(items); })
              .catch((caught) => { if (!cancelled && generation === getCredentialGeneration()) setMaterialMessage(applySessionError(caught, t("errors.requestFailed", { status: 503 }))); })
              .finally(() => { if (!cancelled) setMaterialLoading(false); }) : Promise.resolve(),
            fetchScheduledLessons()
              .then((items) => { if (!cancelled && generation === getCredentialGeneration()) setScheduledLessons(items); })
              .catch((caught) => { if (!cancelled && generation === getCredentialGeneration()) setScheduleMessage(applySessionError(caught, t("errors.requestFailed", { status: 503 }))); })
              .finally(() => { if (!cancelled) setScheduleLoading(false); }),
            (canManagePeople ? fetchStudentProfiles() : Promise.resolve([]))
              .then((users) => { if (!cancelled && generation === getCredentialGeneration()) setStudentUsers(users); })
              .catch((caught) => { if (!cancelled && generation === getCredentialGeneration()) setAdminMessage(applySessionError(caught, t("errors.requestFailed", { status: 503 }))); }),
          ]);
          if (!cancelled) setAdminLoading(false);
        }
      } catch (caught) {
        if (isSilentLoginUnavailable(caught)) {
          const returnPath = consumeCompletedLoginReturnPath() ?? "/";
          window.history.replaceState({}, document.title, returnPath);
          setCurrentPath(window.location.pathname);
          if (!cancelled) {
            setStatus("anonymous");
          }
          return;
        }
        if (cancelled) return;
        if (caught instanceof ApiError && caught.errorCode === "SESSION_CHANGED") {
          if (readTokens()) { setError(t("sessionRecovery.unavailable")); setStatus("error"); reportSessionRecovery("unavailable"); }
          return;
        }
        const terminal = caught instanceof ApiError && caught.status === 401;
        reportSessionRecovery(terminal ? "signInRequired" : caught instanceof ApiError && caught.errorCode === "AUTH_PROTOCOL_ERROR" ? "protocolError" : "unavailable");
        setError(terminal ? t("sessionRecovery.signInRequired") : t("sessionRecovery.unavailable"));
        setStatus("error");
      }
    }

    void boot();
    return () => {
      cancelled = true;
    };
  }, [bootAttempt]);

  useEffect(() => {
    return subscribeToPathnameHistory(window, setCurrentPath);
  }, []);

  const routeLesson = routeLessonId
    ? scheduledLessons.find((lesson) => lesson.id === routeLessonId) ?? null
    : null;
  const classroomLesson = routeLesson && (canAccessClassroomPreJoin(routeLesson, profile, nowMs))
    ? routeLesson
    : null;

  useEffect(() => {
    document.body.classList.toggle("playsay-classroom-active", classroomLesson !== null || roomSession !== null);
    return () => document.body.classList.remove("playsay-classroom-active");
  }, [classroomLesson, roomSession]);

  const isAuthenticated = status === "authenticated" && profile !== null && recoveryPhase !== "signInRequired" && recoveryPhase !== "protocolError";
  const materialGeneration = getCredentialGeneration();
  const materialScope = isAuthenticated && profile && teacherMaterialCatalogEnabled()
    ? JSON.stringify([profile.subject, profile.roles]) : null;
  const ensureLegacyMaterialList = useCallback(async () => {
    if (!materialScope || getCredentialGeneration() !== materialGeneration) return;
    // Token renewal may advance the generation before the list request begins.
    let token: string | null;
    try {
      token = await getValidAccessToken();
    } catch (caught) {
      setMaterialMessage(applySessionError(caught, t("materials.messages.refreshFailed")));
      return;
    }
    if (!token || readTokens()?.accessToken !== token) return;
    const generation = getCredentialGeneration();
    const requestScope = `${materialScope}/${generation}`;
    if (legacyRequest.current?.scope === requestScope) return legacyRequest.current.promise;
    const isCurrent = () => generation === getCredentialGeneration() && legacyRequest.current?.promise === promise;
    const promise = fetchMaterials().then(items => {
      if (isCurrent()) setMaterials(items);
    }).catch(caught => {
      if (!isCurrent()) return;
      legacyRequest.current = null;
      setMaterialMessage(applySessionError(caught, t("materials.messages.refreshFailed")));
      showErrorToast(caught, "materials.messages.refreshFailed");
    });
    legacyRequest.current = {scope: requestScope, promise};
    return promise;
  }, [materialScope, materialGeneration, applySessionError, t]);

  const invalidateLegacyMaterialList = useCallback(() => { legacyRequest.current = null; }, []);
  const isAdmin = profile?.roles.includes("ADMIN") ?? false;
  const canManagePeople = profile?.roles.some((role) => role === "TEACHER" || role === "ADMIN") ?? false;
  const isClassroomOpen = classroomLesson !== null || roomSession !== null;
  useEffect(() => {
    if (recoveryPhase !== "signInRequired" || roomSession !== null || status === "loggingOut"
      || isAuthCallback(new URL(window.location.href)) || !canStartSilentRecovery()) return;
    void recoverSession().catch(() => { /* The notice retains the explicit sign-in action. */ });
  }, [recoveryPhase, roomSession, status]);

  useEffect(() => {
    let pending = false;
    let disposed = false;
    const revalidate = () => {
      if (document.visibilityState === "hidden" || pending || !readTokens()) return;
      pending = true;
      void getValidAccessToken().catch(() => { /* Outcomes are published by the coordinator. */ })
        .finally(() => { if (!disposed) pending = false; });
    };
    document.addEventListener("visibilitychange", revalidate);
    window.addEventListener("pageshow", revalidate);
    return () => { disposed = true; document.removeEventListener("visibilitychange", revalidate); window.removeEventListener("pageshow", revalidate); };
  }, []);

  const workspaceTabs = workspaceTabsForProfile(profile);
  const nextJoinableLesson = [...scheduledLessons]
    .filter((lesson) => isJoinableScheduledLesson(lesson, nowMs))
    .sort((left, right) => compareJoinableLessons(left, right, nowMs))[0] ?? null;
  const anyLessonLoading = roomLoadingLessonId !== null;
  const nextLessonLoading = nextJoinableLesson ? roomLoadingLessonId === nextJoinableLesson.id : false;
  const {
    courseLessons,
    courseLoading,
    courseMessage,
    courseTopics,
    courses,
    createCourse,
    createLesson,
    createTopic,
    deleteCourse,
    deleteLesson,
    deleteTopic,
    refreshCourses,
    replaceLessonCards,
    setCourseLessonsForCourse,
    updateTopic,
  } = useCourseWorkspaceData({
    applySessionError,
    enabled: isAuthenticated,
  });
  const {
    createPaymentInvoice,
    paymentInvoices,
    paymentLoading,
    paymentMessage,
    refreshPaymentInvoices,
  } = usePaymentInvoicesData({
    applySessionError,
    enabled: isAuthenticated && canManagePeople,
  });
  const {
    refreshAdminUsers,
    resetProfile,
    saveProfile,
  } = useProfileActions({
    applySessionError,
    isAdmin,
    setAdminLoading,
    setAdminMessage,
    setAdminUsers,
    setAppProfile,
    setProfileMessage,
    setProfileSaving,
  });
  const {
    deleteMaterial,
    generateImagesForMaterial,
    generateMaterialDraft,
    generateMaterialDraftFromUrl,
    linkMaterialToCourseLesson,
    refreshMaterials,
    suggestAcceptedAnswersForMaterial,
    updateMaterialAssetMetadata,
    upsertMaterial,
  } = useMaterialActions({
    applySessionError,
    setCourseLessonsForCourse,
    setMaterialLoading,
    setMaterialMessage,
    setMaterials,
  });
  const {
    assignMaterialToScheduledLesson,
    onCatalogPresented,
    cancelScheduledLesson,
    completeScheduledLesson,
    extendLessonAccess,
    confirmScheduledLessonJoin,
    closeClassroom,
    copyScheduledLessonLinks,
    createManagedStudent,
    createScheduledLesson,
    deleteScheduledLesson,
    joinScheduledLesson,
    leaveScheduledLessonRoom: leaveScheduledLessonRoomWithoutMediaRecovery,
    refreshSchedule,
    rescheduleScheduledLesson,
    startScheduledLesson,
  } = useScheduleActions({
    applySessionError,
    navigateToPath,
    profile,
    scheduledLessons,
    setMaterialLoading,
    setRoomLoadingLessonId,
    setRoomMessage,
    setRoomSession,
    setScheduleLoading,
    setScheduleMessage,
    setScheduledLessons,
    setStudentUsers,
    studentUsers,
  });

  function leaveScheduledLessonRoom() {
    if (hasUnconfirmedParallelDrafts() && !window.confirm(t("classroom.collaborationRecovery.leaveLessonWarning"))) return;
    classroomMediaRecovery.cancel();
    leaveScheduledLessonRoomWithoutMediaRecovery();
  }
  const lessonRealtime = useLessonRealtime({
    applySessionError,
    classroomLessonId: classroomLesson?.id ?? null,
    closeClassroom,
    nowMs,
    profile,
    roomSession,
    setRoomSession,
    setScheduleMessage,
    setScheduledLessons,
    status,
  });

  useEffect(() => {
    const update = () => setNowMs(serverNowMs());
    const unsubscribe = subscribeServerClock(update);
    const timer = window.setInterval(update, 1000);
    return () => { unsubscribe(); window.clearInterval(timer); };
  }, []);

  useEffect(() => {
    if (!workspaceTabs.some((tab) => tab.id === workspaceTab)) {
      setWorkspaceTab("schedule");
    }
  }, [workspaceTab, workspaceTabs]);

  useEffect(() => {
    if (!routeLessonId && roomSession) {
      setRoomSession(null);
      setRoomMessage(null);
    }
  }, [routeLessonId, roomSession]);

  useEffect(() => {
    if (status !== "authenticated" || !routeLessonId || roomSession || roomLoadingLessonId || scheduleLoading || scheduleMessage !== null) {
      return;
    }

    if (!routeLesson || !canAccessClassroomPreJoin(routeLesson, profile, nowMs)) {
      setRoomMessage(routeLesson && !isArchivedScheduleLesson(routeLesson, nowMs)
        ? t("schedule.messages.entryNotOpen")
        : t("schedule.messages.alreadyClosed"));
      navigateToPath("/");
    }
  }, [nowMs, profile, routeLesson, routeLessonId, roomLoadingLessonId, roomSession, scheduleLoading, scheduleMessage, status, t]);

  function openLessonPreparation(lessonId: string) {
    navigateToPath(lessonPreparationPath(lessonId));
  }

  function closeLessonPreparation() {
    navigateToPath("/");
  }

  function openProfile() {
    if (isProfileRoute) {
      return;
    }
    const nextPath = profilePath();
    window.history.pushState(profileHistoryState(currentPath), "", nextPath);
    setCurrentPath(nextPath);
  }

  function closeProfile() {
    if (!isProfileRoute) {
      return;
    }
    if (profileReturnPathFromHistoryState(window.history.state)) {
      window.history.back();
      return;
    }
    window.history.replaceState({}, "", "/");
    setCurrentPath("/");
  }

  function logout() {
    if (hasUnconfirmedParallelDrafts() && !window.confirm(t("classroom.collaborationRecovery.signOutWarning"))) return;
    clearConflictDrafts();
    clearParallelDrafts();
    classroomMediaRecovery.cancel();
    const logoutUrl = buildLogoutUrl();
    clearTokens();
    skipSilentLoginOnce();
    appQueryClient.clear();
    setProfile(null);
    setAppProfile(null);
    setAdminUsers([]);
    setMaterials([]);
    setScheduledLessons([]);
    setStudentUsers([]);
    setRoomSession(null);
    setRoomLoadingLessonId(null);
    setRoomMessage(null);
    resetShellUi();
    setStatus("loggingOut");
    window.location.assign(logoutUrl);
  }


  function retrySessionRecovery() {
    reportSessionRecovery("recovering");
    if (roomSession) {
      void getValidAccessToken().then((token) => { if (token) markSessionVerified(); }).catch(() => { /* Keep recovery controls usable. */ });
      return;
    }
    resetSilentRecovery();
    setError(null);
    setStatus("checking");
    setBootAttempt((attempt) => attempt + 1);
  }

  async function continueSessionLogin() {
    if (hasUnconfirmedParallelDrafts() && !window.confirm(t("classroom.collaborationRecovery.signOutWarning"))) return;
    clearConflictDrafts();
    clearParallelDrafts();
    const login = startLogin();
    if (roomSession) leaveScheduledLessonRoom();
    await login;
  }

  function navigateToPath(path: string) {
    window.history.pushState({}, "", path);
    setCurrentPath(path);
  }


  return {
    ensureLegacyMaterialList,
    invalidateLegacyMaterialList,
    recoveryPhase,
    retrySessionRecovery,
    continueSessionLogin,
    adminLoading,
    adminMessage,
    adminUsers,
    anyLessonLoading,
    appProfile,
    assignMaterialToScheduledLesson,
    onCatalogPresented,
    cancelScheduledLesson,
    completeScheduledLesson,
    extendLessonAccess,
    copyScheduledLessonLinks,
    courseLessons,
    courseLoading,
    courseMessage,
    courseTopics,
    courses,
    createCourse,
    createLesson,
    createTopic,
    createScheduledLesson,
    createManagedStudent,
    deleteCourse,
    deleteLesson,
    deleteMaterial,
    deleteScheduledLesson,
    deleteTopic,
    error,
    generateImagesForMaterial,
    generateMaterialDraft,
    generateMaterialDraftFromUrl,
    isAdmin,
    isAuthenticated,
    isClassroomOpen,
    isProfileRoute,
    joinScheduledLesson,
    leaveScheduledLessonRoom,
    linkMaterialToCourseLesson,
    logout,
    materialLoading,
    materialMessage,
    materials,
    nextJoinableLesson,
    nextLessonLoading,
    nowMs,
    paymentInvoices,
    paymentLoading,
    paymentMessage,
    preparationLessonId,
    profile,
    profileMessage,
    profileSaving,
    refreshAdminUsers,
    refreshCourses,
    refreshMaterials,
    refreshPaymentInvoices,
    refreshSchedule,
    rescheduleScheduledLesson,
    resetProfile,
    roomLoadingLessonId,
    roomMessage,
    roomSession,
    saveProfile,
    scheduleLoading,
    scheduleMessage,
    scheduledLessons,
    setWorkspaceTab,
    status,
    startScheduledLesson,
    studentUsers,
    replaceLessonCards,
    createPaymentInvoice,
    suggestAcceptedAnswersForMaterial,
    updateMaterialAssetMetadata,
    updateTopic,
    upsertMaterial,
    workspaceTab,
    workspaceTabs,
    openProfile,
    closeProfile,
    openLessonPreparation,
    closeLessonPreparation,
    classroomLesson,
    classroomMediaRecoveryPhase: classroomMediaRecovery.phase,
    confirmScheduledLessonJoin,
    onClassroomMediaLifecycleChange: classroomMediaRecovery.onLifecycleChange,
    retryClassroomMediaRecovery: classroomMediaRecovery.retry,
    lessonDice: lessonRealtime.dice,
  };
}

function canAccessClassroomPreJoin(lesson: ScheduledLesson, profile: MeProfile | null, nowMs: number): boolean {
  const isAuthenticatedClassroomRole = profile?.roles.some((role) => role === "TEACHER" || role === "ADMIN" || role === "STUDENT") ?? false;
  return isAuthenticatedClassroomRole && isJoinableScheduledLesson(lesson, nowMs);
}

function userProfileInputWithLanguage(profile: AppUserProfile, language: SupportedLanguage): UpdateUserProfileInput {
  return {
    displayName: profile.displayName ?? null,
    countryCode: profile.countryCode ?? null,
    learningGoal: profile.learningGoal ?? null,
    locale: language,
    timezone: profile.timezone ?? null,
  };
}
