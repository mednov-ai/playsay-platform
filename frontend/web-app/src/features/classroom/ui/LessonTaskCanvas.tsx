import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { FileText, Loader2, Send } from "lucide-react";
import { createPortal } from "react-dom";
import { Button } from "../../../components/ui/button";
import {
  type LessonMaterial,
  type LessonMaterialJson,
  type LessonMaterialSubmission,
} from "../../../shared/api/playsay";
import { useLessonAnnotation } from "../hooks/useLessonAnnotation";
import {
  LessonMaterialDocumentView,
  editorDocumentFromJson,
  materialAnswersFromSubmission,
  materialPageAcceptsAnswers,
  materialLiveScore,
  type MaterialAnswerBlock,
  type MaterialAnswerState,
  type MaterialHtmlGameSync,
  type MaterialExternalActivitySync,
  type MaterialExerciseSync,
  type MaterialVideoSync,
} from "../../materials";
import { imageAnnotationGeometry, isOverAnnotationImage } from "../model/imageAnnotationGeometry";
import { pptxAnnotationBaseline, pptxAnnotationGeometry, pptxSlideAnnotationGeometry, type PptxAnnotationBaseline } from "../model/pptxAnnotationGeometry";
import { annotationElementsForPage, isPptxSlideAnnotationId, type AnnotationElement } from "../model/annotation";
import type { CollaborationCursor, CollaborationParticipant } from "../hooks/useYjsWorkspace";
import { useAppTranslation } from "../../../shared/i18n";
import { useImageFit } from "../../materials/hooks/useImageFit";
import { PresenceCursorLayer } from "./PresenceCursorLayer";
import { AnnotationLayer, type AnnotationLayerBounds } from "./AnnotationLayer";
import { AnnotationToolbar, CompactAnnotationToolbar } from "./AnnotationToolbar";
import { MobileLessonBarHostsContext } from "../model/mobileLessonBar";
import {
  isMaterialViewportNewer,
  type MaterialViewportPublishOptions,
  type MaterialViewportState,
  type MaterialViewportUpdate,
} from "../model/materialViewport";

type LiveAnnotationSync = {
  canRedo?: boolean;
  canUndo?: boolean;
  elements: AnnotationElement[];
  participants: CollaborationParticipant[];
  ready: boolean;
  reconnectCount?: number;
  retry?: () => void;
  redo?: () => void;
  separateHistory?: () => void;
  setElements: (updater: (current: AnnotationElement[]) => AnnotationElement[]) => void;
  undo?: () => void;
  updateCursor: (cursor: CollaborationCursor | null) => void;
  status?: string;
};

type MaterialViewportSync = {
  canPublish?: boolean;
  clientId: number | null;
  publish: (
    viewport: MaterialViewportUpdate,
    options?: MaterialViewportPublishOptions,
  ) => void;
  ready: boolean;
  state: MaterialViewportState | null;
};

export type LessonPresentationMode = "default" | "html-game-focus" | "image-focus" | "external-activity-focus" | "document-focus";

function mobilePptxStage(node: HTMLElement, viewport: MaterialViewportState): HTMLElement | null {
  const stages = Array.from(node.querySelectorAll<HTMLElement>(".playsay-document-viewer[data-format='PPTX'] .playsay-document-stage"));
  if (viewport.documentBlockId && viewport.documentRevision) {
    const anchor = `${viewport.documentBlockId}:${viewport.documentRevision}:`;
    return stages.find((stage) => stage.dataset.playsayAnnotationAnchorId?.startsWith(anchor)) ?? null;
  }
  return stages.length === 1 ? stages[0] : null;
}

function revealStageTop(node: HTMLElement, stage: HTMLElement, top: number): number {
  const stageTop = node.scrollTop + stage.getBoundingClientRect().top - node.getBoundingClientRect().top;
  return Math.min(top, Math.max(0, stageTop));
}

export function LessonTaskCanvas({
  actorSubject,
  annotationSync,
  readOnlyAnnotation,
  collaborationControls,
  lessonId,
  material,
  onSaveAnswers,
  score,
  submission,
  submissionMessage,
  submissionSaving,
  teacherName,
  canControlPages = false,
  htmlGameSync,
  exerciseSync,
  videoSync,
  externalActivitySync,
  liveActivePageId,
  onPresentationModeChange,
  viewportSync,
}: {
  actorSubject?: string | null;
  annotationSync?: LiveAnnotationSync | null;
  readOnlyAnnotation?: { elements: AnnotationElement[]; activePageId: string };
  canControlPages?: boolean;
  htmlGameSync?: MaterialHtmlGameSync;
  exerciseSync?: MaterialExerciseSync;
  videoSync?: MaterialVideoSync;
  externalActivitySync?: MaterialExternalActivitySync;
  liveActivePageId?: string | null;
  onPresentationModeChange?: (mode: LessonPresentationMode) => void;
  viewportSync?: MaterialViewportSync;
  collaborationControls?: ReactNode;
  lessonId: string;
  material?: LessonMaterial | null;
  onSaveAnswers: (content: LessonMaterialJson) => void;
  score: number | null;
  submission: LessonMaterialSubmission | null;
  submissionMessage: string | null;
  submissionSaving: boolean;
  teacherName: string;
}) {
  const { t } = useAppTranslation();
  const mobileToolHost = useContext(MobileLessonBarHostsContext)?.toolHost ?? null;
  const document = useMemo(
    () => (material ? editorDocumentFromJson(material.document, material.title) : null),
    [material],
  );
  const firstPageId = document?.pages[0]?.id ?? null;
  const {
    activePageId,
    conflictDraftAvailable,
    recoverConflictDraft,
    addMindMapNode,
    annotationColor,
    annotationElements,
    annotationFontSize,
    annotationStrokeWidth,
    annotationTool,
    beginAnnotation,
    beginElementMove,
    beginElementResize,
    beginTextEditing,
    canRedo,
    canUndo,
    deleteSelectedElement,
    editingElementId,
    endAnnotation,
    extendAnnotation,
    finishTextEditing,
    handleMindMapKey,
    mindMapLimitReached,
    redo,
    reanchorElement,
    selectedElementId,
    setActivePageId,
    setAnnotationTool,
    setSelectedElementId,
    undo,
    updateAnnotationText,
    updateAnnotationElementSize,
    updateSelectedColor,
    updateSelectedFontSize,
    updateSelectedStrokeWidth,
  } = useLessonAnnotation({
    actorSubject,
    controlledAnnotation: readOnlyAnnotation ? { key: "unallocated", elements: readOnlyAnnotation.elements, setElements: () => undefined } : undefined,
    initialPageId: readOnlyAnnotation?.activePageId ?? firstPageId, lessonId, liveAnnotation: annotationSync, materialId: material?.id,
  });
  const [recoveryFailed, setRecoveryFailed] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [answers, setAnswers] = useState<MaterialAnswerState>({});
  const effectiveAnswers = exerciseSync?.answers ?? answers;
  const [presentationMode, setPresentationMode] = useState<LessonPresentationMode>("default");
  const [focusedBlockId, setFocusedBlockId] = useState<string | null>(null);
  const activePage = document?.pages.find((page) => page.id === activePageId) ?? document?.pages[0] ?? null;
  const singleImagePage = activePage?.layout === "STATIC_IMAGE" && activePage.blocks.length === 1
    && ["image", "generatedImage"].includes(activePage.blocks[0].type);
  const materialSurfaceRef = useRef<HTMLDivElement>(null);
  const taskDocumentRef = useRef<HTMLDivElement>(null);
  const documentScrollBeforeImageFocusRef = useRef<{ left: number; top: number } | null>(null);
  useImageFit(taskDocumentRef, ".playsay-rendered-image-static", singleImagePage && !readOnlyAnnotation && presentationMode === "default");
  const previousPresentationModeRef = useRef<LessonPresentationMode>("default");
  const annotationToolBeforeGameRef = useRef<typeof annotationTool | null>(null);
  const applyingRemoteViewportRef = useRef(false);
  const viewportCheckedRef = useRef(false);
  const appliedRemoteViewportRef = useRef<MaterialViewportState | null>(null);
  const appliedDocumentPresentationRef = useRef<string | null>(null);
  const mobileDocumentRevealRef = useRef<MaterialViewportState | null>(null);
  const expectedRemoteScrollRef = useRef<{
    left: number;
    node: HTMLElement;
    top: number;
  } | null>(null);
  const suppressTransitionScrollPublishRef = useRef(false);
  const transitionScrollFrameRef = useRef<number | null>(null);
  const lastViewportPublishAtRef = useRef(0);
  const viewportPublishTimerRef = useRef<number | null>(null);
  const viewportReapplyFrameRef = useRef<number | null>(null);
  const localScrollActiveRef = useRef(false);
  const [viewportResumeVersion, setViewportResumeVersion] = useState(0);
  const cancelLocalScrollRef = useRef<() => void>(() => {});
  const scrollIntentRef = useRef<{
    activePointerId: number | null;
    expiresAt: number;
    node: HTMLElement | null;
  }>({ activePointerId: null, expiresAt: 0, node: null });
  const lastNormalizedViewportRef = useRef<Pick<
    MaterialViewportUpdate,
    "materialId" | "pageId" | "presentationMode" | "scrollContainer" | "x" | "y"
  > | null>(null);

  useLayoutEffect(() => {
    const taskDocument = taskDocumentRef.current;
    const previousMode = previousPresentationModeRef.current;
    previousPresentationModeRef.current = presentationMode;
    if (!taskDocument) return;

    const suppressTransitionScrollPublish = () => {
      suppressTransitionScrollPublishRef.current = true;
      if (viewportPublishTimerRef.current !== null) {
        window.clearTimeout(viewportPublishTimerRef.current);
        viewportPublishTimerRef.current = null;
      }
      if (transitionScrollFrameRef.current !== null) {
        window.cancelAnimationFrame(transitionScrollFrameRef.current);
      }
      transitionScrollFrameRef.current = window.requestAnimationFrame(() => {
        transitionScrollFrameRef.current = null;
        suppressTransitionScrollPublishRef.current = false;
      });
    };

    if (previousMode !== "image-focus" && presentationMode === "image-focus") {
      documentScrollBeforeImageFocusRef.current = {
        left: taskDocument.scrollLeft,
        top: taskDocument.scrollTop,
      };
      suppressTransitionScrollPublish();
      taskDocument.scrollLeft = 0;
      taskDocument.scrollTop = 0;
      return;
    }

    if (previousMode === "image-focus" && presentationMode !== "image-focus") {
      const previousScroll = documentScrollBeforeImageFocusRef.current;
      documentScrollBeforeImageFocusRef.current = null;
      if (previousScroll) {
        suppressTransitionScrollPublish();
        taskDocument.scrollLeft = previousScroll.left;
        taskDocument.scrollTop = previousScroll.top;
      }
    }
  }, [presentationMode]);

  useEffect(() => () => {
    if (transitionScrollFrameRef.current !== null) {
      window.cancelAnimationFrame(transitionScrollFrameRef.current);
      transitionScrollFrameRef.current = null;
    }
    if (viewportReapplyFrameRef.current !== null) {
      window.cancelAnimationFrame(viewportReapplyFrameRef.current);
      viewportReapplyFrameRef.current = null;
    }
  }, []);

  const annotationAnchors = useAnnotationAnchors(
    materialSurfaceRef,
    activePage?.id ?? null,
    presentationMode,
  );
  const visibleAnnotationElements = annotationElementsForPage(annotationElements, activePage?.id ?? activePageId);
  const legacyAnchorId = activePage?.layout === "STATIC_IMAGE"
    ? activePage.blocks.find((block) => block.type === "image" || block.type === "generatedImage")?.id
    : annotationAnchors.find((anchor) => anchor.focused)?.id;
  const pageAnnotationElements = visibleAnnotationElements.filter((element) => (
    !element.anchorId && !legacyAnchorId
  ));
  const selectedAnnotationElement = selectedElementId
    ? visibleAnnotationElements.find((element) => element.id === selectedElementId) ?? null
    : null;
  const activePageAcceptsAnswers = materialPageAcceptsAnswers(activePage);

  useEffect(() => {
    const submittedAnswers = materialAnswersFromSubmission(submission);
    setAnswers(submittedAnswers);
    exerciseSync?.seedAnswers(submittedAnswers);
  }, [exerciseSync?.seedAnswers, material?.id, submission?.id, submission?.updatedAt]);

  useEffect(() => () => exerciseSync?.updateInteraction(null), [exerciseSync?.updateInteraction, material?.id]);

  useEffect(() => {
    if (liveActivePageId && document?.pages.some((page) => page.id === liveActivePageId)) {
      setActivePageId(liveActivePageId);
    }
  }, [document, liveActivePageId, setActivePageId]);

  useEffect(() => {
    onPresentationModeChange?.(presentationMode);
  }, [onPresentationModeChange, presentationMode]);

  useEffect(() => {
    if (presentationMode === "html-game-focus") {
      if (annotationToolBeforeGameRef.current === null) {
        annotationToolBeforeGameRef.current = annotationTool;
      }
      if (annotationTool !== "pointer") {
        setAnnotationTool("pointer");
      }
      annotationSync?.updateCursor(null);
      return;
    }
    if (annotationToolBeforeGameRef.current !== null) {
      setAnnotationTool(annotationToolBeforeGameRef.current);
      annotationToolBeforeGameRef.current = null;
    }
    if (presentationMode === "external-activity-focus") {
      annotationSync?.updateCursor(null);
    }
  }, [annotationSync?.updateCursor, presentationMode, setAnnotationTool]);

  useEffect(() => () => onPresentationModeChange?.("default"), [onPresentationModeChange]);

  const publishViewport = useCallback((
    pageId = activePageId,
    mode = presentationMode,
    blockId = focusedBlockId,
    options?: MaterialViewportPublishOptions,
    documentPresentation?: {
      blockId: string;
      pageIndex: number;
      pdfLayout: "SINGLE" | "SPREAD";
      pdfSeparateCover: boolean;
      revision: string;
    },
  ) => {
    if (!viewportSync?.ready || viewportSync.canPublish === false || !material) return;
    const scrollContainer = mode === "image-focus" ? "image" : "document";
    const node = scrollContainer === "image"
      ? materialSurfaceRef.current?.querySelector<HTMLElement>(".playsay-material-focused-image") ?? null
      : taskDocumentRef.current;
    if (!node) return;
    const maxLeft = Math.max(0, node.scrollWidth - node.clientWidth);
    const maxTop = Math.max(0, node.scrollHeight - node.clientHeight);
    const nextViewport = {
      ...(blockId ? { focusedBlockId: blockId } : {}),
      ...(documentPresentation ? {
        documentBlockId: documentPresentation.blockId,
        documentPageIndex: documentPresentation.pageIndex,
        documentPdfLayout: documentPresentation.pdfLayout,
        documentPdfSeparateCover: documentPresentation.pdfSeparateCover,
        documentRevision: documentPresentation.revision,
      } : {}),
      materialId: material.id,
      pageId,
      presentationMode: mode,
      scrollContainer,
      x: maxLeft > 0 ? node.scrollLeft / maxLeft : 0,
      y: maxTop > 0 ? node.scrollTop / maxTop : 0,
    } satisfies MaterialViewportUpdate;
    lastNormalizedViewportRef.current = nextViewport;
    viewportSync.publish(nextViewport, options);
    lastViewportPublishAtRef.current = performance.now();
  }, [activePageId, focusedBlockId, material, presentationMode, viewportSync?.publish, viewportSync?.ready]);

  // Scroll state changes must not recreate DOM subscriptions or their pending timers.
  const publishViewportRef = useRef(publishViewport);
  useLayoutEffect(() => { publishViewportRef.current = publishViewport; }, [publishViewport]);
  const viewportSyncEnabled = Boolean(viewportSync);

  useEffect(() => {
    const node = presentationMode === "image-focus"
      ? materialSurfaceRef.current?.querySelector<HTMLElement>(".playsay-material-focused-image") ?? null
      : taskDocumentRef.current;
    if (!node || !viewportSyncEnabled) return undefined;

    let settleTimer: number | null = null;
    let dirty = false;
    let disposed = false;
    const cancelLocalScroll = () => {
      if (settleTimer !== null) window.clearTimeout(settleTimer);
      settleTimer = null;
      if (viewportPublishTimerRef.current !== null) window.clearTimeout(viewportPublishTimerRef.current);
      viewportPublishTimerRef.current = null;
      localScrollActiveRef.current = false;
      scrollIntentRef.current = { activePointerId: null, expiresAt: 0, node: null };
      dirty = false;
    };
    cancelLocalScrollRef.current = cancelLocalScroll;
    const settle = () => {
      settleTimer = null;
      if (scrollIntentRef.current.activePointerId !== null) return;
      const shouldPublish = dirty;
      cancelLocalScroll();
      if (disposed) return;
      if (shouldPublish) publishViewportRef.current();
      else setViewportResumeVersion((version) => version + 1);
    };
    const scheduleSettle = () => {
      if (settleTimer !== null) window.clearTimeout(settleTimer);
      // Extend on every local scroll, including inertia, not only wheel/touch input.
      settleTimer = window.setTimeout(settle, 200);
    };
    const markScrollIntent = (duration = 500) => {
      localScrollActiveRef.current = true;
      applyingRemoteViewportRef.current = false;
      mobileDocumentRevealRef.current = null;
      scheduleSettle();
      scrollIntentRef.current.node = node;
      scrollIntentRef.current.expiresAt = performance.now() + duration;
    };
    const handleWheelOrTouch = () => markScrollIntent();
    const handlePointerDown = (event: globalThis.PointerEvent) => {
      const verticalScrollbar = node.scrollHeight > node.clientHeight
        && event.clientX >= node.getBoundingClientRect().right - Math.max(16, node.offsetWidth - node.clientWidth);
      const horizontalScrollbar = node.scrollWidth > node.clientWidth
        && event.clientY >= node.getBoundingClientRect().bottom - Math.max(16, node.offsetHeight - node.clientHeight);
      if (verticalScrollbar || horizontalScrollbar) {
        scrollIntentRef.current.activePointerId = event.pointerId;
        markScrollIntent(2_000);
      }
    };
    const handlePointerMove = (event: globalThis.PointerEvent) => {
      if (scrollIntentRef.current.activePointerId === event.pointerId) {
        markScrollIntent(2_000);
      }
    };
    const handlePointerUp = (event: globalThis.PointerEvent) => {
      if (scrollIntentRef.current.activePointerId === event.pointerId) {
        scrollIntentRef.current.activePointerId = null;
        markScrollIntent(150);
      }
    };
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (scrollIntentKeys.has(event.key)) {
        markScrollIntent();
      }
    };
    const handleScroll = () => {
      const expectedRemoteScroll = expectedRemoteScrollRef.current;
      if (expectedRemoteScroll?.node === node) {
        if (
          Math.abs(node.scrollLeft - expectedRemoteScroll.left) <= 1
          && Math.abs(node.scrollTop - expectedRemoteScroll.top) <= 1
        ) {
          return;
        }
        expectedRemoteScrollRef.current = null;
      }
      if (applyingRemoteViewportRef.current || suppressTransitionScrollPublishRef.current) return;
      const intent = scrollIntentRef.current;
      if (intent.node !== node || (intent.activePointerId === null && performance.now() > intent.expiresAt)) {
        return;
      }
      localScrollActiveRef.current = true;
      dirty = true;
      intent.expiresAt = performance.now() + 500;
      scheduleSettle();
      const elapsed = performance.now() - lastViewportPublishAtRef.current;
      if (elapsed >= 50) {
        publishViewportRef.current();
        return;
      }
      if (viewportPublishTimerRef.current !== null) return;
      viewportPublishTimerRef.current = window.setTimeout(() => {
        viewportPublishTimerRef.current = null;
        if (!disposed) publishViewportRef.current();
      }, Math.max(0, 50 - elapsed));
    };
    const resizeObserver = typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(() => {
          if (viewportReapplyFrameRef.current !== null) return;
          viewportReapplyFrameRef.current = window.requestAnimationFrame(() => {
            viewportReapplyFrameRef.current = null;
            if (disposed || localScrollActiveRef.current) return;
            const viewport = lastNormalizedViewportRef.current;
            if (
              !viewport
              || viewport.pageId !== activePageId
              || viewport.materialId !== material?.id
              || viewport.presentationMode !== presentationMode
              || viewport.scrollContainer !== (presentationMode === "image-focus" ? "image" : "document")
            ) {
              return;
            }
            const left = viewport.x * Math.max(0, node.scrollWidth - node.clientWidth);
            let top = viewport.y * Math.max(0, node.scrollHeight - node.clientHeight);
            const revealViewport = mobileDocumentRevealRef.current;
            const stage = revealViewport && window.innerWidth <= 640 ? mobilePptxStage(node, revealViewport) : null;
            if (stage) top = revealStageTop(node, stage, top);
            if (Math.abs(node.scrollLeft - left) <= 1 && Math.abs(node.scrollTop - top) <= 1) return;
            applyingRemoteViewportRef.current = true;
            expectedRemoteScrollRef.current = { left, node, top };
            node.scrollLeft = left;
            node.scrollTop = top;
            window.requestAnimationFrame(() => {
              applyingRemoteViewportRef.current = false;
            });
          });
        });
    resizeObserver?.observe(node);
    if (node.firstElementChild) resizeObserver?.observe(node.firstElementChild);
    node.addEventListener("wheel", handleWheelOrTouch, { passive: true });
    node.addEventListener("touchstart", handleWheelOrTouch, { passive: true });
    node.addEventListener("touchmove", handleWheelOrTouch, { passive: true });
    node.addEventListener("pointerdown", handlePointerDown, { passive: true });
    node.addEventListener("keydown", handleKeyDown);
    node.addEventListener("scroll", handleScroll, { passive: true });
    window.addEventListener("pointermove", handlePointerMove, { passive: true });
    window.addEventListener("pointerup", handlePointerUp, { passive: true });
    window.addEventListener("pointercancel", handlePointerUp, { passive: true });
    return () => {
      disposed = true;
      cancelLocalScroll();
      resizeObserver?.disconnect();
      node.removeEventListener("wheel", handleWheelOrTouch);
      node.removeEventListener("touchstart", handleWheelOrTouch);
      node.removeEventListener("touchmove", handleWheelOrTouch);
      node.removeEventListener("pointerdown", handlePointerDown);
      node.removeEventListener("keydown", handleKeyDown);
      node.removeEventListener("scroll", handleScroll);
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerUp);
      if (viewportPublishTimerRef.current !== null) {
        window.clearTimeout(viewportPublishTimerRef.current);
        viewportPublishTimerRef.current = null;
      }
      if (viewportReapplyFrameRef.current !== null) {
        window.cancelAnimationFrame(viewportReapplyFrameRef.current);
        viewportReapplyFrameRef.current = null;
      }
    };
  }, [activePageId, focusedBlockId, material?.id, presentationMode, viewportSyncEnabled]);

  useEffect(() => {
    const viewport = viewportSync?.state;
    // A sheet mounted again in the same session (for example after the material reloads) starts
    // on the first page. It restores the page this client published itself; afterwards its own
    // publications are ignored as before.
    const firstViewportCheck = !viewportCheckedRef.current;
    viewportCheckedRef.current = true;
    const ownViewport = viewport?.sourceClientId === viewportSync?.clientId;
    if (
      !viewport
      || !material
      || viewport.materialId !== material.id
      || (ownViewport && !firstViewportCheck)
      || !isMaterialViewportNewer(viewport, appliedRemoteViewportRef.current)
    ) return;
    const samePresentation = viewport.pageId === activePageId
      && viewport.presentationMode === presentationMode
      && (viewport.focusedBlockId ?? null) === focusedBlockId;
    const documentPresentation = viewport.documentBlockId && viewport.documentRevision && viewport.documentPageIndex !== undefined
      ? JSON.stringify([viewport.materialId, viewport.pageId, viewport.documentBlockId, viewport.documentRevision, viewport.documentPageIndex])
      : null;
    const previousViewport = appliedRemoteViewportRef.current;
    const changedSurface = !previousViewport || previousViewport.materialId !== viewport.materialId
      || previousViewport.pageId !== viewport.pageId || previousViewport.presentationMode !== viewport.presentationMode
      || previousViewport.focusedBlockId !== viewport.focusedBlockId;
    const revealMobileDocument = window.innerWidth <= 640 && viewport.scrollContainer === "document"
      && (changedSurface || (documentPresentation !== null
        && (documentPresentation !== appliedDocumentPresentationRef.current || mobileDocumentRevealRef.current !== null)));
    if (samePresentation && localScrollActiveRef.current) return;
    if (!samePresentation) cancelLocalScrollRef.current();
    let cancelled = false;
    let attemptsRemaining = 12;
    applyingRemoteViewportRef.current = true;
    if (document?.pages.some((page) => page.id === viewport.pageId) && viewport.pageId !== activePageId) {
      setActivePageId(viewport.pageId);
    }
    const applyWhenReady = () => {
      if (cancelled) return;
      if (samePresentation && localScrollActiveRef.current) {
        applyingRemoteViewportRef.current = false;
        return;
      }
      const node = viewport.scrollContainer === "image"
        ? materialSurfaceRef.current?.querySelector<HTMLElement>(".playsay-material-focused-image") ?? null
        : taskDocumentRef.current;
      if (node) {
        const left = viewport.x * Math.max(0, node.scrollWidth - node.clientWidth);
        const maxTop = Math.max(0, node.scrollHeight - node.clientHeight);
        let top = viewport.y * maxTop;
        let stage: HTMLElement | null = null;
        if (revealMobileDocument) {
          stage = mobilePptxStage(node, viewport);
          if (!stage && documentPresentation && !node.querySelector(".playsay-document-viewer") && attemptsRemaining > 0) {
            attemptsRemaining -= 1;
            window.requestAnimationFrame(applyWhenReady);
            return;
          }
          if (stage) top = revealStageTop(node, stage, top);
        }
        expectedRemoteScrollRef.current = { left, node, top };
        node.scrollLeft = left;
        node.scrollTop = top;
        // Retain the locally adjusted position across responsive resizes; later
        // shared scroll revisions still follow the published normalized value.
        lastNormalizedViewportRef.current = top === viewport.y * maxTop ? viewport : { ...viewport, y: maxTop ? top / maxTop : 0 };
        appliedRemoteViewportRef.current = viewport;
        mobileDocumentRevealRef.current = stage ? viewport : null;
        if (documentPresentation) appliedDocumentPresentationRef.current = documentPresentation;
        window.requestAnimationFrame(() => {
          if (!cancelled) applyingRemoteViewportRef.current = false;
        });
        return;
      }
      attemptsRemaining -= 1;
      if (attemptsRemaining > 0) {
        window.requestAnimationFrame(applyWhenReady);
      } else {
        applyingRemoteViewportRef.current = false;
      }
    };
    window.requestAnimationFrame(applyWhenReady);
    return () => {
      cancelled = true;
      applyingRemoteViewportRef.current = false;
    };
  }, [activePageId, document, focusedBlockId, material, presentationMode, setActivePageId, viewportResumeVersion, viewportSync?.clientId, viewportSync?.state]);

  function updateAnswer(blockId: string, answer: MaterialAnswerBlock) {
    setAnswers((current) => ({
      ...current,
      [blockId]: answer,
    }));
    exerciseSync?.setAnswer(blockId, answer);
  }

  function submitAnswers() {
    if (!material) {
      return;
    }
    onSaveAnswers({
      schemaVersion: 1,
      materialId: material.id,
      answers: effectiveAnswers,
    });
  }

  const savedAnswersKey = JSON.stringify(materialAnswersFromSubmission(submission));
  const answersKey = JSON.stringify(effectiveAnswers);
  const liveScore = material ? materialLiveScore(material, effectiveAnswers) : null;
  const displayScore = answersKey !== savedAnswersKey && liveScore !== null
    ? liveScore
    : score ?? liveScore;
  const footerControls = collaborationControls === undefined ? (
    activePageAcceptsAnswers ? (
      <>
      <Button disabled={!material || submissionSaving} onClick={submitAnswers} type="button">
        {submissionSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
        {submissionSaving ? t("classroom.actions.submitting") : t("classroom.actions.submit")}
      </Button>
      {submissionMessage ? <span className="playsay-task-submit-status">{submissionMessage}</span> : null}
      </>
    ) : null
  ) : collaborationControls;

  function updateMaterialCursor(event: PointerEvent<HTMLDivElement>) {
    if (!annotationSync) {
      return;
    }

    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return;
    }

    const anchor = annotationAnchors.find(({ bounds, visibleBounds = bounds }) => (
      event.clientX >= rect.left + visibleBounds.left &&
      event.clientX <= rect.left + visibleBounds.left + visibleBounds.width &&
      event.clientY >= rect.top + visibleBounds.top &&
      event.clientY <= rect.top + visibleBounds.top + visibleBounds.height
    ));
    if (!anchor && singleImagePage) {
      annotationSync.updateCursor(null);
      return;
    }
    annotationSync.updateCursor(anchor ? {
      anchorId: anchor.id,
      x: clamp01((event.clientX - rect.left - anchor.bounds.left) / anchor.bounds.width),
      y: clamp01((event.clientY - rect.top - anchor.bounds.top) / anchor.bounds.height),
    } : {
      x: clamp01((event.clientX - rect.left) / rect.width),
      y: clamp01((event.clientY - rect.top) / rect.height),
    });
  }

  function clearMaterialCursor() {
    annotationSync?.updateCursor(null);
  }

  function beginElementMoveOnCurrentSurface(event: PointerEvent<SVGElement>, elementId: string) {
    const element = visibleAnnotationElements.find((candidate) => candidate.id === elementId);
    const surface = materialSurfaceRef.current;
    const sourceSvg = event.currentTarget.ownerSVGElement;
    if (element && !element.anchorId && surface && sourceSvg) {
      const surfaceRect = surface.getBoundingClientRect();
      const anchor = annotationAnchors.find(({ bounds, visibleBounds = bounds }) => (
        event.clientX >= surfaceRect.left + visibleBounds.left &&
        event.clientX <= surfaceRect.left + visibleBounds.left + visibleBounds.width &&
        event.clientY >= surfaceRect.top + visibleBounds.top &&
        event.clientY <= surfaceRect.top + visibleBounds.top + visibleBounds.height
      ));
      if (anchor && reanchorElement(event, elementId, anchor.id, sourceSvg.getBoundingClientRect(), {
        height: anchor.bounds.height,
        left: surfaceRect.left + anchor.bounds.left,
        top: surfaceRect.top + anchor.bounds.top,
        width: anchor.bounds.width,
      })) {
        return;
      }
    }
    beginElementMove(event, elementId);
  }

  return (
    <div className="playsay-task-board" data-presentation-mode={presentationMode} data-single-image={singleImagePage && !readOnlyAnnotation || undefined} data-read-only={readOnlyAnnotation ? "true" : undefined} data-mobile-tools={mobileToolHost ? "true" : undefined}>
      {!readOnlyAnnotation && presentationMode !== "external-activity-focus" && presentationMode !== "html-game-focus" ? (
        mobileToolHost
          ? createPortal(<CompactAnnotationToolbar
          annotationColor={annotationColor}
          annotationFontSize={annotationFontSize}
          annotationStrokeWidth={annotationStrokeWidth}
          annotationTool={annotationTool}
          canRedo={canRedo}
          canUndo={canUndo}
          onClearSelection={() => setSelectedElementId(null)}
          onRedo={redo}
          onSelectColor={updateSelectedColor}
          onSelectFontSize={updateSelectedFontSize}
          onSelectStrokeWidth={updateSelectedStrokeWidth}
          onSelectTool={setAnnotationTool}
          onUndo={undo}
          selectedElement={selectedAnnotationElement}
        />, mobileToolHost)
          : <AnnotationToolbar
          annotationColor={annotationColor}
          annotationFontSize={annotationFontSize}
          annotationStrokeWidth={annotationStrokeWidth}
          annotationTool={annotationTool}
          canRedo={canRedo}
          canUndo={canUndo}
          onClearSelection={() => setSelectedElementId(null)}
          onRedo={redo}
          onSelectColor={updateSelectedColor}
          onSelectFontSize={updateSelectedFontSize}
          onSelectStrokeWidth={updateSelectedStrokeWidth}
          onSelectTool={setAnnotationTool}
          onUndo={undo}
          selectedElement={selectedAnnotationElement}
        />
      ) : null}

      <div className="playsay-task-page">
        <div className="playsay-task-document" ref={taskDocumentRef}>
          {conflictDraftAvailable && !readOnlyAnnotation ? (
            <div className="playsay-task-collaboration-status playsay-annotation-recovery">
              <span role="status" aria-live="polite" aria-atomic="true">{t(recoveryFailed ? "classroom.annotation.recoverFailed" : "classroom.annotation.materialChanged")}</span>
              <Button type="button" variant="outline" disabled={recovering || (annotationSync != null && !annotationSync.ready)} onClick={async () => {
                setRecovering(true);
                setRecoveryFailed(false);
                try { await recoverConflictDraft(); } catch { setRecoveryFailed(true); } finally { setRecovering(false); }
              }}>{t("classroom.annotation.recoverDraft")}</Button>
            </div>
          ) : null}
      {annotationSync?.status === "error" || annotationSync?.status === "reconnecting" || annotationSync?.status === "disconnected" ? (
        <div className="playsay-task-collaboration-status" role="status">
          <span>{t("classroom.collaborationRecovery.unsaved")}</span>
          {annotationSync.retry ? <button type="button" className="playsay-ghost-button" onClick={annotationSync.retry}>{t("classroom.collaborationRecovery.retry")}</button> : null}
        </div>
      ) : null}
          <div
            className="playsay-task-document-surface"
            data-collaboration-reconnect-count={annotationSync?.reconnectCount ?? 0}
            data-collaboration-status={annotationSync?.status ?? "idle"}
            data-live-presence={annotationSync && presentationMode !== "external-activity-focus" && presentationMode !== "html-game-focus" ? "true" : "false"}
            data-live-presence-ready={annotationSync?.ready && presentationMode !== "external-activity-focus" && presentationMode !== "html-game-focus" ? "true" : "false"}
            data-testid="lesson-material-surface"
            onPointerLeave={presentationMode === "external-activity-focus" || presentationMode === "html-game-focus" ? undefined : clearMaterialCursor}
            onPointerMove={presentationMode === "external-activity-focus" || presentationMode === "html-game-focus" ? undefined : updateMaterialCursor}
            ref={materialSurfaceRef}
          >
            {material ? (
              <LessonMaterialDocumentView
                activePageId={activePageId}
                answers={effectiveAnswers}
                canControlPages={canControlPages || viewportSync?.canPublish === true}
                material={material}
                canControlDocuments={canControlPages || !viewportSync || viewportSync.canPublish === true}
                htmlGameSync={htmlGameSync}
                videoSync={videoSync}
                exerciseParticipants={exerciseSync?.participants}
                onExerciseInteractionChange={exerciseSync?.updateInteraction}
                externalActivitySync={externalActivitySync}
                mode="classroom"
                onActivePageIdChange={(pageId) => {
                  cancelLocalScrollRef.current();
                  setActivePageId(pageId);
                  window.requestAnimationFrame(() => publishViewport(
                    pageId,
                    presentationMode,
                    focusedBlockId,
                    { presentationChanged: true },
                  ));
                }}
                onAnswerChange={readOnlyAnnotation ? () => undefined : updateAnswer}
                onPresentationModeChange={(mode, blockId) => {
                  cancelLocalScrollRef.current();
                  setPresentationMode(mode);
                  setFocusedBlockId(blockId ?? null);
                  const shared = viewportSync?.state;
                  if (
                    shared?.materialId === material.id
                    && shared.presentationMode === mode
                    && (shared.focusedBlockId ?? null) === (blockId ?? null)
                  ) {
                    return;
                  }
                  window.requestAnimationFrame(() => publishViewport(
                    activePageId,
                    mode,
                    blockId ?? null,
                    { presentationChanged: true },
                  ));
                }}
                onDocumentPresentationChange={(state) => {
                  window.requestAnimationFrame(() => publishViewport(
                    activePageId,
                    presentationMode,
                    focusedBlockId,
                    { presentationChanged: true },
                    state,
                  ));
                }}
                sharedDocumentFocusBlockId={viewportSync?.state?.materialId === material.id
                  ? viewportSync.state.presentationMode === "document-focus"
                    ? viewportSync.state.focusedBlockId ?? null
                    : null
                  : undefined}
                sharedDocumentPresentation={viewportSync?.state?.materialId === material.id
                  && viewportSync.state.documentBlockId
                  && viewportSync.state.documentRevision
                  && viewportSync.state.documentPageIndex !== undefined
                  ? {
                      blockId: viewportSync.state.documentBlockId,
                      pageIndex: viewportSync.state.documentPageIndex,
                      pdfLayout: viewportSync.state.documentPdfLayout ?? "SINGLE",
                      pdfSeparateCover: viewportSync.state.documentPdfSeparateCover !== false,
                      revision: viewportSync.state.documentRevision,
                    }
                  : null}
                sharedImageFocusBlockId={viewportSync?.state?.materialId === material.id
                  ? viewportSync.state.presentationMode === "image-focus"
                    ? viewportSync.state.focusedBlockId ?? null
                    : null
                  : undefined}
                score={displayScore}
                staticImageAutoFit={!readOnlyAnnotation}
              />
            ) : (
              <UnassignedLessonMaterial />
            )}
            {presentationMode !== "external-activity-focus" && presentationMode !== "html-game-focus" ? (
              <>
                <AnnotationLayer
              readOnly={Boolean(readOnlyAnnotation)}
              editingElementId={editingElementId}
              elements={pageAnnotationElements}
              onAddMindMapNode={addMindMapNode}
              onBegin={(event) => {
                if (!singleImagePage && !isOverAnnotationImage(materialSurfaceRef.current, event)) beginAnnotation(event);
              }}
              onDeleteSelected={deleteSelectedElement}
              onDeselect={() => setSelectedElementId(null)}
              onEditText={beginTextEditing}
              onEnd={endAnnotation}
              onElementSizeChange={updateAnnotationElementSize}
              onFinishTextEditing={finishTextEditing}
              onMove={extendAnnotation}
              onMoveElement={beginElementMoveOnCurrentSurface}
              onMindMapKey={handleMindMapKey}
              onRedo={redo}
              onResizeElement={beginElementResize}
              onSelectElement={setSelectedElementId}
              onTextChange={updateAnnotationText}
              onUndo={undo}
              selectedElementId={selectedElementId}
              tool={annotationTool}
                />
                {annotationAnchors.map((anchor) => (
                  <AnnotationLayer
                readOnly={Boolean(readOnlyAnnotation)}
                annotationGeometry={anchor.geometry}
                anchorId={anchor.id}
                anchorBounds={anchor.bounds}
                editingElementId={editingElementId}
                elements={visibleAnnotationElements.filter((element) => {
                  const belongs = element.anchorId === anchor.id || (!element.anchorId && legacyAnchorId === anchor.id);
                  if (!belongs) return false;
                  if (anchor.geometry === "pptx-slide") return isPptxSlideAnnotationId(element.id);
                  if (anchor.geometry === "pptx-legacy") return !isPptxSlideAnnotationId(element.id);
                  return true;
                })}
                key={`${anchor.id}:${anchor.geometry ?? "default"}`}
                onAddMindMapNode={addMindMapNode}
                onBegin={(event) => beginAnnotation(event, anchor.id, legacyAnchorId === anchor.id, anchor.geometry === "pptx-slide")}
                onDeleteSelected={deleteSelectedElement}
                onDeselect={() => setSelectedElementId(null)}
                onEditText={beginTextEditing}
                onEnd={endAnnotation}
                onElementSizeChange={updateAnnotationElementSize}
                onFinishTextEditing={finishTextEditing}
                onMove={extendAnnotation}
                onMoveElement={beginElementMoveOnCurrentSurface}
                onMindMapKey={handleMindMapKey}
                onRedo={redo}
                onResizeElement={beginElementResize}
                onSelectElement={setSelectedElementId}
                onTextChange={updateAnnotationText}
                onUndo={undo}
                selectedElementId={selectedElementId}
                surfaceInteractive={anchor.geometry !== "pptx-legacy"}
                tool={annotationTool}
                  />
                ))}
                {mindMapLimitReached ? (
                  <div className="playsay-mind-map-limit" role="status">{t("classroom.annotation.mindMapLimit")}</div>
                ) : null}
                <PresenceCursorLayer participants={annotationSync?.participants ?? []} />
                {annotationAnchors.filter((anchor) => anchor.geometry !== "pptx-slide").map((anchor) => (
                  <PresenceCursorLayer
                anchorBounds={anchor.bounds}
                anchorId={anchor.id}
                key={anchor.id}
                participants={annotationSync?.participants ?? []}
                  />
                ))}
              </>
            ) : null}
          </div>
        </div>
      </div>

      <footer className="playsay-task-footer">
        {!readOnlyAnnotation ? footerControls : null}
        <span className="playsay-task-teacher">{teacherName}</span>
      </footer>
    </div>
  );
}

function UnassignedLessonMaterial() {
  const { t } = useAppTranslation();

  return (
    <div
      className="grid min-h-80 place-content-center justify-items-center gap-3 rounded-2xl border border-dashed border-border bg-muted/30 p-8 text-center"
      data-testid="lesson-material-empty"
    >
      <span className="grid size-12 place-items-center rounded-2xl bg-white text-primary shadow-sm">
        <FileText aria-hidden="true" className="h-6 w-6" />
      </span>
      <div aria-level={3} className="text-xl font-extrabold text-foreground" role="heading">
        {t("classroom.material.unassignedTitle")}
      </div>
      <p className="max-w-md text-sm font-semibold leading-6 text-muted-foreground">
        {t("classroom.material.unassignedBody")}
      </p>
    </div>
  );
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

const scrollIntentKeys = new Set([
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "End",
  "Home",
  "PageDown",
  "PageUp",
  " ",
]);

export type AnnotationAnchor = {
  bounds: AnnotationLayerBounds;
  focused: boolean;
  geometry?: "pptx-legacy" | "pptx-slide";
  visibleBounds?: AnnotationLayerBounds;
  id: string;
};

export function useAnnotationAnchors(
  surfaceRef: RefObject<HTMLDivElement | null>,
  pageId: string | null,
  presentationMode: LessonPresentationMode,
): AnnotationAnchor[] {
  const [anchors, setAnchors] = useState<AnnotationAnchor[]>([]);
  const pptxBaselinesRef = useRef(new Map<string, PptxAnnotationBaseline>());

  useLayoutEffect(() => {
    const currentSurface = surfaceRef.current;
    if (!currentSurface) {
      setAnchors([]);
      return;
    }
    const surfaceElement: HTMLDivElement = currentSurface;
    const ownerDocument = surfaceElement.ownerDocument;

    const resizeObserver = typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(() => scheduleMeasure());
    const slideStyleObserver = typeof MutationObserver === "undefined" ? null : new MutationObserver(() => scheduleMeasure());
    let observedElements = new Set<Element>();
    let observedSlides = new Set<Element>();
    let measurementFrame: number | null = null;

    function scheduleMeasure() {
      if (measurementFrame !== null) {
        return;
      }
      measurementFrame = window.requestAnimationFrame(() => {
        measurementFrame = null;
        measure();
      });
    }

    function handleRelatedScroll(event: Event) {
      const target = event.target;
      if (target === ownerDocument || (
        target instanceof Element &&
        (target.contains(surfaceElement) || surfaceElement.contains(target))
      )) {
        scheduleMeasure();
      }
    }

    function measure() {
      const surfaceRect = surfaceElement.getBoundingClientRect();
      const candidates = Array.from(surfaceElement.querySelectorAll<HTMLElement>("[data-playsay-annotation-anchor-id]"));
      const pptxSlides = new Map<HTMLElement, HTMLElement>();
      candidates.forEach((element) => {
        if (!element.matches(".playsay-document-viewer[data-format='PPTX'] .playsay-document-stage")) return;
        const slides = element.querySelectorAll<HTMLElement>(".playsay-pptx-static-viewer [data-pptx-viewport] [aria-roledescription='slide']");
        if (slides.length === 1) pptxSlides.set(element, slides[0]);
      });
      const nextSlides = new Set<Element>(pptxSlides.values());
      if (nextSlides.size !== observedSlides.size || [...nextSlides].some((slide) => !observedSlides.has(slide))) {
        slideStyleObserver?.disconnect();
        nextSlides.forEach((slide) => slideStyleObserver?.observe(slide, { attributes: true, attributeFilter: ["style"] }));
        observedSlides = nextSlides;
      }
      const nextObservedElements = new Set<Element>([surfaceElement, ...candidates, ...nextSlides]);
      observedElements.forEach((element) => {
        if (!nextObservedElements.has(element)) resizeObserver?.unobserve(element);
      });
      nextObservedElements.forEach((element) => {
        if (!observedElements.has(element)) resizeObserver?.observe(element);
      });
      observedElements = nextObservedElements;
      const byId = new Map<string, AnnotationAnchor>();
      candidates.forEach((element) => {
        const id = element.dataset.playsayAnnotationAnchorId?.trim();
        const focused = Boolean(element.closest('.playsay-material-focus-stack[data-active="true"]'));
        if (presentationMode === "image-focus" && !focused) return;
        const style = getComputedStyle(element);
        if (style.visibility === "hidden" || style.display === "none") return;
        let geometry = element instanceof HTMLImageElement ? imageAnnotationGeometry(element) : null;
        if (element instanceof HTMLImageElement && !geometry) return;
        const pptxStage = element.matches(".playsay-document-viewer[data-format='PPTX'] .playsay-document-stage");
        const slide = pptxSlides.get(element);
        const viewport = slide?.closest<HTMLElement>("[data-pptx-viewport]");
        const zoom = Number(element.dataset.playsayDocumentZoom);
        let slideGeometry: ReturnType<typeof pptxSlideAnnotationGeometry> = null;
        if (id && slide && viewport && Number.isFinite(zoom) && zoom > 0) {
          const stageRect = element.getBoundingClientRect();
          const slideRect = slide.getBoundingClientRect();
          if (stageRect.width > 0 && stageRect.height > 0 && slideRect.width > 0 && slideRect.height > 0) {
            slideGeometry = pptxSlideAnnotationGeometry(stageRect, viewport.getBoundingClientRect(), slideRect);
            const baseId = id.slice(0, id.lastIndexOf(":"));
            const key = `${baseId}|${focused ? "focus" : "panel"}`;
            const alternateKey = `${baseId}|${focused ? "panel" : "focus"}`;
            if (Math.abs(zoom - 1) < 0.000001) {
              pptxBaselinesRef.current.set(key, pptxAnnotationBaseline(stageRect, slideRect, {
                left: viewport.scrollLeft, top: viewport.scrollTop,
              }));
            }
            const baseline = pptxBaselinesRef.current.get(key) ?? pptxBaselinesRef.current.get(alternateKey);
            if (baseline) geometry = pptxAnnotationGeometry(baseline, stageRect, slideRect);
          }
        }
        const rect = geometry?.bounds ?? element.getBoundingClientRect();
        if (!id || rect.width <= 0 || rect.height <= 0) return;
        const relativeBounds = (bounds: AnnotationLayerBounds): AnnotationLayerBounds => ({
          ...bounds,
          left: bounds.left - surfaceRect.left,
          top: bounds.top - surfaceRect.top,
        });
        const candidate = {
          bounds: relativeBounds({
            height: rect.height,
            left: rect.left,
            top: rect.top,
            width: rect.width,
            ...(geometry?.bounds.clipPath ? { clipPath: geometry.bounds.clipPath } : {}),
          }),
          ...(geometry ? { visibleBounds: relativeBounds(geometry.visibleBounds) } : {}),
          focused,
          ...(pptxStage ? { geometry: "pptx-legacy" as const } : {}),
          id,
        };
        const legacyKey = `${id}:${candidate.geometry ?? "default"}`;
        const current = byId.get(legacyKey);
        if (!current || focused || !current.focused) byId.set(legacyKey, candidate);
        if (slideGeometry) {
          const slideKey = `${id}:pptx-slide`;
          const priorSlide = byId.get(slideKey);
          if (!priorSlide || focused || !priorSlide.focused) byId.set(slideKey, {
            bounds: relativeBounds(slideGeometry.bounds),
            visibleBounds: relativeBounds(slideGeometry.visibleBounds),
            focused, geometry: "pptx-slide", id,
          });
        }
      });
      const nextAnchors = [...byId.values()].sort((left, right) => left.id.localeCompare(right.id)
        || (left.geometry ?? "").localeCompare(right.geometry ?? ""));
      setAnchors((current) => sameAnnotationAnchors(current, nextAnchors) ? current : nextAnchors);
    }

    const mutationObserver = typeof MutationObserver === "undefined"
      ? null
      : new MutationObserver(scheduleMeasure);
    mutationObserver?.observe(surfaceElement, {
      childList: true, subtree: true, attributes: true,
      attributeFilter: ["src", "class", "data-active", "data-playsay-annotation-anchor-id", "data-playsay-document-zoom"],
    });
    surfaceElement.addEventListener("load", scheduleMeasure, true);
    surfaceElement.addEventListener("error", scheduleMeasure, true);
    ownerDocument.addEventListener("scroll", handleRelatedScroll, true);
    window.addEventListener("resize", scheduleMeasure);
    measure();

    return () => {
      surfaceElement.removeEventListener("load", scheduleMeasure, true);
      surfaceElement.removeEventListener("error", scheduleMeasure, true);
      ownerDocument.removeEventListener("scroll", handleRelatedScroll, true);
      window.removeEventListener("resize", scheduleMeasure);
      if (measurementFrame !== null) {
        window.cancelAnimationFrame(measurementFrame);
      }
      mutationObserver?.disconnect();
      slideStyleObserver?.disconnect();
      resizeObserver?.disconnect();
    };
  }, [pageId, presentationMode, surfaceRef]);

  return anchors;
}

function sameAnnotationAnchors(
  current: AnnotationAnchor[],
  next: AnnotationAnchor[],
): boolean {
  return current.length === next.length && current.every((anchor, index) => {
    const candidate = next[index];
    return candidate !== undefined &&
      anchor.id === candidate.id &&
      anchor.geometry === candidate.geometry &&
      anchor.focused === candidate.focused &&
      anchor.bounds.height === candidate.bounds.height &&
      anchor.bounds.left === candidate.bounds.left &&
      anchor.bounds.top === candidate.bounds.top &&
      anchor.bounds.width === candidate.bounds.width &&
      anchor.bounds.clipPath === candidate.bounds.clipPath &&
      anchor.visibleBounds?.left === candidate.visibleBounds?.left &&
      anchor.visibleBounds?.top === candidate.visibleBounds?.top &&
      anchor.visibleBounds?.width === candidate.visibleBounds?.width &&
      anchor.visibleBounds?.height === candidate.visibleBounds?.height;
  });
}
