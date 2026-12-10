import { BookOpen, Clock3, Eye, Loader2, PanelRight, Users } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "../../../components/ui/button";
import { canAssignLessons } from "../../../entities/workspace/model";
import { formatLessonRange, formatParticipantCount } from "../../../entities/schedule/model";
import {
  type LessonMaterial,
  type MeProfile,
  type ScheduledLesson,
  createVocabularyPractice,
} from "../../../shared/api/playsay";
import { useCollaborationDocument } from "../hooks/useCollaborationDocument";
import { useLessonMaterial } from "../hooks/useLessonMaterial";
import { useLessonSubmission } from "../hooks/useLessonSubmission";
import { useYjsWorkspace } from "../hooks/useYjsWorkspace";
import { useExternalActivitySession } from "../hooks/useExternalActivitySession";
import { collaborationParticipantColor } from "../model/collaboration";
import { externalActivityFeatureEnabled } from "../model/externalActivityAvailability";
import type { LessonRoomSession } from "../model/session";
import {
  acknowledgeStudentHealth,
  studentHealthViews,
  updateStudentHealthState,
  type StudentHealthState,
} from "../model/studentHealth";
import {
  averageSubmissionScore,
  materialDocumentBlocks,
} from "../../materials";
import { LessonTaskCanvas, type LessonPresentationMode } from "./LessonTaskCanvas";
import { MaterialSubmissionsMonitor } from "./MaterialSubmissionsMonitor";
import { StudentLiveWorkspace } from "./StudentLiveWorkspace";
import { ParallelTeacherWorkspace } from "./ParallelTeacherWorkspace";
import { TeacherLessonToolbar } from "./TeacherLessonToolbar";
import { useAppTranslation } from "../../../shared/i18n";
import { LessonVocabularyInline } from "../../vocabulary/ui/LessonVocabularyInline";
import { VocabularyLessonDialog } from "../../vocabulary/ui/VocabularyLessonDialog";
import { VocabularyLiveStage } from "../../vocabulary/ui/VocabularyLiveStage";
import type { useLiveVocabularyPractice } from "../../vocabulary/hooks/useLiveVocabularyPractice";
import { vocabularyFeatures } from "../../../shared/config/vocabularyFeatures";
import { documentMaterialsEnabled } from "../../../shared/config/documentMaterials";
import { LessonActivityRail, type LessonPanelLayout, type LessonPanelTab } from "./LessonActivityRail";
import { LessonPanelBlocks } from "./LessonPanelBlocks";
import { LessonChrome, LessonPagePickerHost, LessonPageSelectHost } from "../model/lessonPagePickerHost";
import { useLessonWhiteboard } from "../hooks/useLessonWhiteboard";
import { LessonWhiteboard } from "./LessonWhiteboard";
import { fetchCatalogPreview } from "../../../shared/api/materialCatalog";
import { teacherMaterialCatalogEnabled } from "../../../shared/config/teacherMaterialCatalog";
import { LiveMaterialPicker } from "./LiveMaterialPicker";
import { CollaborationSuspensionContext } from "../model/collaborationSuspension";

export function LessonWorkspace({
  displayName,
  liveVocabulary,
  materials,
  onAssignMaterial,
  onCatalogPresented,
  onPresentationModeChange,
  presentationMode,
  profile,
  session,
  onWhiteboardActiveChange,
  coveredByLibraryGame = false,
  vocabularyHost,
  inlineVocabulary = false,
  mobileMenuHost = null,
  tabletLayout = false,
}: {
  /** In phone classroom modes, the overflow menu of the compact lesson bar. */
  mobileMenuHost?: HTMLElement | null;
  /** Tablet classroom mode: the lesson panel opens over the material only. */
  tabletLayout?: boolean;
  coveredByLibraryGame?: boolean;
  vocabularyHost?: HTMLElement | null;
  /** Fill the space under the cameras with the inline lesson vocabulary instead of a button. */
  inlineVocabulary?: boolean;
  onWhiteboardActiveChange?: (active: boolean) => void;
  displayName: string;
  liveVocabulary: ReturnType<typeof useLiveVocabularyPractice>;
  materials: LessonMaterial[];
  onCatalogPresented?: (lesson: ScheduledLesson) => void;
  onAssignMaterial: (lessonId: string, materialId: string | null) => Promise<ScheduledLesson | null>;
  onPresentationModeChange: (mode: LessonPresentationMode) => void;
  presentationMode: LessonPresentationMode;
  profile: MeProfile | null;
  session: LessonRoomSession;
}) {
  const { t } = useAppTranslation();
  const translate = (key: string, options?: Record<string, unknown>) => t(key, options);
  const {
    assigningMaterial,
    assignmentMessage,
    assignMaterial,
    material,
    materialError,
    materialLoading,
    readyDocumentMaterials,
    liveActivePageId,
    selectedMaterialId,
    setSelectedMaterialId,
    uploadImagePage,
    uploadHtmlGamePage,
    uploadDocumentPage,
    uploadingImagePage,
    uploadingHtmlGamePage,
    uploadingDocumentPage,
  } = useLessonMaterial({ onAssignMaterial, session });
  const canMonitorSubmissions = canAssignLessons(profile);
  const assignedParticipants = session.participants.filter(participant => Boolean(participant.materialId));
  const isParallelWork = session.workMode === "PARALLEL";
  const catalogEnabled = teacherMaterialCatalogEnabled();
  const teacherWorkParticipants = isParallelWork && !catalogEnabled ? assignedParticipants : session.participants;
  const teacherWorkParticipantKey = teacherWorkParticipants.map((participant) => participant.subject).join("|");
  const studentSharedPresenceEnabled = shouldEnableSharedMaterialPresence({
    canMonitorSubmissions,
    isParallelWork,
    workMode: session.workMode,
  });
  const canManageMaterial = canAssignLessons(profile) && !isParallelWork;
  const [catalogStale, setCatalogStale] = useState(false);
  const [activeStudentSubject, setActiveStudentSubject] = useState<string | null>(null);
  const [teacherTaskVisible, setTeacherTaskVisible] = useState(false);
  const [startingVocabularyPractice, setStartingVocabularyPractice] = useState(false);
  const [vocabularyStartError, setVocabularyStartError] = useState(false);
  const [activityRailOpen, setActivityRailOpenState] = useState(() => initialLessonPanelOpen(Boolean(session.materialId)));
  const setActivityRailOpen = (next: boolean | ((current: boolean) => boolean)) => setActivityRailOpenState((current) => {
    const value = typeof next === "function" ? next(current) : next;
    rememberLessonPanelOpen(value);
    return value;
  });
  const [lessonPanelTab, setLessonPanelTab] = useState<LessonPanelTab>("ANSWERS");
  const workbenchRef = useRef<HTMLElement>(null);
  const [workbenchWidth, setWorkbenchWidth] = useState(0);
  const [pageSelectHost, setPageSelectHost] = useState<HTMLDivElement | null>(null);
  // The open lesson panel lists the pages; the lesson row always keeps the compact select.
  const [panelPagesHost, setPanelPagesHost] = useState<HTMLDivElement | null>(null);
  const rowPageSelect = !mobileMenuHost;

  async function startVocabularyPractice() {
    if (!canMonitorSubmissions || startingVocabularyPractice || session.participants.length === 0) return;
    setStartingVocabularyPractice(true);
    setVocabularyStartError(false);
    try {
      liveVocabulary.setPractice(await createVocabularyPractice({
        delivery: "LIVE",
        lessonId: session.lessonId,
        mode: "BALANCED",
        ownerSubjects: session.participants.map((participant) => participant.subject),
        wordLimit: 10,
      }));
    } catch {
      setVocabularyStartError(true);
    } finally {
      setStartingVocabularyPractice(false);
    }
  }

  useEffect(() => {
    setTeacherTaskVisible((current) => teacherTaskVisibilityAfterLiveUpload(
      current,
      canMonitorSubmissions,
      liveActivePageId,
    ));
  }, [canMonitorSubmissions, liveActivePageId]);

  const activeParticipant = canMonitorSubmissions
    ? teacherWorkParticipants.find((participant) => participant.subject === activeStudentSubject) ?? teacherWorkParticipants[0] ?? null
    : null;
  const availableMaterials = useMemo(
    () => [...readyDocumentMaterials, ...materials.filter((item) => !readyDocumentMaterials.some((ready) => ready.id === item.id))],
    [materials, readyDocumentMaterials],
  );
  const catalogTargetMaterialId = isParallelWork ? activeParticipant?.materialId ?? session.materialId : session.materialId;
  const activeAssignedMaterial = canMonitorSubmissions && isParallelWork && activeParticipant && catalogTargetMaterialId
    ? availableMaterials.find((item) => item.id === catalogTargetMaterialId) ?? null
    : null;
  const missingMaterialId = catalogEnabled && canMonitorSubmissions && isParallelWork && activeParticipant && !activeAssignedMaterial
    ? catalogTargetMaterialId : null;
  const studentSubject = activeParticipant?.subject;
  const lookupKey = JSON.stringify([session.lessonId, studentSubject, missingMaterialId]);
  const [fetchedAssignment, setFetchedAssignment] = useState<{ key: string; material?: LessonMaterial; failed?: boolean } | null>(null);
  useEffect(() => {
    setFetchedAssignment(null);
    if (!missingMaterialId || !studentSubject) return;
    const controller = new AbortController();
    void fetchCatalogPreview(missingMaterialId, {lessonId:session.lessonId, participantSubject:studentSubject}, controller.signal)
      .then(value => { if (!controller.signal.aborted) setFetchedAssignment({key:lookupKey, material:value}); })
      .catch(() => { if (!controller.signal.aborted) setFetchedAssignment({key:lookupKey, failed:true}); });
    return () => controller.abort();
  }, [missingMaterialId, studentSubject, session.lessonId, lookupKey]);
  const fetched = fetchedAssignment?.key === lookupKey ? fetchedAssignment : null;
  const visibleMaterial = canMonitorSubmissions && isParallelWork ? activeAssignedMaterial ?? fetched?.material ?? null : material;
  const loading = materialLoading || Boolean(missingMaterialId && !fetched);
  const loadError = fetched?.failed ? t("classroom.messages.materialLoadFailed") : materialError;
  const {
    saveMaterialAnswers,
    submission,
    submissionMessage,
    submissionMonitorError,
    submissionSaving,
    submissionSnapshots,
  } = useLessonSubmission({ canMonitorSubmissions, material: visibleMaterial, session });
  const activeStudentSubmission = canMonitorSubmissions
    ? submissionSnapshots.find((item) => item.userSubject === activeParticipant?.subject) ?? null
    : null;
  const selectableMaterials = availableMaterials.filter((item) => item.status !== "ARCHIVED");
  const lessonScore = canMonitorSubmissions && activeParticipant
    ? activeStudentSubmission?.score ?? null
    : canMonitorSubmissions
      ? averageSubmissionScore(submissionSnapshots)
      : submission?.score ?? null;
  const [studentHealthState, setStudentHealthState] = useState<StudentHealthState>({});
  const healthSubjects = assignedParticipants.map((participant) => participant.subject);
  const healthSubjectKey = healthSubjects.join("|");
  const whiteboard = useLessonWhiteboard(session.lessonId, canMonitorSubmissions && session.workMode === "PARALLEL" ? activeParticipant?.subject ?? null : null);
  const activityRailVisible = activityRailOpen && !whiteboard.active && !coveredByLibraryGame
    && presentationMode !== "external-activity-focus";
  const messageInActivityRail = canMonitorSubmissions && activityRailVisible;
  useEffect(() => {
    onWhiteboardActiveChange?.(whiteboard.active);
    return () => onWhiteboardActiveChange?.(false);
  }, [onWhiteboardActiveChange, whiteboard.active]);

  const teacherAnnotationDocumentState = useCollaborationDocument({
    enabled: canMonitorSubmissions && Boolean(visibleMaterial) && !isParallelWork,
    lessonId: session.lessonId,
    materialId: visibleMaterial?.id,
    mode: "group",
  });
  const teacherAnnotationWorkspace = useYjsWorkspace({
    color: collaborationParticipantColor(profile?.subject ?? displayName),
    document: teacherAnnotationDocumentState.document,
    enabled: canMonitorSubmissions && Boolean(teacherAnnotationDocumentState.document),
    suspended: whiteboard.active || coveredByLibraryGame,
    onDocumentInvalid: teacherAnnotationDocumentState.invalidateDocument,
    participantName: displayName,
  });
  const teacherAnnotationSync = useMemo(() => {
    if (!teacherAnnotationDocumentState.document) {
      return null;
    }
    return {
      canRedo: teacherAnnotationWorkspace.annotationUndoState.canRedo,
      canUndo: teacherAnnotationWorkspace.annotationUndoState.canUndo,
      participants: teacherAnnotationWorkspace.participants,
      ready: teacherAnnotationWorkspace.connected,
      reconnectCount: teacherAnnotationWorkspace.reconnectCount,
      retry: teacherAnnotationWorkspace.retryConnection,
      redo: teacherAnnotationWorkspace.redoAnnotation,
      separateHistory: teacherAnnotationWorkspace.separateAnnotationHistory,
      elements: teacherAnnotationWorkspace.annotationElements,
      setElements: teacherAnnotationWorkspace.setAnnotationElements,
      status: teacherAnnotationWorkspace.status,
      undo: teacherAnnotationWorkspace.undoAnnotation,
      updateCursor: teacherAnnotationWorkspace.updateCursor,
    };
  }, [
    teacherAnnotationDocumentState.document?.id,
    teacherAnnotationWorkspace.annotationElements,
    teacherAnnotationWorkspace.annotationUndoState,
    teacherAnnotationWorkspace.connected,
    teacherAnnotationWorkspace.participants,
    teacherAnnotationWorkspace.reconnectCount,
    teacherAnnotationWorkspace.retryConnection,
    teacherAnnotationWorkspace.setAnnotationElements,
    teacherAnnotationWorkspace.status,
    teacherAnnotationWorkspace.redoAnnotation,
    teacherAnnotationWorkspace.separateAnnotationHistory,
    teacherAnnotationWorkspace.undoAnnotation,
    teacherAnnotationWorkspace.updateCursor,
  ]);
  const teacherHtmlGameSync = useMemo(
    () => teacherAnnotationWorkspace.htmlGameSync(true),
    [teacherAnnotationWorkspace.htmlGameSync],
  );
  const teacherViewportSync = useMemo(() => ({
    canPublish: true,
    clientId: teacherAnnotationWorkspace.workspaceClientId,
    publish: teacherAnnotationWorkspace.setMaterialViewport,
    ready: teacherAnnotationWorkspace.connected,
    state: teacherAnnotationWorkspace.materialViewport,
  }), [
    teacherAnnotationWorkspace.connected,
    teacherAnnotationWorkspace.materialViewport,
    teacherAnnotationWorkspace.setMaterialViewport,
    teacherAnnotationWorkspace.workspaceClientId,
  ]);
  const externalActivityBlocks = useMemo(
    () => visibleMaterial ? materialDocumentBlocks(visibleMaterial) : [],
    [visibleMaterial?.document, visibleMaterial?.id, visibleMaterial?.title],
  );
  const externalActivitiesEnabled = externalActivityFeatureEnabled();
  const teacherExternalActivitySync = useExternalActivitySession({
    blocks: externalActivityBlocks,
    suspended: whiteboard.active || coveredByLibraryGame,
    enabled: canMonitorSubmissions && !isParallelWork && externalActivitiesEnabled,
    isHost: canMonitorSubmissions,
    participantColor: collaborationParticipantColor(profile?.subject ?? displayName),
    participantName: displayName,
    realtime: teacherAnnotationWorkspace.externalActivityRealtime,
  });

  useEffect(() => {
    setTeacherTaskVisible((current) => teacherTaskVisibilityAfterSharedGame(
      current,
      canMonitorSubmissions,
      teacherHtmlGameSync.presentedBlockId,
    ));
  }, [canMonitorSubmissions, teacherHtmlGameSync.presentedBlockId]);

  useEffect(() => {
    if (canMonitorSubmissions && teacherExternalActivitySync.active?.visible) setTeacherTaskVisible(true);
  }, [canMonitorSubmissions, teacherExternalActivitySync.active?.visible]);

  useEffect(() => {
    if (!canMonitorSubmissions || teacherWorkParticipants.length === 0) {
      setActiveStudentSubject(null);
      setTeacherTaskVisible(false);
      return;
    }

    if (!activeStudentSubject || !teacherWorkParticipants.some((participant) => participant.subject === activeStudentSubject)) {
      setActiveStudentSubject(teacherWorkParticipants[0]?.subject ?? null);
      setTeacherTaskVisible(false);
    }
  }, [activeStudentSubject, canMonitorSubmissions, teacherWorkParticipantKey]);

  useEffect(() => {
    if (!isParallelWork || !canMonitorSubmissions) {
      setStudentHealthState({});
      return;
    }

    setStudentHealthState((current) => updateStudentHealthState(current, submissionSnapshots, healthSubjects));
  }, [canMonitorSubmissions, healthSubjectKey, isParallelWork, submissionSnapshots]);

  function selectStudentWork(subject: string) {
    setActiveStudentSubject(subject);
    setTeacherTaskVisible(false);
    setStudentHealthState((current) => acknowledgeStudentHealth(current, subject));
  }

  const activeParticipantLabel = activeParticipant?.displayName ?? activeParticipant?.username ?? activeParticipant?.subject ?? "";

  const ownerSubject = canMonitorSubmissions ? activeParticipant?.subject : profile?.subject;
  const vocabulary = (
    <VocabularyLessonDialog
      ownerLabel={canMonitorSubmissions ? activeParticipantLabel : undefined}
      ownerSubject={ownerSubject}
      onStartPractice={canMonitorSubmissions && vocabularyFeatures.live ? () => void startVocabularyPractice() : undefined}
      recipientSubjects={canMonitorSubmissions ? session.participants.map((participant) => participant.subject) : undefined}
      source={{ sourceType: "LESSON", lessonId: session.lessonId, materialId: visibleMaterial?.id,
        ownerSubject: canMonitorSubmissions ? ownerSubject : undefined }}
      triggerClassName={vocabularyHost ? "playsay-camera-dictionary-button" : canMonitorSubmissions ? "playsay-teacher-toolbar-vocabulary" : "playsay-vocabulary-trigger"}
      triggerLabelClassName={vocabularyHost ? undefined : canMonitorSubmissions ? "playsay-teacher-toolbar-action-label" : "playsay-vocabulary-trigger-label"}
    />
  );
  const vocabularyUnderCameras = vocabularyUnderCamerasMode(vocabularyHost, inlineVocabulary) === "inline" ? (
    <LessonVocabularyInline
      ownerLabel={canMonitorSubmissions ? activeParticipantLabel : undefined}
      ownerSubject={ownerSubject}
      onStartPractice={canMonitorSubmissions && vocabularyFeatures.live ? () => void startVocabularyPractice() : undefined}
      recipientSubjects={canMonitorSubmissions ? session.participants.map((participant) => participant.subject) : undefined}
      source={{ sourceType: "LESSON", lessonId: session.lessonId, materialId: visibleMaterial?.id,
        ownerSubject: canMonitorSubmissions ? ownerSubject : undefined }}
    />
  ) : vocabulary;
  const whiteboardTabs = whiteboard.enabled || whiteboard.error ? <nav className="playsay-whiteboard-tabs" aria-label={t("whiteboard.surfaces")}>
        <button type="button" aria-pressed={!whiteboard.active} disabled={!whiteboard.enabled || !whiteboard.board || !canMonitorSubmissions || whiteboard.pending} onClick={() => void whiteboard.update({ activeSurface: "MATERIAL" })}>{t("whiteboard.material")}</button>
        <button type="button" aria-pressed={whiteboard.active} disabled={!whiteboard.enabled || !canMonitorSubmissions || whiteboard.pending || (session.workMode === "PARALLEL" && !activeParticipant)} onClick={() => void whiteboard.present()}>{t("whiteboard.title")}</button>
        {whiteboard.error ? <span role="alert">{t("whiteboard.failed")} <button type="button" onClick={() => void whiteboard.refresh()}>{t("whiteboard.retry")}</button></span> : null}
      </nav> : null;
  const submissionsMonitor = (
    <MaterialSubmissionsMonitor
      activeStudentSubject={activeParticipant?.subject ?? null}
      error={submissionMonitorError}
      health={isParallelWork ? studentHealthViews(studentHealthState) : undefined}
      onSelectStudent={isParallelWork ? selectStudentWork : undefined}
      participants={isParallelWork ? assignedParticipants : undefined}
      submissions={submissionSnapshots}
    />
  );
  const submissionsMonitorOrEmpty = submissionSnapshots.length || submissionMonitorError || isParallelWork
    ? submissionsMonitor
    : <p className="playsay-lesson-panel-empty">{t("classroom.lessonPanel.noAnswers")}</p>;
  const answerKeys = submissionSnapshots.map((item) => `${item.id}:${item.updatedAt}`);
  const answerKeysJoined = answerKeys.join("|");
  const [seenAnswerKeys, setSeenAnswerKeys] = useState<ReadonlySet<string>>(() => new Set());
  const newAnswers = canMonitorSubmissions ? answerKeys.filter((key) => !seenAnswerKeys.has(key)).length : 0;
  const answersInView = activityRailVisible && lessonPanelTab === "ANSWERS";
  useEffect(() => {
    if (answersInView) setSeenAnswerKeys(new Set(answerKeysJoined ? answerKeysJoined.split("|") : []));
  }, [answerKeysJoined, answersInView]);
  useEffect(() => {
    const node = workbenchRef.current;
    if (!node) return;
    const measure = () => setWorkbenchWidth(node.getBoundingClientRect().width);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const lessonPanelLayout: LessonPanelLayout = mobileMenuHost
    ? "overlay"
    : tabletLayout
      ? "tablet"
      : lessonPanelDocks(workbenchWidth) ? "docked" : "overlay";
  function openLessonPanel(tab: LessonPanelTab) {
    setLessonPanelTab(tab);
    setActivityRailOpen(true);
  }
  // Outside the phone menu the switch shares the single lesson row; while a library game covers
  // the workbench it keeps its own row, the only part of the workbench that stays visible.
  const rowSurfaceSwitch = !mobileMenuHost && !coveredByLibraryGame ? whiteboardTabs : null;
  const lessonPanelAction = (
    <Button
      aria-expanded={activityRailVisible}
      aria-label={newAnswers > 0 ? t("classroom.lessonPanel.toggle", { count: newAnswers }) : t("classroom.activityRail.open")}
      className="playsay-lesson-panel-toggle"
      onClick={() => setActivityRailOpen((current) => !current)}
      type="button"
      variant="outline"
    >
      <PanelRight className="h-4 w-4" />
      <span className="playsay-teacher-toolbar-action-label">{t("classroom.activityRail.open")}</span>
      {newAnswers > 0 ? <span aria-hidden="true" className="playsay-lesson-panel-badge">{newAnswers}</span> : null}
    </Button>
  );
  const lessonHeader = canMonitorSubmissions ? (
        <TeacherLessonToolbar
          activityRailAction={lessonPanelAction}
          pageSelectRef={rowPageSelect ? setPageSelectHost : undefined}
          surfaceSwitch={rowSurfaceSwitch}
          title={visibleMaterial?.title ?? null}
          activeStudentSubject={activeParticipant?.subject ?? null}
          assigningMaterial={assigningMaterial}
          canManageMaterial={canManageMaterial}
          canUploadDocument={canAssignLessons(profile) && documentMaterialsEnabled()}
          currentMaterialId={session.materialId}
          compact
          materials={selectableMaterials}
          onAssignMaterial={() => void assignMaterial()}
          onSelectMaterial={setSelectedMaterialId}
          onSelectStudent={selectStudentWork}
          onUploadHtmlGamePage={isParallelWork ? undefined : (file) => void uploadHtmlGamePage(file)}
          onUploadImagePage={isParallelWork ? undefined : (file) => void uploadImagePage(file)}
          onUploadDocumentPage={documentMaterialsEnabled() ? (file) => void uploadDocumentPage(file) : undefined}
          participants={teacherWorkParticipants}
          selectedMaterialId={selectedMaterialId}
          uploadingHtmlGamePage={uploadingHtmlGamePage}
          uploadingImagePage={uploadingImagePage}
          uploadingDocumentPage={uploadingDocumentPage}
          vocabularyAction={lessonRowShowsVocabulary(vocabularyHost) ? vocabulary : null}
        />
      ) : (
        <header className="playsay-workbench-topbar">
          {mobileMenuHost ? null : (
            <div className="playsay-lesson-row-context">
              {rowSurfaceSwitch}
              {visibleMaterial ? <span className="playsay-lesson-row-title" title={visibleMaterial.title}>{visibleMaterial.title}</span> : null}
              {rowPageSelect ? <div className="playsay-lesson-row-pages" ref={setPageSelectHost} /> : null}
            </div>
          )}

          <div className="playsay-workbench-tools">
            {lessonRowShowsVocabulary(vocabularyHost) ? vocabulary : null}
            <div className="playsay-lesson-statusline">
              <span className="inline-flex items-center gap-1.5">
                <Clock3 className="h-4 w-4 text-primary" />
                {formatLessonRange(session.lessonStartsAt, session.lessonEndsAt, translate)}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Users className="h-4 w-4 text-primary" />
                {formatParticipantCount(session.participants.length, translate)}
              </span>
            </div>
          </div>
        </header>
      );
  return (
    <LessonChrome.Provider value>
    <LessonPageSelectHost.Provider value={rowPageSelect ? pageSelectHost : null}>
    <LessonPagePickerHost.Provider value={mobileMenuHost ? null : panelPagesHost}>
    <section ref={workbenchRef} className="playsay-workbench" data-lesson-panel={lessonPanelLayout} data-vocabulary-practice={liveVocabulary.practice ? true : undefined} data-work-mode={session.workMode} data-presentation-mode={presentationMode} data-whiteboard-active={whiteboard.active} data-library-game-covered={coveredByLibraryGame} style={coveredByLibraryGame && !whiteboard.enabled ? { display: "none" } : undefined}>
      {vocabularyHost && createPortal(vocabularyUnderCameras, vocabularyHost)}
      {mobileMenuHost ? createPortal(
        <>
          {visibleMaterial ? <h2 className="playsay-mobile-lesson-menu-title">{visibleMaterial.title}</h2> : null}
          {whiteboardTabs}
          {lessonHeader}
        </>,
        mobileMenuHost,
      ) : (
        <>
          {lessonHeader}
          {rowSurfaceSwitch ? null : whiteboardTabs}
        </>
      )}
      {whiteboard.board ? <div hidden={!whiteboard.active}>
        <LessonWhiteboard key={whiteboard.board.document.id} board={whiteboard.board} actor={profile?.subject ?? session.identity} name={displayName} active={whiteboard.active} pending={whiteboard.pending} onUpdate={command => void whiteboard.update(command)} targetLabel={session.workMode === "PARALLEL" ? activeParticipantLabel || displayName : t("whiteboard.group")}/>
      </div> : null}
      <CollaborationSuspensionContext.Provider value={whiteboard.active || coveredByLibraryGame}>
      <div className="playsay-workbench-layout" hidden={whiteboard.active || coveredByLibraryGame} inert={whiteboard.active || coveredByLibraryGame}>
      <div className="playsay-workbench-body">

        {assignmentMessage && !messageInActivityRail ? (
          <div className="playsay-lesson-inline-message" role="alert" tabIndex={0}>
            {assignmentMessage}
          </div>
        ) : null}

        {vocabularyFeatures.live && (liveVocabulary.error || vocabularyStartError) ? (
          <div role="alert"><p>{t(vocabularyStartError ? "vocabulary.practice.errors.start" : "vocabulary.practice.errors.save")}</p><Button onClick={() => void (vocabularyStartError ? startVocabularyPractice() : liveVocabulary.refresh())}>{t("vocabulary.practice.actions.retry")}</Button></div>
        ) : null}
        {vocabularyFeatures.live && liveVocabulary.practice ? (
          <VocabularyLiveStage
            activeStudentSubject={activeParticipant?.subject}
            canManage={canMonitorSubmissions}
            onClose={() => liveVocabulary.setPractice(null)}
            onPracticeChange={liveVocabulary.setPractice}
            practice={liveVocabulary.practice}
            profileSubject={profile?.subject}
            selectedStudentSubject={activeParticipant?.subject}
            teacherPlayerOnly={canMonitorSubmissions && vocabularyFeatures.personalPracticeV2}
          />
        ) : null}

        <div
          aria-hidden={liveVocabulary.practice ? "true" : undefined}
          className={liveVocabulary.practice ? "hidden" : "contents"}
        >
        {canMonitorSubmissions && visibleMaterial && mobileMenuHost ? createPortal(submissionsMonitor, mobileMenuHost) : null}

        {isParallelWork && externalActivityBlocks.some((block) => block.type === "externalActivity") ? (
          <div className="playsay-lesson-inline-message" role="status">{t("materials.externalActivity.parallelUnsupported")}</div>
        ) : null}

        {loading ? (
          <div className="playsay-task-board playsay-material-loading">
            <Loader2 className="h-5 w-5 animate-spin text-primary" />
            <span>{t("classroom.material.loading")}</span>
          </div>
        ) : visibleMaterial ? (
          canMonitorSubmissions ? (
            teacherTaskVisible ? (
              isParallelWork && activeParticipant ? <ParallelTeacherWorkspace
                key={`${session.lessonId}:${visibleMaterial.id}:${activeParticipant.subject}:${profile?.subject}:${profile?.roles.includes("TEACHER")}`}
                canViewUnallocated={profile?.roles.includes("TEACHER") ?? false}
                displayName={displayName}
                lessonId={session.lessonId}
                material={visibleMaterial}
                onSaveAnswers={(content) => void saveMaterialAnswers(content, activeParticipant.subject)}
                onPresentationModeChange={onPresentationModeChange}
                parallelWork
                profileSubject={profile?.subject}
                score={lessonScore}
                studentSubject={activeParticipant.subject}
                submission={activeStudentSubmission}
                submissionMessage={submissionMessage}
                submissionSaving={submissionSaving}
                teacherName={session.teacherName ?? displayName}
                teacherSubject={session.teacherSubject}
              /> : <LessonTaskCanvas
                actorSubject={profile?.subject ?? session.identity}
                canControlPages={!isParallelWork}
                collaborationControls={null}
                lessonId={session.lessonId}
                material={visibleMaterial}
                annotationSync={isParallelWork ? null : teacherAnnotationSync}
                exerciseSync={isParallelWork ? undefined : teacherAnnotationWorkspace.exerciseSync}
                htmlGameSync={isParallelWork ? undefined : teacherHtmlGameSync}
                videoSync={isParallelWork ? undefined : teacherAnnotationWorkspace.videoSync}
                externalActivitySync={isParallelWork ? undefined : teacherExternalActivitySync}
                liveActivePageId={liveActivePageId}
                onSaveAnswers={(content) => void saveMaterialAnswers(content, activeParticipant?.subject)}
                onPresentationModeChange={onPresentationModeChange}
                score={lessonScore}
                submission={activeStudentSubmission}
                submissionMessage={submissionMessage}
                submissionSaving={submissionSaving}
                teacherName={session.teacherName ?? displayName}
                viewportSync={isParallelWork ? undefined : teacherViewportSync}
              />
            ) : (
              <div className="playsay-task-board playsay-teacher-task-reveal">
                <BookOpen className="h-5 w-5 text-primary" />
                <div>
                  <strong>{t("classroom.teacherTask.hiddenTitle")}</strong>
                  <span>{t("classroom.teacherTask.credit", { name: activeParticipantLabel })}</span>
                </div>
                <Button disabled={!activeParticipant} onClick={() => setTeacherTaskVisible(true)} type="button">
                  <Eye className="h-4 w-4" />
                  {t("classroom.teacherTask.show")}
                </Button>
              </div>
            )
          ) : (
            <StudentLiveWorkspace
              key={`${session.lessonId}:${visibleMaterial.id}:${profile?.subject ?? "student"}`}
              displayName={displayName}
              lessonId={session.lessonId}
              material={visibleMaterial}
              onSaveAnswers={(content) => void saveMaterialAnswers(content)}
              onPresentationModeChange={onPresentationModeChange}
              profileSubject={profile?.subject}
              parallelWork={isParallelWork}
              score={lessonScore}
              sharedPresenceEnabled={studentSharedPresenceEnabled}
              submission={submission}
              submissionMessage={submissionMessage}
              submissionSaving={submissionSaving}
              teacherName={session.teacherName ?? displayName}
              teacherSubject={session.teacherSubject}
            />
          )
        ) : canManageMaterial ? (
          <div className="playsay-task-board playsay-material-loading">
            <BookOpen className="h-5 w-5 text-primary" />
            <span>{t("classroom.material.selectForLesson")}</span>
          </div>
        ) : (
          <>
            {loadError ? (
              <div className="mb-2 rounded-2xl border border-border bg-muted/70 p-3 text-sm font-semibold text-muted-foreground">
                {loadError}
              </div>
            ) : null}
            <LessonTaskCanvas
              lessonId={session.lessonId}
              onSaveAnswers={(content) => void saveMaterialAnswers(content)}
              onPresentationModeChange={onPresentationModeChange}
              score={lessonScore}
              submission={submission}
              submissionMessage={submissionMessage}
              submissionSaving={submissionSaving}
              teacherName={session.teacherName ?? displayName}
            />
          </>
        )}
        </div>
      </div>
      {canMonitorSubmissions ? (
        <LessonActivityRail
          answers={mobileMenuHost ? undefined : visibleMaterial ? submissionsMonitorOrEmpty : undefined}
          layout={lessonPanelLayout}
          materialsEnabled={catalogEnabled ? canMonitorSubmissions : canManageMaterial || (canMonitorSubmissions && documentMaterialsEnabled())}
          catalogPicker={catalogEnabled ? <LiveMaterialPicker
            key={[session.lessonId, session.workMode, isParallelWork ? activeParticipant?.subject : "", session.lessonStatus].join("/")}
            lessonId={session.lessonId} expectedMaterialId={catalogTargetMaterialId ?? null}
            participant={isParallelWork ? activeParticipant ?? undefined : undefined}
            disabled={assigningMaterial || (isParallelWork && !activeParticipant) || session.lessonStatus === "COMPLETED" || session.lessonStatus === "CANCELLED"}
            onStale={lesson => { setCatalogStale(true); onCatalogPresented?.(lesson); }}
            onPresented={lesson => { setCatalogStale(false); onCatalogPresented?.(lesson); }}/> : undefined}
          newAnswers={newAnswers}
          onOpenTab={openLessonPanel}
          onTabChange={setLessonPanelTab}
          pages={!mobileMenuHost && visibleMaterial ? <LessonPanelBlocks material={visibleMaterial} pagesHostRef={setPanelPagesHost} workbench={workbenchRef} /> : undefined}
          personalEnabled={vocabularyFeatures.personalPracticeV2}
          showStrip={!mobileMenuHost && !tabletLayout && !whiteboard.active && !coveredByLibraryGame}
          tab={lessonPanelTab}
          assignmentMessage={catalogStale ? t("catalog.stale") : assignmentMessage}
          assigningMaterial={assigningMaterial}
          currentMaterialId={session.materialId}
          lessonId={session.lessonId}
          materials={selectableMaterials}
          onAssignMaterial={() => void assignMaterial()}
          onClose={() => setActivityRailOpen(false)}
          onPracticeChange={(practice) => {
            liveVocabulary.setPractice(practice);
            if (practice) setActivityRailOpen(true);
          }}
          onSelectMaterial={setSelectedMaterialId}
          onSelectStudent={selectStudentWork}
          onUploadHtmlGamePage={isParallelWork ? undefined : (file) => void uploadHtmlGamePage(file)}
          onUploadImagePage={isParallelWork ? undefined : (file) => void uploadImagePage(file)}
          onUploadDocumentPage={documentMaterialsEnabled() ? (file) => void uploadDocumentPage(file) : undefined}
          open={activityRailVisible}
          owners={session.participants.map((participant) => ({
            name: participant.displayName ?? participant.username ?? participant.subject,
            presence: session.participantPresence[participant.subject] === "ONLINE" ? "PRESENT" : "ABSENT",
            subject: participant.subject,
            username: participant.username,
          }))}
          practice={liveVocabulary.practice}
          selectedMaterialId={selectedMaterialId}
          selectedStudentSubject={activeParticipant?.subject ?? null}
          uploadingHtmlGamePage={uploadingHtmlGamePage}
          uploadingImagePage={uploadingImagePage}
          uploadingDocumentPage={uploadingDocumentPage}
        />
      ) : null}
      </div>
      </CollaborationSuspensionContext.Provider>
    </section>
    </LessonPagePickerHost.Provider>
    </LessonPageSelectHost.Provider>
    </LessonChrome.Provider>
  );
}

/**
 * The vocabulary sits beside the cameras when the lesson gives it a host there (an individual
 * lesson's camera column or phone menu); every other lesson, group lessons included, keeps it in
 * the lesson row.
 */
export function lessonRowShowsVocabulary(vocabularyHost: HTMLElement | null | undefined): boolean {
  return !vocabularyHost;
}

export function teacherTaskVisibilityAfterLiveUpload(
  current: boolean,
  canMonitorSubmissions: boolean,
  liveActivePageId: string | null,
): boolean {
  return current || (canMonitorSubmissions && Boolean(liveActivePageId));
}

export function teacherTaskVisibilityAfterSharedGame(
  current: boolean,
  canMonitorSubmissions: boolean,
  presentedBlockId: string | null,
): boolean {
  return current || (canMonitorSubmissions && Boolean(presentedBlockId));
}

export function shouldEnableSharedMaterialPresence({
  canMonitorSubmissions,
  isParallelWork,
  workMode,
}: {
  canMonitorSubmissions: boolean;
  isParallelWork: boolean;
  workMode: ScheduledLesson["workMode"];
}): boolean {
  return !canMonitorSubmissions && !isParallelWork && workMode === "SHARED";
}

/** Panel width (22rem) plus the narrowest material area that still reads well beside it. */
const LESSON_PANEL_WIDTH = 352;
const LESSON_PANEL_MIN_MATERIAL_WIDTH = 900;
const LESSON_PANEL_STORAGE_KEY = "playsay.lessonPanel.open";

export function lessonPanelDocks(workbenchWidth: number): boolean {
  return workbenchWidth - LESSON_PANEL_WIDTH >= LESSON_PANEL_MIN_MATERIAL_WIDTH;
}

function initialLessonPanelOpen(hasMaterial: boolean): boolean {
  try {
    const stored = window.localStorage.getItem(LESSON_PANEL_STORAGE_KEY);
    if (stored === "true" || stored === "false") return stored === "true";
  } catch {
    // Storage can be unavailable in private modes; fall back to the default below.
  }
  // Without material the teacher's first step is choosing one, so the panel starts open on
  // wide screens.
  return !hasMaterial && typeof window.matchMedia === "function" && !window.matchMedia("(max-width: 64rem)").matches;
}

function rememberLessonPanelOpen(open: boolean) {
  try {
    window.localStorage.setItem(LESSON_PANEL_STORAGE_KEY, String(open));
  } catch {
    // Remembering the panel is a convenience only.
  }
}

/**
 * What sits under the cameras: the inline lesson vocabulary in an individual desktop lesson, the vocabulary button
 * where the camera column exists on smaller screens, and nothing when the lesson has no camera column.
 */
export function vocabularyUnderCamerasMode(
  vocabularyHost: HTMLElement | null | undefined,
  inlineVocabulary: boolean,
): "inline" | "button" | "none" {
  if (!vocabularyHost) return "none";
  return inlineVocabulary ? "inline" : "button";
}
