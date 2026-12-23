import { useLessonLibraryGame } from "../../games/hooks/useLessonLibraryGame";
import { HtmlGamePicker } from "../../games/ui/HtmlGameLibraryPanel";
import { LessonLibraryGameStage } from "../../games/ui/LessonLibraryGameStage";
import { LessonLobbyNotice } from "../../lesson-access/ui/LessonLobbyNotice";
import { observeConnection, observeSessionPolicy } from "../../../shared/routing/connectionDiagnostics";
import { LiveKitRoom } from "@livekit/components-react";
import { Radio } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { canAssignLessons } from "../../../entities/workspace/model";
import {
  type LessonMaterial,
  type MeProfile,
  type ScheduledLesson,
} from "../../../shared/api/playsay";
import type { LessonRoomSession } from "../model/session";
import { lessonLiveKitRoomConnectOptions, lessonLiveKitRoomOptions, liveKitRoomInstanceKey } from "../model/liveKitRoomOptions";
import { ClassroomVideoStage, type ClassroomVideoMode } from "./ClassroomVideoStage";
import { ClassroomConnectionStatus } from "./ClassroomConnectionStatus";
import { ClassroomMediaTransportProbe } from "./ClassroomMediaTransportProbe";
import {
  ClassroomMediaConnectionObserver,
  type ClassroomMediaConnectionLifecycle,
} from "./ClassroomMediaConnectionObserver";
import { LessonWorkspace } from "./LessonWorkspace";
import { MobileLessonBar } from "./MobileLessonBar";
import { MobileLessonBarHostsContext, type MobileLessonBarHosts } from "../model/mobileLessonBar";
import type { LessonPresentationMode } from "./LessonTaskCanvas";
import { useAppTranslation } from "../../../shared/i18n";
import type { MediaTransportEvidence } from "../model/mediaTransportEvidence";
import type { ClassroomMediaRecoveryPhase } from "../model/mediaRecovery";
import { Button } from "../../../components/ui/button";
import { useLiveVocabularyPractice } from "../../vocabulary/hooks/useLiveVocabularyPractice";
import { vocabularyFeatures } from "../../../shared/config/vocabularyFeatures";
import { useWhiteboardPresentation } from "../hooks/useLessonWhiteboard";

export type ClassroomViewportMode = "desktop" | "mobilePortrait" | "mobileLandscape" | "tablet";

type ClassroomViewportSnapshot = {
  coarsePointer: boolean;
  height: number;
  landscapeQueryMatches: boolean;
  portraitQueryMatches: boolean;
  tabletDevice?: boolean;
  width: number;
};

type FullscreenCapableElement = HTMLElement & {
  webkitRequestFullScreen?: () => Promise<void> | void;
  webkitRequestFullscreen?: () => Promise<void> | void;
};

type FullscreenCapableDocument = Document & {
  webkitExitFullscreen?: () => Promise<void> | void;
  webkitFullscreenElement?: Element | null;
};

const mobilePortraitMaxWidth = 640;
const mobileLandscapeMaxWidth = 1024;
const mobileLandscapeMaxHeight = 640;
const mobilePortraitQuery = `(max-width: ${mobilePortraitMaxWidth}px) and (orientation: portrait)`;
const mobileLandscapeQuery = `(max-width: ${mobileLandscapeMaxWidth}px) and (orientation: landscape) and (max-height: ${mobileLandscapeMaxHeight}px)`;

export function LiveLessonExperience({
  guest = false,
  materials,
  onAssignMaterial,
  onCatalogPresented,
  onComplete,
  onLeave,
  onMediaLifecycleChange,
  onRetryMedia,
  profile,
  recoveryPhase,
  session,
}: {
  /** Anonymous lesson guest: no school features such as vocabulary practice. */
  guest?: boolean;
  materials: LessonMaterial[];
  onCatalogPresented?: (lesson: ScheduledLesson) => void;
  onAssignMaterial: (lessonId: string, materialId: string | null) => Promise<ScheduledLesson | null>;
  onComplete: () => void;
  onLeave: () => void;
  onMediaLifecycleChange: (lifecycle: ClassroomMediaConnectionLifecycle) => void;
  onRetryMedia: () => void;
  profile: MeProfile | null;
  recoveryPhase: ClassroomMediaRecoveryPhase;
  session: LessonRoomSession;
}) {
  const { t } = useAppTranslation();
  useEffect(() => {
    const rtc = lessonLiveKitRoomConnectOptions(session.mediaRouting).rtcConfig;
    observeSessionPolicy(session.serverUrl, !session.mediaRouting ? "baseline" : rtc?.iceServers?.length ? "relay" : "invalid");
    return () => observeConnection("policy", session.serverUrl, false);
  }, [session.serverUrl, session.mediaRouting]);

  const shellRef = useRef<HTMLDivElement>(null);
  const [fullscreenActive, setFullscreenActive] = useState(() => classroomFullscreenActive());
  const [fullscreenPending, setFullscreenPending] = useState(false);
  const [presentationMode, setPresentationMode] = useState<LessonPresentationMode>("default");
  const [screenShareActive, setScreenShareActive] = useState(false);
  const [mediaTransportEvidence, setMediaTransportEvidence] = useState<MediaTransportEvidence>({
    allRelayed: false,
    peerConnectionCount: 0,
    transportClass: "unknown",
  });
  const updateMediaTransportEvidence = useCallback((next: MediaTransportEvidence) => {
    setMediaTransportEvidence((current) => (
      current.allRelayed === next.allRelayed
      && current.peerConnectionCount === next.peerConnectionCount
      && current.transportClass === next.transportClass
        ? current
        : next
    ));
  }, []);
  const displayName = profile?.name ?? profile?.username ?? t("classroom.participantFallback");
  const canManageLesson = canAssignLessons(profile);
  const translationRole = session.identity === session.teacherSubject
    ? "teacher"
    : session.participants.some((participant) => participant.subject === session.identity)
      ? "student"
      : null;
  const liveVocabulary = useLiveVocabularyPractice({
    enabled: vocabularyFeatures.live && !guest,
    lessonId: session.lessonId,
    ownerSubject: canManageLesson ? undefined : profile?.subject,
  });
  const [teacherBoardPresented, setTeacherBoardPresented] = useState(false);
  const remoteBoardPresented = useWhiteboardPresentation(session.lessonId, !canManageLesson);
  const whiteboardPresented = teacherBoardPresented || remoteBoardPresented;
  const libraryGame = useLessonLibraryGame(session.lessonId, session.workMode === "SHARED");
  const [gamePickerOpen, setGamePickerOpen] = useState(false);
  const [gameMinimized, setGameMinimized] = useState(false);
  useEffect(() => setGameMinimized(false), [libraryGame.launch?.id]);
  const videoOnly = !session.materialId && !canManageLesson && !liveVocabulary.practice && !libraryGame.launch && !whiteboardPresented;
  const externalActivityFocus = presentationMode === "external-activity-focus" && !whiteboardPresented;
  const libraryGameActive = Boolean(libraryGame.launch && !gameMinimized && !whiteboardPresented);
  const materialView = Boolean(session.materialId) && !screenShareActive && !externalActivityFocus
    && !libraryGameActive && !whiteboardPresented && !liveVocabulary.practice;
  const [landscapeTaskOpen, setLandscapeTaskOpen] = useState(false);
  const groupWorkspace = session.lessonType === "GROUP" && Boolean(session.materialId || whiteboardPresented) && !screenShareActive && !externalActivityFocus && !libraryGameActive;
  const rawViewportMode = useClassroomViewportMode(materialView || groupWorkspace || !canManageLesson && !videoOnly && !screenShareActive && !externalActivityFocus && !libraryGameActive);
  const viewportMode = effectiveClassroomViewportMode(rawViewportMode, canManageLesson);
  const groupFloating = groupWorkspace && viewportMode !== "desktop";
  const canSwitchLandscapeTask = materialView && session.lessonType === "INDIVIDUAL" && viewportMode === "mobileLandscape";
  const landscapeMaterial = canSwitchLandscapeTask && landscapeTaskOpen;
  const videoExpanded = !landscapeMaterial && !externalActivityFocus && !groupFloating && classroomVideoExpanded(viewportMode, screenShareActive) && !whiteboardPresented;
  const tabletFloating = groupFloating || viewportMode === "tablet" && (materialView || !canManageLesson) && !videoOnly && !screenShareActive && !externalActivityFocus && !libraryGameActive;
  const classroomVideoMode: ClassroomVideoMode = externalActivityFocus
    ? "externalActivity"
    : tabletFloating
      ? "tabletFloating"
    : videoExpanded || (videoOnly && viewportMode === "mobilePortrait")
      ? "focusOnly"
      : videoOnly
        ? "videoOnly"
        : "lesson";
  const showWorkspace = landscapeMaterial || externalActivityFocus || groupFloating || whiteboardPresented || shouldShowLessonWorkspace({ canManageLesson, screenShareActive, videoOnly, viewportMode });
  // On phones the shared board uses the same camera column as the material, so the call
  // controls never sit on top of the self view and the board gets the remaining height.
  const phoneBoardView = (viewportMode === "mobilePortrait" || viewportMode === "mobileLandscape")
    && whiteboardPresented && !screenShareActive && !externalActivityFocus;
  const cameraColumn = (materialView || phoneBoardView) && classroomVideoMode === "lesson";
  const individualTools = materialView && session.lessonType === "INDIVIDUAL" && (cameraColumn || tabletFloating);
  const [vocabularyHost, setVocabularyHost] = useState<HTMLDivElement | null>(null);
  const phoneLayout = viewportMode === "mobilePortrait" || viewportMode === "mobileLandscape";
  const [mobileBarHosts, setMobileBarHosts] = useState<MobileLessonBarHosts | null>(null);
  const updateMobileBarHosts = useCallback((hosts: MobileLessonBarHosts) => {
    setMobileBarHosts((current) => (
      current?.menuHost === hosts.menuHost && current.pagesHost === hosts.pagesHost && current.toolHost === hosts.toolHost
        ? current
        : hosts
    ));
  }, []);
  const activeMobileBarHosts = phoneLayout ? mobileBarHosts : null;
  const gamesAction = libraryGame.canControl && session.workMode === "SHARED"
    ? <Button variant="outline" onClick={() => setGamePickerOpen(true)}>{t("games.title")}</Button>
    : null;
  // Vocabulary leaves the row under the portrait cameras for the overflow menu. The
  // landscape camera column keeps it beside the video, where it does not cover the sheet.
  const workspaceVocabularyHost = individualTools
    ? viewportMode === "mobilePortrait" ? activeMobileBarHosts?.menuHost ?? null : vocabularyHost
    : null;
  const liveKitRoomOptions = useMemo(
    () => lessonLiveKitRoomOptions(session.mediaChoices.audioOutputDeviceId),
    [session.mediaChoices.audioOutputDeviceId],
  );
  const liveKitRoomConnectOptions = useMemo(
    () => lessonLiveKitRoomConnectOptions(session.mediaRouting),
    [session.mediaRouting],
  );
  const liveKitInstanceKey = liveKitRoomInstanceKey(
    session.roomName,
    session.expiresAt,
    session.serverUrl,
    session.mediaRouting,
  );

  useEffect(() => {
    document.body.classList.toggle("playsay-classroom-video-expanded", videoExpanded);

    return () => document.body.classList.remove("playsay-classroom-video-expanded");
  }, [videoExpanded]);

  useEffect(() => {
    document.body.classList.toggle("playsay-classroom-external-activity-focus", externalActivityFocus);

    return () => document.body.classList.remove("playsay-classroom-external-activity-focus");
  }, [externalActivityFocus]);

  useEffect(() => {
    function updateFullscreenState() {
      setFullscreenActive(classroomFullscreenActive(shellRef.current));
    }

    updateFullscreenState();
    document.addEventListener("fullscreenchange", updateFullscreenState);
    document.addEventListener("webkitfullscreenchange", updateFullscreenState);

    return () => {
      document.removeEventListener("fullscreenchange", updateFullscreenState);
      document.removeEventListener("webkitfullscreenchange", updateFullscreenState);
    };
  }, []);

  async function toggleFullscreen() {
    if (fullscreenPending) {
      return;
    }

    setFullscreenPending(true);
    try {
      if (classroomFullscreenActive(shellRef.current)) {
        await exitClassroomFullscreen();
      } else {
        await requestClassroomFullscreen(shellRef.current);
      }
    } finally {
      setFullscreenPending(false);
      setFullscreenActive(classroomFullscreenActive(shellRef.current));
    }
  }

  const fullscreenLabel = fullscreenActive
    ? t("classroom.actions.exitFullscreen")
    : t("classroom.actions.enterFullscreen");
  const mediaProviderActive = recoveryPhase === "idle" || recoveryPhase === "connecting";

  return (
    <div
      className="playsay-classroom-shell"
      data-presentation-mode={whiteboardPresented ? "default" : presentationMode}
      data-group-lesson={session.lessonType === "GROUP" ? "true" : undefined}
      data-camera-column={cameraColumn || undefined}
      data-connection-role={canManageLesson ? "teacher" : "learner"}
      data-media-all-relayed={mediaTransportEvidence.allRelayed ? "true" : "false"}
      data-media-peer-connections={mediaTransportEvidence.peerConnectionCount}
      data-media-transport-class={mediaTransportEvidence.transportClass}
      data-screen-share-active={screenShareActive ? "true" : "false"}
      data-tablet-floating={tabletFloating ? "true" : "false"}
      data-video-expanded={videoExpanded ? "true" : "false"}
      data-video-only={videoOnly ? "true" : "false"}
      data-viewport-mode={viewportMode}
      ref={shellRef}
    >
      {recoveryPhase !== "idle" ? (
        <section
          aria-live="polite"
          className="playsay-classroom-media-recovery absolute inset-0 z-50 grid place-content-center gap-4 bg-background/95 p-6 text-center text-foreground backdrop-blur-sm"
          role="status"
        >
          <p className="mx-auto max-w-lg text-base font-bold">{t(`classroom.recovery.${recoveryPhase}`)}</p>
          {recoveryPhase === "failed" ? (
            <div className="flex flex-wrap justify-center gap-2">
              <Button autoFocus onClick={onRetryMedia} type="button">
                {t("classroom.recovery.retry")}
              </Button>
              <Button onClick={onLeave} type="button" variant="outline">
                {t("classroom.recovery.leave")}
              </Button>
            </div>
          ) : null}
        </section>
      ) : null}

      {canManageLesson && !guest ? <LessonLobbyNotice lessonId={session.lessonId} participants={session.participants} /> : null}

      {mediaProviderActive ? <LiveKitRoom
        audio={session.mediaChoices.audioEnabled ? {
          autoGainControl: true,
          deviceId: session.mediaChoices.audioDeviceId,
          echoCancellation: true,
          noiseSuppression: true,
        } : false}
        className="playsay-livekit-context"
        connect
        connectOptions={liveKitRoomConnectOptions}
        data-lk-theme="default"
        key={liveKitInstanceKey}
        options={liveKitRoomOptions}
        serverUrl={session.serverUrl}
        token={session.token}
        video={session.mediaChoices.videoEnabled ? { deviceId: session.mediaChoices.videoDeviceId } : false}
      >
        <ClassroomMediaConnectionObserver onLifecycleChange={onMediaLifecycleChange} />
        <ClassroomMediaTransportProbe onEvidence={updateMediaTransportEvidence} serverUrl={session.serverUrl} />
        <section className="playsay-video-rail">
          <div className="playsay-video-header">
            <span className="playsay-video-live-badge">
              <Radio className="h-3.5 w-3.5" />
              {t("classroom.live")}
            </span>
            <ClassroomConnectionStatus
              canManageLesson={canManageLesson}
              learnerSubjects={session.participants.map((participant) => participant.subject)}
            />
            <h1 title={session.lessonTitle}>{session.lessonTitle}</h1>
            {canSwitchLandscapeTask && (
              <Button className="playsay-landscape-task-toggle" onClick={() => setLandscapeTaskOpen(open => !open)} type="button" variant="outline">
                {t(landscapeMaterial ? "classroom.actions.showLessonVideo" : "classroom.actions.showLessonMaterial")}
              </Button>
            )}
            {gamesAction && !activeMobileBarHosts?.menuHost ? gamesAction : null}
          </div>

          <div className="playsay-classroom-room min-h-0 flex-1">
            <ClassroomVideoStage
              cameraColumn={cameraColumn}
              floatingVocabularyRef={individualTools && tabletFloating ? setVocabularyHost : undefined}
              adaptiveFloating={groupFloating && (translationRole === "teacher" || viewportMode !== "tablet")}
              expectedParticipants={session.participants}
              lessonId={session.lessonId}
              lessonType={session.lessonType}
              mode={classroomVideoMode}
              canCompleteLesson={canManageLesson}
              fullscreenActive={fullscreenActive}
              fullscreenLabel={fullscreenLabel}
              fullscreenPending={fullscreenPending}
              onComplete={onComplete}
              onLeave={onLeave}
              onScreenShareActiveChange={setScreenShareActive}
              onToggleFullscreen={() => void toggleFullscreen()}
              participantPresence={session.participantPresence}
              teacherName={session.teacherName}
              teacherSubject={session.teacherSubject}
              showExpectedParticipants={canManageLesson}
              showLearnerConnectionDots={canManageLesson}
              translationAllowed={session.lessonTranslationAllowed}
              translationRole={translationRole}
            />
          </div>
          {individualTools && !tabletFloating && viewportMode !== "mobilePortrait" && <div className="playsay-camera-vocabulary" ref={setVocabularyHost} />}
        </section>

        {gamePickerOpen ? <HtmlGamePicker selectLabelKey="games.start" onClose={() => setGamePickerOpen(false)} onSelect={async (game) => { await libraryGame.start(game); setGamePickerOpen(false); }} /> : null}
        {showWorkspace || libraryGame.launch ? <div className="playsay-classroom-primary">
        {libraryGame.error ? <div role="alert" className="px-3">{t("games.failed")}<Button variant="outline" onClick={() => void libraryGame.refresh()}>{t("games.retry")}</Button></div> : null}
        {libraryGame.launch ? <LessonLibraryGameStage key={libraryGame.launch.id} launch={libraryGame.launch} name={displayName} authority={libraryGame.canControl} protocolReady={libraryGame.protocolReady} minimized={gameMinimized} suspended={whiteboardPresented} onMinimize={setGameMinimized} onStop={() => libraryGame.stop(libraryGame.launch!.id)} /> : null}
        {showWorkspace || libraryGame.launch ? (
          <div className="contents">
          {phoneLayout ? (
            <MobileLessonBar
              onHostsChange={updateMobileBarHosts}
              showTools={viewportMode === "mobilePortrait"}
              whiteboardActive={whiteboardPresented}
            />
          ) : null}
          {gamesAction && activeMobileBarHosts?.menuHost ? createPortal(gamesAction, activeMobileBarHosts.menuHost) : null}
          <MobileLessonBarHostsContext.Provider value={activeMobileBarHosts}>
            <LessonWorkspace
              mobileMenuHost={activeMobileBarHosts?.menuHost ?? null}
              tabletLayout={viewportMode === "tablet"}
              vocabularyHost={workspaceVocabularyHost}
              inlineVocabulary={viewportMode === "desktop"}
              coveredByLibraryGame={Boolean(libraryGame.launch && !gameMinimized && !whiteboardPresented)}
              onWhiteboardActiveChange={setTeacherBoardPresented}
              displayName={displayName}
              liveVocabulary={liveVocabulary}
              materials={materials}
              onCatalogPresented={onCatalogPresented}
              onAssignMaterial={onAssignMaterial}
              onPresentationModeChange={mode => { if (!whiteboardPresented) setPresentationMode(mode); }}
              presentationMode={presentationMode}
              profile={profile}
              session={session}
            />
          </MobileLessonBarHostsContext.Provider>
          </div>
        ) : null}
        </div> : null}
      </LiveKitRoom> : null}
    </div>
  );
}

function useClassroomViewportMode(allowTablet: boolean): ClassroomViewportMode {
  const [snapshot, setSnapshot] = useState<ClassroomViewportSnapshot>(() => readClassroomViewportSnapshot());

  useEffect(() => {
    const portraitQuery = window.matchMedia(mobilePortraitQuery);
    const landscapeQuery = window.matchMedia(mobileLandscapeQuery);
    const visualViewport = window.visualViewport;

    function updateMode() {
      setSnapshot(readClassroomViewportSnapshot());
    }

    updateMode();
    portraitQuery.addEventListener("change", updateMode);
    landscapeQuery.addEventListener("change", updateMode);
    window.addEventListener("orientationchange", updateMode);
    window.addEventListener("resize", updateMode);
    visualViewport?.addEventListener("resize", updateMode);

    return () => {
      portraitQuery.removeEventListener("change", updateMode);
      landscapeQuery.removeEventListener("change", updateMode);
      window.removeEventListener("orientationchange", updateMode);
      window.removeEventListener("resize", updateMode);
      visualViewport?.removeEventListener("resize", updateMode);
    };
  }, []);

  return classroomViewportModeFromSnapshot({ ...snapshot, tabletDevice: allowTablet && snapshot.tabletDevice });
}

export function classroomViewportMode(): ClassroomViewportMode {
  return classroomViewportModeFromSnapshot(readClassroomViewportSnapshot());
}

export function effectiveClassroomViewportMode(
  viewportMode: ClassroomViewportMode,
  _canManageLesson: boolean,
): ClassroomViewportMode {
  return viewportMode;
}

export function shouldShowLessonWorkspace({
  canManageLesson: _canManageLesson,
  screenShareActive,
  videoOnly,
  viewportMode,
}: {
  canManageLesson: boolean;
  screenShareActive: boolean;
  videoOnly: boolean;
  viewportMode: ClassroomViewportMode;
}): boolean {
  if (screenShareActive || videoOnly || viewportMode === "mobileLandscape") {
    return false;
  }

  return true;
}

export function classroomVideoExpanded(viewportMode: ClassroomViewportMode, screenShareActive: boolean): boolean {
  return screenShareActive || viewportMode === "mobileLandscape";
}

export function classroomFullscreenActive(shell?: HTMLElement | null): boolean {
  const fullscreenElement = document.fullscreenElement ?? (document as FullscreenCapableDocument).webkitFullscreenElement ?? null;

  return fullscreenElement !== null && (
    shell === undefined ||
    shell === null ||
    fullscreenElement === shell ||
    shell.contains(fullscreenElement) ||
    fullscreenElement.contains(shell)
  );
}

export async function requestClassroomFullscreen(shell: HTMLElement | null): Promise<boolean> {
  if (!shell) {
    return false;
  }

  const toolsLayout = typeof shell.closest === "function"
    ? shell.closest<HTMLElement>("[data-playsay-tools-layout]")
    : null;
  const appShell = typeof shell.closest === "function" ? shell.closest<HTMLElement>("main") : null;
  const fullscreenShell = (toolsLayout ?? appShell ?? shell) as FullscreenCapableElement;
  if (fullscreenShell.requestFullscreen) {
    await fullscreenShell.requestFullscreen({ navigationUI: "hide" });
    return true;
  }

  const requestWebkitFullscreen = fullscreenShell.webkitRequestFullscreen ?? fullscreenShell.webkitRequestFullScreen;
  if (requestWebkitFullscreen) {
    await Promise.resolve(requestWebkitFullscreen.call(fullscreenShell));
    return true;
  }

  return false;
}

async function exitClassroomFullscreen(): Promise<boolean> {
  if (document.fullscreenElement) {
    await document.exitFullscreen();
    return true;
  }

  const fullscreenDocument = document as FullscreenCapableDocument;
  if (fullscreenDocument.webkitFullscreenElement && fullscreenDocument.webkitExitFullscreen) {
    await Promise.resolve(fullscreenDocument.webkitExitFullscreen());
    return true;
  }

  return false;
}

export function classroomViewportModeFromSnapshot(snapshot: ClassroomViewportSnapshot): ClassroomViewportMode {
  // iPadOS Safari may identify itself as a Mac. Require touch capability plus
  // tablet device evidence, so a small desktop window doesn't change layouts.
  if (snapshot.tabletDevice && snapshot.coarsePointer && snapshot.width >= 320 && snapshot.height >= 320) {
    return "tablet";
  }
  const isLandscape = snapshot.width > snapshot.height;
  const isPhoneLikeLandscape = isLandscape &&
    snapshot.coarsePointer &&
    snapshot.width <= mobileLandscapeMaxWidth &&
    snapshot.height <= mobileLandscapeMaxHeight;
  const isPhoneLikePortrait = snapshot.height >= snapshot.width &&
    snapshot.width <= mobilePortraitMaxWidth;

  if ((snapshot.landscapeQueryMatches && snapshot.coarsePointer) || isPhoneLikeLandscape) {
    return "mobileLandscape";
  }

  if (snapshot.portraitQueryMatches || isPhoneLikePortrait) {
    return "mobilePortrait";
  }

  return "desktop";
}

function readClassroomViewportSnapshot(): ClassroomViewportSnapshot {
  const width = Math.round(window.innerWidth || document.documentElement.clientWidth);
  const height = Math.round(window.innerHeight || document.documentElement.clientHeight);

  return {
    coarsePointer: window.matchMedia("(pointer: coarse)").matches || navigator.maxTouchPoints > 0,
    height,
    landscapeQueryMatches: window.matchMedia(mobileLandscapeQuery).matches,
    portraitQueryMatches: window.matchMedia(mobilePortraitQuery).matches,
    tabletDevice: /iPad/i.test(navigator.userAgent)
      || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
      || (/Android/i.test(navigator.userAgent) && !/Mobile/i.test(navigator.userAgent)),
    width,
  };
}
