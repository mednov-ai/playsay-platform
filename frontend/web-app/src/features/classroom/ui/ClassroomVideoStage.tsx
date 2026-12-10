import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { ConnectionStateToast, ParticipantTile, RoomAudioRenderer, useTracks } from "@livekit/components-react";
import { Track } from "livekit-client";
import { ScreenShare, UserRound, Users, Video } from "lucide-react";
import { ClassroomControlBar } from "./ClassroomControlBar";
import { useAppTranslation } from "../../../shared/i18n";
import { useLessonTranslation } from "../hooks/useLessonTranslation";
import type { TranslationRole } from "../model/realtimeTranslation";
import type { LessonParticipantPresenceMap, LessonParticipantPresenceState } from "../model/session";
import type { ScheduledLesson } from "../../../shared/api/playsay";
import { externalActivityTrackPrefix } from "../model/externalActivityProtocol";
import { ClassroomParticipantConnectionDot } from "./ClassroomConnectionStatus";
import { ClassroomFloatingWindow } from "./ClassroomFloatingWindow";

type ClassroomTrackReference = ReturnType<typeof useTracks>[number];
type ExpectedParticipant = ScheduledLesson["participants"][number];
export type ClassroomVideoSlot =
  | { kind: "track"; trackRef: ClassroomTrackReference }
  | {
      kind: "placeholder";
      displayName: string;
      state: LessonParticipantPresenceState;
      subject: string;
    };
type ClassroomStripLayout = "single" | "row";
export type ClassroomVideoMode = "lesson" | "videoOnly" | "focusOnly" | "externalActivity" | "tabletFloating";

export function ClassroomVideoStage({
  adaptiveFloating = false,
  cameraColumn = false,
  floatingVocabularyRef,
  expectedParticipants,
  lessonId,
  lessonType,
  mode,
  canCompleteLesson,
  fullscreenActive,
  fullscreenLabel,
  fullscreenPending,
  onComplete,
  onLeave,
  onScreenShareActiveChange,
  onToggleFullscreen,
  participantPresence,
  showExpectedParticipants,
  showLearnerConnectionDots,
  teacherName,
  teacherSubject,
  translationAllowed,
  translationRole,
}: {
  adaptiveFloating?: boolean;
  cameraColumn?: boolean;
  floatingVocabularyRef?: (node: HTMLDivElement | null) => void;
  expectedParticipants: ScheduledLesson["participants"];
  lessonId: string;
  lessonType: string;
  mode: ClassroomVideoMode;
  canCompleteLesson: boolean;
  fullscreenActive: boolean;
  fullscreenLabel: string;
  fullscreenPending: boolean;
  onComplete: () => void;
  onLeave: () => void;
  onScreenShareActiveChange: (active: boolean) => void;
  onToggleFullscreen: () => void;
  participantPresence: LessonParticipantPresenceMap;
  showExpectedParticipants: boolean;
  showLearnerConnectionDots: boolean;
  teacherName?: string | null;
  teacherSubject?: string | null;
  translationAllowed: boolean;
  translationRole: TranslationRole | null;
}) {
  const { t } = useAppTranslation();
  const controlsRef = useRef<HTMLDivElement | null>(null);
  const focusRef = useRef<HTMLDivElement | null>(null);
  const singlePipInitializedRef = useRef(false);
  const stripRef = useRef<HTMLDivElement | null>(null);
  const dragState = useRef<{ offsetX: number; offsetY: number; pointerId: number } | null>(null);
  const [pipPosition, setPipPosition] = useState({ x: 12, y: 120 });
  const [selectedVideoSubject, setSelectedVideoSubject] = useState<string | null>(null);
  const translation = useLessonTranslation({ allowed: translationAllowed, lessonId, lessonType, role: translationRole });
  const cameraTracks = useTracks(
    [{ source: Track.Source.Camera, withPlaceholder: true }],
    { onlySubscribed: false },
  );
  const screenShareTracks = useTracks(
    [{ source: Track.Source.ScreenShare, withPlaceholder: false }],
    { onlySubscribed: false },
  );
  const groupLesson = lessonType === "GROUP";
  const groupTeacher = groupLesson && (translationRole === "teacher" || (translationRole === null && showExpectedParticipants));
  const groupLearner = groupLesson && !groupTeacher;
  const cameraSlots = classroomCameraSlots(
    cameraTracks,
    expectedParticipants,
    participantPresence,
    groupLesson ? groupTeacher : showExpectedParticipants,
  );
  const selectedVideoPresent = selectedVideoSubject !== null && cameraSlots.some((slot) => (
    slot.kind === "track" && !slot.trackRef.participant.isLocal && slot.trackRef.participant.identity === selectedVideoSubject
  ));
  useEffect(() => {
    if (selectedVideoSubject && !selectedVideoPresent) setSelectedVideoSubject(null);
  }, [selectedVideoPresent, selectedVideoSubject]);
  const activeScreenShareTrack = classroomScreenShareTrack(screenShareTracks);
  const screenShareActive = Boolean(activeScreenShareTrack);
  const teacherCamera = cameraSlots.find(slot => slot.kind === "track" && !slot.trackRef.participant.isLocal && slot.trackRef.participant.identity === teacherSubject);
  const pinnedTeacher: ClassroomVideoSlot = teacherCamera ?? {
    kind: "placeholder",
    displayName: teacherName?.trim() || t("classroom.connection.teacher"),
    subject: teacherSubject ?? "",
    state: (teacherSubject && participantPresence[teacherSubject]) || "OFFLINE",
  };
  const localCamera = cameraSlots.find(slot => slot.kind === "track" && slot.trackRef.participant.isLocal);
  const teacherGridSlot: ClassroomVideoSlot = localCamera ?? {
    kind: "placeholder", subject: teacherSubject ?? "", displayName: teacherName?.trim() || t("classroom.connection.teacher"), state: "ONLINE",
  };
  const groupSlots = groupTeacher ? groupRosterSlots(expectedParticipants, cameraSlots, teacherGridSlot) : [];
  const featuredSlot = groupLearner ? pinnedTeacher : cameraSlots[0];
  const stripSlots = groupLearner
    ? (activeScreenShareTrack ? [pinnedTeacher] : cameraSlots.filter(slot => slot !== teacherCamera))
    : activeScreenShareTrack ? cameraSlots : cameraSlots.slice(1);
  const externalActivityVideo = classroomExternalActivityVideo(groupLearner ? [pinnedTeacher] : cameraSlots);
  const hasStrip = stripSlots.length > 0;
  const stripLayout = stripSlots.length > 1 ? "row" : "single";
  const canDragStrip = mode === "externalActivity"
    ? Boolean(externalActivityVideo.featuredSlot)
    : hasStrip && stripLayout === "single";
  const pipStyle = {
    "--playsay-pip-x": `${pipPosition.x}px`,
    "--playsay-pip-y": `${pipPosition.y}px`,
  } as CSSProperties;

  function clampPipPosition(x: number, y: number) {
    const focusRect = focusRef.current?.getBoundingClientRect();
    const stripRect = stripRef.current?.getBoundingClientRect();

    if (!focusRect || !stripRect) {
      return { x, y };
    }

    const inset = 8;
    const minY = mode === "externalActivity"
      ? Math.min(112, Math.max(inset, focusRect.height - stripRect.height - inset))
      : inset;
    const maxX = Math.max(inset, focusRect.width - stripRect.width - inset);
    let maxY = Math.max(minY, focusRect.height - stripRect.height - inset);
    const controlsRect = controlsRef.current?.getBoundingClientRect();

    if (controlsRect && controlsRect.top < focusRect.bottom && controlsRect.bottom > focusRect.top) {
      maxY = Math.max(minY, Math.min(maxY, controlsRect.top - focusRect.top - stripRect.height - inset));
    }

    return {
      x: Math.min(Math.max(x, inset), maxX),
      y: Math.min(Math.max(y, minY), maxY),
    };
  }

  function getDefaultSinglePipPosition() {
    const focusRect = focusRef.current?.getBoundingClientRect();
    const stripRect = stripRef.current?.getBoundingClientRect();
    const inset = 22;

    if (!focusRect || !stripRect) {
      return pipPosition;
    }

    if (mode === "externalActivity") {
      return clampPipPosition(focusRect.width, focusRect.height);
    }

    const isCompactVideo = focusRect.width <= 640;
    const xInset = isCompactVideo ? 58 : inset;
    const yInset = isCompactVideo ? 48 : inset;

    return clampPipPosition(xInset, focusRect.height - stripRect.height - yInset);
  }

  function getPipPositionFromPointer(event: PointerEvent<HTMLDivElement>) {
    const focusRect = focusRef.current?.getBoundingClientRect();
    const currentDrag = dragState.current;

    if (!focusRect || !currentDrag) {
      return pipPosition;
    }

    return clampPipPosition(
      event.clientX - focusRect.left - currentDrag.offsetX,
      event.clientY - focusRect.top - currentDrag.offsetY,
    );
  }

  function handlePipPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (!canDragStrip || !stripRef.current) {
      return;
    }

    const stripRect = stripRef.current.getBoundingClientRect();
    dragState.current = {
      offsetX: event.clientX - stripRect.left,
      offsetY: event.clientY - stripRect.top,
      pointerId: event.pointerId,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.preventDefault();
    setPipPosition(getPipPositionFromPointer(event));
  }

  function handlePipPointerMove(event: PointerEvent<HTMLDivElement>) {
    if (dragState.current?.pointerId !== event.pointerId) {
      return;
    }

    event.preventDefault();
    setPipPosition(getPipPositionFromPointer(event));
  }

  function handlePipPointerEnd(event: PointerEvent<HTMLDivElement>) {
    if (dragState.current?.pointerId !== event.pointerId) {
      return;
    }

    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    dragState.current = null;
  }

  useEffect(() => {
    onScreenShareActiveChange(screenShareActive);

    return () => {
      if (screenShareActive) {
        onScreenShareActiveChange(false);
      }
    };
  }, [onScreenShareActiveChange, screenShareActive]);

  useEffect(() => {
    if (mode === "videoOnly") {
      singlePipInitializedRef.current = false;
      return undefined;
    }

    if (!canDragStrip) {
      dragState.current = null;
      singlePipInitializedRef.current = false;
      return undefined;
    }

    if (mode !== "externalActivity" && stripLayout === "row") {
      dragState.current = null;
      singlePipInitializedRef.current = false;
      return undefined;
    }

    function keepPipInBounds() {
      setPipPosition((current) => {
        const next = singlePipInitializedRef.current ? current : getDefaultSinglePipPosition();
        singlePipInitializedRef.current = true;
        return clampPipPosition(next.x, next.y);
      });
    }

    const animationFrame = window.requestAnimationFrame(keepPipInBounds);
    window.addEventListener("resize", keepPipInBounds);

    return () => {
      window.cancelAnimationFrame(animationFrame);
      window.removeEventListener("resize", keepPipInBounds);
    };
  }, [canDragStrip, externalActivityVideo.additionalCount, mode, stripLayout, stripSlots.length]);

  const roster = groupTeacher ? groupSlots : groupLearner ? [pinnedTeacher, ...stripSlots] : cameraSlots;
  const rosterGrid = (groupTeacher || cameraColumn) && (
    <div className="playsay-group-camera-panel">
      <GroupLearnerGrid slots={roster} showLearnerConnectionDots={showLearnerConnectionDots} stacked={cameraColumn && !groupLesson} />
    </div>
  );

  if (mode === "tabletFloating" && !activeScreenShareTrack) {
    const individualTeacher = !groupLesson && showExpectedParticipants;
    const partner = individualTeacher ? expectedParticipants[0] : null;
    const partnerSubject = individualTeacher ? partner?.subject : teacherSubject;
    const { teacherSlot, activeSlot, localSlot, otherSlots } = classroomTabletSlots(cameraSlots, partnerSubject, selectedVideoSubject);
    const insetSlot = groupLearner && selectedVideoPresent ? pinnedTeacher : localSlot;
    const partnerPlaceholder: ClassroomVideoSlot | null = partnerSubject && !teacherSlot && !activeSlot
      ? { kind: "placeholder", displayName: individualTeacher ? partner?.displayName || partner?.username || partnerSubject : teacherName?.trim() || t("classroom.connection.teacher"), state: participantPresence[partnerSubject] ?? "OFFLINE", subject: partnerSubject }
      : null;
    return (
      <div className="playsay-classroom-conference" data-mode="tablet-floating">
        <div className="playsay-tablet-video-area" data-adaptive={adaptiveFloating}>
          <ClassroomFloatingWindow footerRef={floatingVocabularyRef} adaptive={adaptiveFloating} participantCount={groupSlots.length}>
            {groupTeacher ? rosterGrid : (
            <div className="playsay-tablet-video-content">
              <div className="playsay-tablet-teacher-video">
                {activeSlot || partnerPlaceholder ? (
                  <ClassroomVideoSlotView slot={(activeSlot ?? partnerPlaceholder)!} />
                ) : (
                  <div className="playsay-video-presence" role="status">
                    <span className="playsay-video-presence-icon"><UserRound aria-hidden="true" /></span>
                    <span>{t("classroom.floatingVideo.teacherUnavailable")}</span>
                  </div>
                )}
                {selectedVideoPresent && activeSlot?.kind === "track" ? (
                  <span className="playsay-tablet-selected-label">{participantDisplayName(activeSlot.trackRef, t("classroom.participantFallback"))}</span>
                ) : null}
              </div>
              {insetSlot ? (
                <div className="playsay-tablet-local-video">
                  <ClassroomVideoSlotView slot={insetSlot} />
                </div>
              ) : null}
              {otherSlots.length || selectedVideoPresent ? (
                <details className="playsay-tablet-other-participants">
                  <summary aria-label={t("classroom.floatingVideo.otherParticipants")} title={t("classroom.floatingVideo.otherParticipants")}>
                    {otherSlots.length ? `+${otherSlots.length}` : <Users aria-hidden="true" size={18} />}
                  </summary>
                  <div className="playsay-tablet-other-list">
                    {selectedVideoPresent && !teacherSlot ? (
                      <button className="playsay-tablet-other-reset" type="button" onClick={(event) => { setSelectedVideoSubject(null); event.currentTarget.closest("details")?.removeAttribute("open"); }}>{t("classroom.connection.teacher")}</button>
                    ) : null}
                    {otherSlots.map((slot) => {
                      const subject = slot.kind === "track" ? slot.trackRef.participant.identity : slot.subject;
                      const label = slot.kind === "track" ? participantDisplayName(slot.trackRef, t("classroom.participantFallback")) : slot.displayName;
                      return (
                        <button aria-label={label} className="playsay-tablet-other-select" key={classroomSlotKey(slot)} type="button" onClick={(event) => { setSelectedVideoSubject(subject === teacherSubject ? null : subject); event.currentTarget.closest("details")?.removeAttribute("open"); }}>
                          <ClassroomMiniVideoTile layout="row" showLearnerConnectionDots={false} slot={slot} />
                        </button>
                      );
                    })}
                  </div>
                </details>
              ) : null}
            </div>
            )}
          </ClassroomFloatingWindow>
        </div>
        <ClassroomTranslationOverlay translation={translation} />
        <ClassroomControlBar
          canCompleteLesson={canCompleteLesson}
          fullscreenActive={fullscreenActive}
          fullscreenLabel={fullscreenLabel}
          fullscreenPending={fullscreenPending}
          onComplete={onComplete}
          onLeave={onLeave}
          onToggleFullscreen={onToggleFullscreen}
          role={translationRole}
          setControlsRef={(node) => { controlsRef.current = node; }}
          translation={translation}
        />
        {/* Keep both keys identical in every layout so React preserves their instances. */}
        <RoomAudioRenderer key="room-audio" />
        <ConnectionStateToast key="connection-toast" />
      </div>
    );
  }

  if (mode === "externalActivity") {
    return (
      <div className="playsay-classroom-conference" data-layout="pip" data-mode="external-activity">
        <div className="playsay-external-activity-video-overlay" ref={focusRef}>
          {groupTeacher ? rosterGrid : externalActivityVideo.featuredSlot ? (
            <div
              className="playsay-external-activity-pip"
              data-draggable="true"
              onPointerCancel={handlePipPointerEnd}
              onPointerDown={handlePipPointerDown}
              onPointerMove={handlePipPointerMove}
              onPointerUp={handlePipPointerEnd}
              ref={stripRef}
              style={pipStyle}
            >
              <ClassroomMiniVideoTile
                layout="single"
                showLearnerConnectionDots={showLearnerConnectionDots}
                slot={externalActivityVideo.featuredSlot}
              />
              {externalActivityVideo.additionalCount > 0 ? (
                <span className="playsay-external-activity-participant-count">
                  +{externalActivityVideo.additionalCount}
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
        <ClassroomControlBar
          externalActivityFocus
          onLeave={onLeave}
          role={translationRole}
          setControlsRef={(node) => { controlsRef.current = node; }}
          translation={translation}
        />
        <RoomAudioRenderer key="room-audio" />
        <ConnectionStateToast key="connection-toast" />
      </div>
    );
  }

  if ((cameraColumn || groupTeacher || (mode === "videoOnly" && !groupLearner)) && !activeScreenShareTrack) {
    return (
      <div className="playsay-classroom-conference" data-layout="grid" data-mode={cameraColumn ? "camera-column" : "video-only"}
        style={cameraColumn ? { "--camera-count": Math.max(1, roster.length) } as CSSProperties : undefined}>
        {rosterGrid || <div className="playsay-video-grid" data-count={cameraSlots.length || 1}>
          {cameraSlots.length > 0
            ? cameraSlots.map((slot) => (
              <ClassroomGridVideoSlot
                key={classroomSlotKey(slot)}
                showLearnerConnectionDots={showLearnerConnectionDots}
                slot={slot}
              />
            ))
            : (
              <div className="playsay-video-grid-empty">
                <Video className="h-6 w-6" />
                <span>{t("classroom.video.emptyParticipants")}</span>
              </div>
            )}
        </div>}
        <ClassroomTranslationOverlay translation={translation} />
        <ClassroomControlBar
          canCompleteLesson={canCompleteLesson}
          fullscreenActive={fullscreenActive}
          fullscreenLabel={fullscreenLabel}
          fullscreenPending={fullscreenPending}
          onComplete={onComplete}
          onLeave={onLeave}
          onToggleFullscreen={onToggleFullscreen}
          role={translationRole}
          setControlsRef={(node) => { controlsRef.current = node; }}
          translation={translation}
        />
        <RoomAudioRenderer key="room-audio" />
        <ConnectionStateToast key="connection-toast" />
      </div>
    );
  }

  return (
    <div
      className="playsay-classroom-conference"
      data-layout={stripLayout}
      data-mode={mode === "focusOnly" ? "focus-only" : "lesson"}
      data-screen-share={activeScreenShareTrack ? "true" : "false"}
    >
      <div
        className="playsay-video-focus"
        data-local-screen-share={activeScreenShareTrack?.participant.isLocal ? "true" : undefined}
        ref={focusRef}
      >
        {activeScreenShareTrack?.participant.isLocal ? (
          <ClassroomScreenSharePreview />
        ) : activeScreenShareTrack ? (
          <ParticipantTile trackRef={activeScreenShareTrack} />
        ) : featuredSlot ? <ClassroomVideoSlotView slot={featuredSlot} /> : null}
        {!activeScreenShareTrack && featuredSlot?.kind === "track" ? (
          <span className="playsay-video-focus-connection-dot">
            <ClassroomParticipantConnectionDot
              enabled={showLearnerConnectionDots}
              participant={featuredSlot.trackRef.participant}
            />
          </span>
        ) : null}
        {activeScreenShareTrack ? (
          <div className="playsay-screen-share-label">
            <ClassroomParticipantConnectionDot
              enabled={showLearnerConnectionDots}
              participant={activeScreenShareTrack.participant}
            />
            <ScreenShare aria-hidden="true" className="h-4 w-4" />
            <span className="playsay-screen-share-description">
              <span className="playsay-screen-share-name">
                {participantDisplayName(activeScreenShareTrack, t("classroom.participantFallback"))}
              </span>
            </span>
          </div>
        ) : null}
        {groupTeacher ? rosterGrid : <div
          className="playsay-video-strip"
          data-draggable={canDragStrip ? "true" : "false"}
          data-empty={hasStrip ? "false" : "true"}
          data-layout={stripLayout}
          onPointerCancel={handlePipPointerEnd}
          onPointerDown={handlePipPointerDown}
          onPointerMove={handlePipPointerMove}
          onPointerUp={handlePipPointerEnd}
          ref={stripRef}
          style={pipStyle}
        >
          {hasStrip
            ? stripSlots.map((slot) => (
              <ClassroomMiniVideoTile
                key={classroomSlotKey(slot)}
                layout={stripLayout}
                showLearnerConnectionDots={showLearnerConnectionDots}
                slot={slot}
              />
            ))
            : null}
        </div>}
      </div>
      <ClassroomTranslationOverlay translation={translation} />
      <ClassroomControlBar
        canCompleteLesson={canCompleteLesson}
        fullscreenActive={fullscreenActive}
        fullscreenLabel={fullscreenLabel}
        fullscreenPending={fullscreenPending}
        onComplete={onComplete}
        onLeave={onLeave}
        onToggleFullscreen={onToggleFullscreen}
        role={translationRole}
        setControlsRef={(node) => { controlsRef.current = node; }}
        translation={translation}
      />
      <RoomAudioRenderer key="room-audio" />
      <ConnectionStateToast key="connection-toast" />
    </div>
  );
}

function ClassroomScreenSharePreview() {
  const { t } = useAppTranslation();
  return (
    <div className="playsay-screen-share-preview" data-testid="screen-share-bounded-preview">
      <div aria-hidden="true" className="playsay-screen-share-mirror">
        <div className="playsay-screen-share-mirror-frame" data-mirror-depth="1">
          <div className="playsay-screen-share-mirror-frame" data-mirror-depth="2">
            <div className="playsay-screen-share-mirror-frame" data-mirror-depth="3">
              <ScreenShare />
            </div>
          </div>
        </div>
      </div>
      <p className="playsay-screen-share-preview-title">{t("classroom.screenSharePreviewTitle")}</p>
      <p className="playsay-screen-share-preview-hint">{t("classroom.screenSharePreviewHint")}</p>
    </div>
  );
}

export function classroomScreenShareTrack(screenShareTracks: ClassroomTrackReference[]) {
  const presentationTracks = screenShareTracks.filter((trackRef) => !trackRef.publication?.trackName?.startsWith(externalActivityTrackPrefix));
  return presentationTracks.find((trackRef) => !trackRef.participant.isLocal) ?? presentationTracks[0];
}

export function classroomExternalActivityVideo(cameraSlots: ClassroomVideoSlot[]) {
  const remoteSlots = cameraSlots.filter((slot) => (
    slot.kind === "placeholder" || !slot.trackRef.participant.isLocal
  ));

  return {
    additionalCount: Math.max(0, remoteSlots.length - 1),
    featuredSlot: remoteSlots[0],
  };
}

export function classroomTabletSlots(cameraSlots: ClassroomVideoSlot[], teacherSubject: string | null | undefined, selectedVideoSubject: string | null = null) {
  // LiveKit identity is the authenticated subject. The first remote camera is
  // not necessarily the teacher in a group, and role metadata is global.
  const teacherSlot = teacherSubject
    ? cameraSlots.find((slot) => slot.kind === "track" && !slot.trackRef.participant.isLocal && slot.trackRef.participant.identity === teacherSubject)
    : undefined;
  const localSlot = cameraSlots.find((slot) => slot.kind === "track" && slot.trackRef.participant.isLocal);
  const selectedSlot = selectedVideoSubject
    ? cameraSlots.find((slot) => slot.kind === "track" && !slot.trackRef.participant.isLocal && slot.trackRef.participant.identity === selectedVideoSubject)
    : undefined;
  const activeSlot = selectedSlot ?? teacherSlot;
  const otherSlots = cameraSlots.filter((slot) => slot !== activeSlot && slot !== localSlot);
  return { teacherSlot, activeSlot, localSlot, otherSlots };
}

function ClassroomTranslationOverlay({ translation }: { translation: ReturnType<typeof useLessonTranslation> }) {
  const { t } = useAppTranslation();
  const latestCaption = [...translation.captions].reverse().find((caption) => caption.text.trim())?.text.trim();
  if (!translation.localEnabled && !translation.canEnable) return null;

  const statusText = translationStatusText(translation, t);
  return (
    <div className="playsay-translation-overlay" data-status={translation.status}>
      <div aria-live="polite" className="playsay-translation-status">{statusText}</div>
      {latestCaption ? <div aria-live="polite" className="playsay-translation-caption">{latestCaption}</div> : null}
      {!translation.localEnabled && translation.canEnable ? (
        <div className="playsay-translation-disclosure">{t("classroom.translation.disclosure")}</div>
      ) : null}
    </div>
  );
}

function translationStatusText(
  translation: ReturnType<typeof useLessonTranslation>,
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  const knownErrorCodes = new Set([
    "LESSON_TRANSLATION_ACCESS_DENIED",
    "LESSON_TRANSLATION_NOT_INDIVIDUAL",
    "LESSON_TRANSLATION_PARTICIPANTS_INVALID",
    "LESSON_TRANSLATION_LANGUAGE_UNAVAILABLE",
    "LESSON_TRANSLATION_NOT_REQUIRED",
    "LESSON_TRANSLATION_PERMISSION_REQUIRED",
    "LESSON_TRANSLATION_PROVIDER_UNAVAILABLE",
    "LESSON_TRANSLATION_CONNECTION_FAILED",
  ]);
  if (translation.errorCode) {
    const errorCode = knownErrorCodes.has(translation.errorCode)
      ? translation.errorCode
      : "LESSON_TRANSLATION_CONNECTION_FAILED";
    return t(`classroom.translation.errors.${errorCode}`);
  }
  if (!translation.localEnabled) return t("classroom.translation.enableHint");
  if (!translation.remoteEnabled) return t("classroom.translation.waitingPeer");
  if (translation.status === "connecting") return t("classroom.translation.connecting");
  if (translation.status === "starting") return t("classroom.translation.starting");
  if (translation.status === "speaking") return t("classroom.translation.speaking");
  if (translation.status === "receiving") return t("classroom.translation.receiving");
  if (translation.status === "draining") return t("classroom.translation.draining");
  if (translation.status === "ready") return t("classroom.translation.ready");
  return t("classroom.translation.waiting");
}

export type CameraColumnArrangement = { stacked: number; columns: number };

/** Hysteresis in CSS px: a larger arrangement must fit with this margin before it replaces the current one. */
const ARRANGEMENT_SWITCH_MARGIN = 2;

function arrangementCardWidth(arrangement: CameraColumnArrangement, count: number, width: number, gap: number) {
  return arrangement.stacked === count ? width : (width - (arrangement.columns - 1) * gap) / arrangement.columns;
}

function arrangementHeight(arrangement: CameraColumnArrangement, count: number, width: number, gap: number, minimumHeight: number) {
  const cardHeight = (cardWidth: number) => Math.max(minimumHeight, cardWidth * 10 / 16);
  const rows = arrangement.stacked === count ? 0 : Math.ceil((count - arrangement.stacked) / arrangement.columns);
  const sideBySide = arrangementCardWidth(arrangement, count, width, gap);
  return arrangement.stacked * cardHeight(width) + rows * cardHeight(sideBySide) + (arrangement.stacked + rows - 1) * gap;
}

function validArrangement(arrangement: CameraColumnArrangement, count: number) {
  const rest = count - arrangement.stacked;
  return arrangement.stacked >= 0 && rest >= 0 && rest !== 1
    && (rest === 0 ? arrangement.columns === 1 : arrangement.columns >= 2 && arrangement.columns <= rest);
}

/**
 * Chooses how the camera column places its cards: the first `stacked` cards span the full width one below the other,
 * the rest share rows of `columns` equal cards. Among the arrangements that fit without scrolling it keeps the smallest
 * card as large as possible and, on a tie, stacks more cards. Returns null when nothing fits, so the scrolling grid is used.
 */
export function cameraColumnArrangement(
  count: number,
  width: number,
  height: number,
  gap: number,
  minimumHeight: number,
  current: CameraColumnArrangement | null = null,
): CameraColumnArrangement | null {
  const available = { width: Math.floor(width), height: Math.floor(height) };
  if (count <= 0 || available.width <= 0 || available.height <= 0) return null;
  const candidates: CameraColumnArrangement[] = [];
  for (let stacked = count; stacked >= 0; stacked -= 1) {
    const rest = count - stacked;
    if (rest === 0) candidates.push({ stacked, columns: 1 });
    for (let columns = 2; columns <= rest; columns += 1) candidates.push({ stacked, columns });
  }
  const needed = (arrangement: CameraColumnArrangement) => arrangementHeight(arrangement, count, available.width, gap, minimumHeight);
  const keep = current && validArrangement(current, count) && needed(current) <= available.height ? current : null;
  const fitting = candidates.filter(candidate => needed(candidate) <= available.height - (keep ? ARRANGEMENT_SWITCH_MARGIN : 0));
  if (keep && !fitting.some(candidate => sameArrangement(candidate, keep))) fitting.push(keep);
  const cardWidth = (arrangement: CameraColumnArrangement) => arrangementCardWidth(arrangement, count, available.width, gap);
  return fitting.reduce<CameraColumnArrangement | null>((best, candidate) => (
    !best || cardWidth(candidate) > cardWidth(best) || (cardWidth(candidate) === cardWidth(best) && candidate.stacked > best.stacked)
      ? candidate
      : best
  ), null);
}

function sameArrangement(left: CameraColumnArrangement | null, right: CameraColumnArrangement | null) {
  return left === right || (left !== null && right !== null && left.stacked === right.stacked && left.columns === right.columns);
}

function GroupLearnerGrid({ slots, showLearnerConnectionDots, stacked = false }: {
  slots: ClassroomVideoSlot[];
  showLearnerConnectionDots: boolean;
  /** Individual lessons keep both cameras one below the other whatever the height; nothing is measured. */
  stacked?: boolean;
}) {
  const gridRef = useRef<HTMLDivElement>(null);
  const [arrangement, setArrangement] = useState<CameraColumnArrangement | null>(null);
  useLayoutEffect(() => {
    const grid = gridRef.current;
    // The panel's box does not depend on the cards or on the grid's scrollbar, so measuring it cannot feed back.
    const panel = grid?.parentElement;
    if (stacked || !grid || !panel || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const card = grid.firstElementChild;
      if (!card) return;
      const px = (value: string) => parseFloat(value) || 0;
      const panelStyle = getComputedStyle(panel);
      const width = panel.clientWidth - px(panelStyle.paddingLeft) - px(panelStyle.paddingRight);
      const height = panel.clientHeight - px(panelStyle.paddingTop) - px(panelStyle.paddingBottom);
      const gap = px(getComputedStyle(grid).rowGap);
      const minimumHeight = px(getComputedStyle(card).minHeight);
      setArrangement(current => {
        const next = cameraColumnArrangement(slots.length, width, height, gap, minimumHeight, current);
        return sameArrangement(current, next) ? current : next;
      });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(panel);
    return () => observer.disconnect();
  }, [slots.length, stacked]);
  const fullRows = stacked ? slots.length : arrangement?.stacked ?? 0;
  return (
    <div
      className="playsay-group-learner-grid"
      data-arrangement={stacked ? "stack" : arrangement ? "mixed" : undefined}
      data-column-fit={stacked || (arrangement !== null && arrangement.stacked === slots.length)}
      ref={gridRef}
      style={{ "--arrangement-columns": arrangement?.columns ?? 1, "--arrangement-slots": Math.max(1, slots.length) } as CSSProperties}
    >
      {slots.map((slot, index) => (
        <ClassroomGridVideoSlot
          fullRow={index < fullRows}
          key={slotSubject(slot)}
          showLearnerConnectionDots={showLearnerConnectionDots}
          slot={slot}
        />
      ))}
    </div>
  );
}

function ClassroomGridVideoSlot({
  fullRow,
  showLearnerConnectionDots,
  slot,
}: {
  fullRow?: boolean;
  showLearnerConnectionDots: boolean;
  slot: ClassroomVideoSlot;
}) {
  const { t } = useAppTranslation();
  const label = slot.kind === "track"
    ? participantDisplayName(slot.trackRef, t("classroom.participantFallback"))
    : slot.displayName;

  return (
    <div className="playsay-video-grid-card" data-full-row={fullRow || undefined}>
      <ClassroomVideoSlotView slot={slot} />
      {slot.kind === "track" ? (
        <div className="playsay-video-card-label" title={label}>
          <ClassroomParticipantConnectionDot
            enabled={showLearnerConnectionDots}
            participant={slot.trackRef.participant}
          />
          <span>{label}</span>
        </div>
      ) : null}
    </div>
  );
}

function ClassroomMiniVideoTile({
  layout,
  showLearnerConnectionDots,
  slot,
}: {
  layout: ClassroomStripLayout;
  showLearnerConnectionDots: boolean;
  slot: ClassroomVideoSlot;
}) {
  const { t } = useAppTranslation();
  const label = slot.kind === "track"
    ? participantDisplayName(slot.trackRef, t("classroom.participantFallback"))
    : slot.displayName;

  return (
    <div className="playsay-video-card" data-layout={layout}>
      <ClassroomVideoSlotView slot={slot} />
      {slot.kind === "track" ? (
        <div className="playsay-video-card-label" title={label}>
          <ClassroomParticipantConnectionDot
            enabled={showLearnerConnectionDots}
            participant={slot.trackRef.participant}
          />
          <span>{label}</span>
        </div>
      ) : null}
    </div>
  );
}

function ClassroomVideoSlotView({ slot }: { slot: ClassroomVideoSlot }) {
  const { t } = useAppTranslation();
  if (slot.kind === "track") return <ParticipantTile trackRef={slot.trackRef} />;
  const statusKey = slot.state === "CHECKING_DEVICES"
    ? "checkingDevices"
    : slot.state === "ONLINE"
      ? "online"
      : "offline";
  return (
    <div aria-live="polite" className="playsay-video-presence" data-presence-state={slot.state}>
      <span className="playsay-video-presence-icon"><UserRound aria-hidden="true" /></span>
      <strong title={slot.displayName}>{slot.displayName}</strong>
      <span>{t(`classroom.presence.${statusKey}`)}</span>
    </div>
  );
}

function slotSubject(slot: ClassroomVideoSlot) {
  return slot.kind === "track" ? slot.trackRef.participant.identity : slot.subject;
}

export function groupRosterSlots(roster: ExpectedParticipant[], slots: ClassroomVideoSlot[], teacher: ClassroomVideoSlot) {
  const bySubject = new Map(slots.map(slot => [slotSubject(slot), slot]));
  const subjects = new Set(roster.map(participant => participant.subject));
  subjects.delete(slotSubject(teacher));
  const learners = Array.from(subjects).flatMap(subject => {
    const slot = bySubject.get(subject);
    return slot && (slot.kind === "placeholder" || !slot.trackRef.participant.isLocal) ? [slot] : [];
  });
  return [...learners, teacher];
}

export function classroomCameraSlots(
  cameraTracks: ClassroomTrackReference[],
  expectedParticipants: ExpectedParticipant[],
  participantPresence: LessonParticipantPresenceMap,
  showExpectedParticipants: boolean,
): ClassroomVideoSlot[] {
  const orderedTracks = [...cameraTracks].sort(
    (left, right) => Number(left.participant.isLocal) - Number(right.participant.isLocal),
  );
  const connectedIdentities = new Set(
    orderedTracks.map((trackRef) => trackRef.participant.identity).filter(Boolean),
  );
  const remoteTracks = orderedTracks.filter((trackRef) => !trackRef.participant.isLocal);
  const localTracks = orderedTracks.filter((trackRef) => trackRef.participant.isLocal);
  const placeholders = showExpectedParticipants
    ? expectedParticipants
      .filter((participant) => !connectedIdentities.has(participant.subject))
      .map<ClassroomVideoSlot>((participant) => ({
        kind: "placeholder",
        displayName: participant.displayName?.trim() || participant.username?.trim() || participant.subject,
        state: participantPresence[participant.subject] ?? "OFFLINE",
        subject: participant.subject,
      }))
    : [];
  return [
    ...remoteTracks.map<ClassroomVideoSlot>((trackRef) => ({ kind: "track", trackRef })),
    ...placeholders,
    ...localTracks.map<ClassroomVideoSlot>((trackRef) => ({ kind: "track", trackRef })),
  ];
}

function participantDisplayName(trackRef: ClassroomTrackReference, fallback: string): string {
  return (
    trackRef.participant.name?.trim()
    || trackRef.participant.identity?.trim()
    || fallback
  );
}

function classroomTrackKey(trackRef: ClassroomTrackReference): string {
  return `${trackRef.participant.sid || trackRef.participant.identity}-${trackRef.source ?? "camera"}`;
}

function classroomSlotKey(slot: ClassroomVideoSlot): string {
  return slot.kind === "track" ? classroomTrackKey(slot.trackRef) : `expected-${slot.subject}`;
}
