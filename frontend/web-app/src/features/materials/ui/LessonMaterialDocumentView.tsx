import { useContext } from "react";
import { createPortal } from "react-dom";
import { LessonChrome, LessonPagePickerHost, LessonPageSelectHost } from "../../classroom/model/lessonPagePickerHost";
import { MobileLessonBarHostsContext } from "../../classroom/model/mobileLessonBar";
import { MobilePagePicker } from "../../classroom/ui/MobileLessonBar";
import { gameContent, gameCover } from "../../../shared/api/games";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertCircle, FileText, Loader2, Minimize2, RefreshCw, X } from "lucide-react";
import { fetchMaterialAssetObjectUrl, fetchMaterialAssets, fetchMaterialAssetText, type LessonMaterial, type LessonMaterialAsset } from "../../../shared/api/playsay";
import {
  MaterialAnswerBlock,
  MaterialAnswerState,
  MaterialEditorBlock,
  MaterialHtmlGameSync,
  MaterialExternalActivitySync,
  MaterialExerciseInteraction,
  MaterialExerciseParticipant,
  MaterialRenderMode,
  MaterialVideoSync,
  defaultMaterialPage,
  editorDocumentFromJson,
  formatMaterialScore,
  materialAssetTagsMap,
  materialAssetIdFromUrl,
  materialDocumentAssetIds,
  resolveMaterialImageUrl,
} from "../model/materialDocument";
import { RenderedMaterialBlock } from "./blocks/RenderedMaterialBlock";
import { HtmlGameFrame } from "./blocks/HtmlGameFrame";
import { ExternalActivityFrame } from "./blocks/ExternalActivityFrame";
import { DocumentMaterialViewer, defaultDocumentViewerState, type DocumentViewerState } from "./document/DocumentMaterialViewer";
import { useAppTranslation } from "../../../shared/i18n";
import { useImageFit } from "../hooks/useImageFit";

export const MATERIAL_ASSET_LOAD_TIMEOUT_MS = 30_000;

function withMaterialAssetLoadTimeout<T>(promise: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timeoutId = window.setTimeout(() => reject(new Error("material-asset-load-timeout")), MATERIAL_ASSET_LOAD_TIMEOUT_MS);
    promise.then(
      (value) => {
        window.clearTimeout(timeoutId);
        resolve(value);
      },
      (error: unknown) => {
        window.clearTimeout(timeoutId);
        reject(error);
      },
    );
  });
}

const standardAssets = {
  list: (id: string) => fetchMaterialAssets(id),
  objectUrl: (id: string, assetId: string) => fetchMaterialAssetObjectUrl(id, assetId),
  text: (id: string, assetId: string) => fetchMaterialAssetText(id, assetId),
};

export function LessonMaterialDocumentView({
  assetLoader = standardAssets,
  activePageId,
  allowVideoFullscreen,
  answers = {},
  canControlPages = false,
  material,
  mode = "classroom",
  onActivePageIdChange,
  onAnswerChange,
  exerciseParticipants = [],
  onExerciseInteractionChange,
  onAssetTagsChange,
  onBlockPatchCommit,
  onVideoMetadataEdit,
  onBlockPatch,
  score,
  showScoreBadge = true,
  htmlGameSync,
  videoSync,
  externalActivitySync,
  onPresentationModeChange,
  sharedImageFocusBlockId,
  staticImageAutoFit = false,
  canControlDocuments = false,
  onDocumentPresentationChange,
  sharedDocumentPresentation,
  sharedDocumentFocusBlockId,
}: {
  assetLoader?: typeof standardAssets;
  activePageId?: string | null;
  allowVideoFullscreen?: boolean;
  answers?: MaterialAnswerState;
  canControlPages?: boolean;
  material: LessonMaterial;
  mode?: MaterialRenderMode;
  onActivePageIdChange?: (pageId: string) => void;
  onAnswerChange?: (blockId: string, answer: MaterialAnswerBlock) => void;
  exerciseParticipants?: MaterialExerciseParticipant[];
  onExerciseInteractionChange?: (interaction: MaterialExerciseInteraction | null) => void;
  onAssetTagsChange?: (assetId: string, tags: string[]) => Promise<LessonMaterialAsset | null>;
  onVideoMetadataEdit?: (blockId: string) => void;
  onBlockPatchCommit?: (blockId: string, patch: Partial<MaterialEditorBlock>) => void;
  onBlockPatch?: (blockId: string, patch: Partial<MaterialEditorBlock>) => void;
  score?: number | null;
  showScoreBadge?: boolean;
  htmlGameSync?: MaterialHtmlGameSync;
  videoSync?: MaterialVideoSync;
  externalActivitySync?: MaterialExternalActivitySync;
  onPresentationModeChange?: (
    mode: "default" | "html-game-focus" | "image-focus" | "external-activity-focus" | "document-focus",
    blockId?: string,
  ) => void;
  sharedImageFocusBlockId?: string | null;
  /** The lesson fits picture pages automatically, so their images have no expanded view. */
  staticImageAutoFit?: boolean;
  canControlDocuments?: boolean;
  onDocumentPresentationChange?: (state: {
    blockId: string;
    pageIndex: number;
    pdfLayout: "SINGLE" | "SPREAD";
    pdfSeparateCover: boolean;
    revision: string;
  }) => void;
  sharedDocumentPresentation?: {
    blockId: string;
    pageIndex: number;
    pdfLayout: "SINGLE" | "SPREAD";
    pdfSeparateCover: boolean;
    revision: string;
  } | null;
  sharedDocumentFocusBlockId?: string | null;
}) {
  const { t } = useAppTranslation();
  const document = useMemo(
    () => editorDocumentFromJson(material.document),
    [material.document],
  );
  const [internalActivePageId, setInternalActivePageId] = useState<string | null>(null);
  const selectedPageId = activePageId ?? internalActivePageId;
  const page = document.pages.find((item) => item.id === selectedPageId) ?? document.pages[0] ?? defaultMaterialPage(material.title);
  const assetIds = materialDocumentAssetIds(document);
  const assetKey = assetIds.join("|");
  const [assetUrls, setAssetUrls] = useState<Record<string, string>>({});
  const [htmlAssets, setHtmlAssets] = useState<Record<string, string>>({});
  const [assetTags, setAssetTags] = useState<Record<string, string[]>>({});
  const [assetLoadState, setAssetLoadState] = useState<"idle" | "loading" | "ready" | "partial-error" | "error">("idle");
  const [assetReloadVersion, setAssetReloadVersion] = useState(0);
  const [focusedBlock, setFocusedBlock] = useState<{ kind: "htmlGame" | "image" | "externalActivity" | "document"; blockId: string } | null>(null);
  const focusedImageRef = useRef<HTMLElement>(null);
  useImageFit(focusedImageRef, ".playsay-material-focused-image", focusedBlock?.kind === "image");
  const [documentViewerStates, setDocumentViewerStates] = useState<Record<string, DocumentViewerState>>({});
  const onPresentationModeChangeRef = useRef(onPresentationModeChange);
  const [launchedGameIds, setLaunchedGameIds] = useState<Set<string>>(() => new Set());
  const knownGameRunsRef = useRef<Record<string, string>>({});
  const minimizedGamesRef = useRef(new Set<string>());
  const locallyStoppedGamesRef = useRef(new Set<string>());
  const gameLaunchId = htmlGameSync?.launchId ?? null;
  const gameLifecycle = htmlGameSync?.lifecycle;
  const launchKey = (blockId: string) => gameLaunchId ?? blockId;
  const numericScore = typeof score === "number" && Number.isFinite(score) ? score : null;
  const videoFullscreenAllowed = allowVideoFullscreen ?? mode === "teacherPreview";
  const pagePickerHost = useContext(LessonPagePickerHost);
  const pageSelectHost = useContext(LessonPageSelectHost);
  // In a lesson the single lesson row already names the material and the page.
  const lessonChrome = useContext(LessonChrome) && mode === "classroom";
  const mobilePagesHost = useContext(MobileLessonBarHostsContext)?.pagesHost ?? null;
  const pagePickerVisible = document.pages.length > 1;
  const pagePickerEnabled = canControlPages || activePageId === undefined;
  const isStaticImagePage = page.layout === "STATIC_IMAGE";
  const isHtmlGamePage = page.layout === "HTML_GAME";
  const allBlocks = useMemo(() => document.pages.flatMap((item) => item.blocks), [document.pages]);
  const autoFitImageBlockIds = useMemo(() => new Set(staticImageAutoFit
    ? document.pages
      .filter((item) => item.layout === "STATIC_IMAGE" && item.blocks.length === 1
        && (item.blocks[0].type === "image" || item.blocks[0].type === "generatedImage"))
      .map((item) => item.blocks[0].id)
    : []), [document.pages, staticImageAutoFit]);
  const libraryReferences = useMemo(() => allBlocks.filter((block) => block.type === "htmlGame" && block.gameId && block.gameRevisionId), [allBlocks]);
  const libraryKey = JSON.stringify(libraryReferences.map((block) => [block.gameId, block.gameRevisionId]));
  const [libraryHtml, setLibraryHtml] = useState<Record<string, string>>({});
  const [libraryLoadState, setLibraryLoadState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  useEffect(() => {
    const refs = JSON.parse(libraryKey) as Array<[string, string]>;
    const controller = new AbortController();
    setLibraryHtml({});
    if (!refs.length) { setLibraryLoadState("idle"); return () => controller.abort(); }
    setLibraryLoadState("loading");
    const unique = [...new Map(refs.map(([id, revision]) => [revision, [id, revision] as const])).values()];
    void Promise.allSettled(unique.map(async ([id, revision]) => [revision, await withMaterialAssetLoadTimeout(gameContent(id, revision, material.id, controller.signal))] as const)).then((results) => {
      if (controller.signal.aborted) return;
      setLibraryHtml(Object.fromEntries(results.flatMap((result) => result.status === "fulfilled" ? [result.value] : [])));
      setLibraryLoadState(results.every((result) => result.status === "fulfilled") ? "ready" : "error");
    });
    return () => controller.abort();
  }, [libraryKey, material.id, material.updatedAt, assetReloadVersion]);
  const [libraryCovers, setLibraryCovers] = useState<Record<string, string>>({});
  useEffect(() => {
    const controller = new AbortController();
    const urls: string[] = [];
    setLibraryCovers({});
    const refs = [...new Map((JSON.parse(libraryKey) as Array<[string, string]>).map(([id, revisionId]) => [revisionId, { id, revisionId }])).values()];
    void Promise.all(refs.map(async (game) => {
      try {
        const blob = await gameCover(game, controller.signal, material.id);
        if (controller.signal.aborted) return;
        const url = URL.createObjectURL(blob); urls.push(url);
        setLibraryCovers((current) => ({ ...current, [game.revisionId]: url }));
      } catch { /* A cover is optional; playable content has a separate error state. */ }
    }));
    return () => { controller.abort(); urls.forEach((url) => URL.revokeObjectURL(url)); };
  }, [libraryKey, material.id, material.updatedAt, assetReloadVersion]);
  function htmlForGame(block: MaterialEditorBlock): string | undefined {
    return block.gameId && block.gameRevisionId ? libraryHtml[block.gameRevisionId] : htmlAssets[materialAssetIdFromUrl(block.url) ?? ""];
  }

  const focusedBlockValue = focusedBlock ? allBlocks.find((block) => block.id === focusedBlock.blockId) ?? null : null;
  const hasHtmlGameSync = Boolean(htmlGameSync);
  const presentedHtmlGameBlockId = htmlGameSync?.presentedBlockId ?? null;
  const presentedExternalActivityBlockId = externalActivitySync?.active?.visible ? externalActivitySync.active.blockId : null;
  onPresentationModeChangeRef.current = onPresentationModeChange;

  useEffect(() => {
    Object.assign(knownGameRunsRef.current, htmlGameSync?.authorityRuns ?? {});
  }, [htmlGameSync?.authorityRuns]);

  useEffect(() => {
    setInternalActivePageId(null);
    setFocusedBlock(null);
    setLaunchedGameIds(new Set());
    setDocumentViewerStates({});
    knownGameRunsRef.current = {};
    minimizedGamesRef.current.clear();
    locallyStoppedGamesRef.current.clear();
  }, [material.id]);

  useEffect(() => {
    if (focusedBlock && !page.blocks.some((block) => block.id === focusedBlock.blockId)) {
      setFocusedBlock(null);
    }
  }, [focusedBlock, page.blocks]);

  useEffect(() => {
    if (!hasHtmlGameSync) {
      return;
    }
    if (!presentedHtmlGameBlockId) {
      setFocusedBlock((current) => current?.kind === "htmlGame" ? null : current);
      return;
    }
    const presentedBlock = allBlocks.find((block) => block.id === presentedHtmlGameBlockId && block.type === "htmlGame");
    if (!presentedBlock) {
      return;
    }
    const key = gameLaunchId ?? presentedHtmlGameBlockId;
    if (gameLifecycle?.stoppedRuns[key] || locallyStoppedGamesRef.current.has(key)) {
      setLaunchedGameIds(new Set());
      setFocusedBlock((current) => current?.kind === "htmlGame" ? null : current);
      return;
    }
    if (gameLaunchId) setLaunchedGameIds((current) => current.size === 1 && current.has(presentedHtmlGameBlockId) ? current : new Set([presentedHtmlGameBlockId]));
    else setLaunchedGameIds((current) => current.has(presentedHtmlGameBlockId)
      ? current
      : new Set(current).add(presentedHtmlGameBlockId));
    if (minimizedGamesRef.current.has(key)) return;
    setFocusedBlock((current) => current?.kind === "htmlGame" && current.blockId === presentedHtmlGameBlockId
      ? current
      : { kind: "htmlGame", blockId: presentedHtmlGameBlockId });
  }, [allBlocks, hasHtmlGameSync, presentedHtmlGameBlockId, gameLaunchId, gameLifecycle]);

  useEffect(() => {
    if (!gameLaunchId || !gameLifecycle?.stoppedRuns[gameLaunchId]) return;
    setLaunchedGameIds(new Set());
    setFocusedBlock((current) => current?.kind === "htmlGame" ? null : current);
  }, [gameLaunchId, gameLifecycle]);

  useEffect(() => {
    if (!presentedExternalActivityBlockId) {
      setFocusedBlock((current) => current?.kind === "externalActivity" ? null : current);
      return;
    }
    const block = allBlocks.find((candidate) => candidate.id === presentedExternalActivityBlockId && candidate.type === "externalActivity");
    if (block) setFocusedBlock({ kind: "externalActivity", blockId: block.id });
  }, [allBlocks, presentedExternalActivityBlockId]);

  useEffect(() => {
    if (sharedImageFocusBlockId === undefined) return;
    if (sharedImageFocusBlockId === null) {
      setFocusedBlock((current) => current?.kind === "image" ? null : current);
      return;
    }
    // An older client may still publish an expanded picture page; this lesson keeps its ordinary view.
    if (autoFitImageBlockIds.has(sharedImageFocusBlockId)) return;
    const block = allBlocks.find((candidate) => (
      candidate.id === sharedImageFocusBlockId
      && (candidate.type === "image" || candidate.type === "generatedImage")
    ));
    if (block) setFocusedBlock({ kind: "image", blockId: block.id });
  }, [allBlocks, autoFitImageBlockIds, sharedImageFocusBlockId]);

  useEffect(() => {
    if (sharedDocumentFocusBlockId === undefined) return;
    if (sharedDocumentFocusBlockId === null) {
      setFocusedBlock((current) => current?.kind === "document" ? null : current);
      return;
    }
    const block = allBlocks.find((candidate) => candidate.id === sharedDocumentFocusBlockId && candidate.type === "document");
    if (block) setFocusedBlock({ kind: "document", blockId: block.id });
  }, [allBlocks, sharedDocumentFocusBlockId]);

  useEffect(() => {
    if (!sharedDocumentPresentation) return;
    const block = allBlocks.find((candidate) => candidate.id === sharedDocumentPresentation.blockId && candidate.type === "document");
    if (!block || block.documentRevision !== sharedDocumentPresentation.revision) return;
    setDocumentViewerStates((current) => ({
      ...current,
      [block.id]: {
        ...(current[block.id] ?? defaultDocumentViewerState(block)),
        pageIndex: Math.min(Math.max(0, sharedDocumentPresentation.pageIndex), Math.max(0, (block.documentPages?.length ?? 1) - 1)),
        pdfLayout: sharedDocumentPresentation.pdfLayout,
        pdfSeparateCover: sharedDocumentPresentation.pdfSeparateCover,
      },
    }));
  }, [allBlocks, sharedDocumentPresentation]);

  function updateDocumentState(block: MaterialEditorBlock, state: DocumentViewerState) {
    setDocumentViewerStates((current) => ({ ...current, [block.id]: state }));
    if (canControlDocuments && block.documentRevision) {
      onDocumentPresentationChange?.({
        blockId: block.id,
        pageIndex: state.pageIndex,
        pdfLayout: state.pdfLayout,
        pdfSeparateCover: state.pdfSeparateCover,
        revision: block.documentRevision,
      });
    }
  }

  useEffect(() => {
    onPresentationModeChangeRef.current?.(focusedBlock === null
      ? "default"
      : focusedBlock.kind === "htmlGame"
        ? "html-game-focus"
        : focusedBlock.kind === "externalActivity"
          ? "external-activity-focus"
          : focusedBlock.kind === "document"
            ? "document-focus"
          : "image-focus", focusedBlock?.blockId);
  }, [focusedBlock]);

  useEffect(() => () => onPresentationModeChangeRef.current?.("default"), []);

  useEffect(() => {
    let active = true;
    const objectUrls = new Set<string>();

    if (material.id === "preview" || assetKey.length === 0) {
      setAssetUrls({});
      setHtmlAssets({});
      setAssetTags({});
      setAssetLoadState("idle");
      return () => {
        active = false;
      };
    }

    setAssetUrls({});
    setHtmlAssets({});
    setAssetTags({});
    setAssetLoadState("loading");
    withMaterialAssetLoadTimeout(assetLoader.list(material.id))
      .then(async (assets) => {
        const referencedAssetIds = new Set(assetIds);
        const referencedAssets = assets.filter((asset) => referencedAssetIds.has(asset.id));
        const settledEntries = await Promise.allSettled(referencedAssets.map(async (asset) => {
          if (asset.kind === "HTML_GAME") {
            if (!asset.contentUrl?.trim()) {
              throw new Error("missing-html-game-content");
            }
            return {
              id: asset.id,
              kind: "html" as const,
              value: await withMaterialAssetLoadTimeout(assetLoader.text(material.id, asset.id)),
            };
          }
          const externalUrl = asset.externalUrl?.trim();
          if (externalUrl) {
            return { id: asset.id, kind: "image" as const, value: externalUrl };
          }
          if (!asset.contentUrl?.trim()) {
            throw new Error("missing-material-asset-content");
          }

          const objectUrl = await withMaterialAssetLoadTimeout(assetLoader.objectUrl(material.id, asset.id));
          if (!active) {
            URL.revokeObjectURL(objectUrl);
            throw new Error("material-asset-load-cancelled");
          }
          objectUrls.add(objectUrl);
          return { id: asset.id, kind: "image" as const, value: objectUrl };
        }));

        const fulfilledEntries = settledEntries.flatMap((entry) => entry.status === "fulfilled" ? [entry.value] : []);
        const imageEntries = fulfilledEntries
          .filter((entry) => entry.kind === "image")
          .map((entry) => [entry.id, entry.value] as const);
        const htmlEntries = fulfilledEntries
          .filter((entry) => entry.kind === "html")
          .map((entry) => [entry.id, entry.value] as const);
        const resolvedIds = new Set(fulfilledEntries.map((entry) => entry.id));
        const failedCount = assetIds.filter((assetId) => !resolvedIds.has(assetId)).length;

        if (active) {
          setAssetUrls(Object.fromEntries(imageEntries));
          setHtmlAssets(Object.fromEntries(htmlEntries));
          setAssetTags(materialAssetTagsMap(assets));
          setAssetLoadState(failedCount === 0 ? "ready" : fulfilledEntries.length > 0 ? "partial-error" : "error");
        }
      })
      .catch(() => {
        objectUrls.forEach((url) => URL.revokeObjectURL(url));
        objectUrls.clear();
        if (active) {
          setAssetUrls({});
          setHtmlAssets({});
          setAssetTags({});
          setAssetLoadState("error");
        }
      });

    return () => {
      active = false;
      objectUrls.forEach((url) => URL.revokeObjectURL(url));
      objectUrls.clear();
    };
  }, [assetKey, assetLoader, assetReloadVersion, material.id, material.updatedAt]);

  function requestBlockFocus(kind: "htmlGame" | "image" | "externalActivity" | "document", blockId: string) {
    if (kind === "image" && autoFitImageBlockIds.has(blockId)) return;
    if (kind === "htmlGame") {
      const block = allBlocks.find((candidate) => candidate.id === blockId && candidate.type === "htmlGame");
      if (!block || !htmlForGame(block)) return;
      if (gameLifecycle?.requests[blockId]) return;
      minimizedGamesRef.current.delete(launchKey(blockId));
      locallyStoppedGamesRef.current.delete(launchKey(blockId));
      setLaunchedGameIds((current) => new Set(current).add(blockId));
      // Reopening a minimized game preserves its run; a fresh launch gets a new identity.
      if (!htmlGameSync || htmlGameSync.presentedBlockId !== blockId) htmlGameSync?.setPresentedBlock(blockId);
    }
    if (kind === "externalActivity") {
      const block = allBlocks.find((candidate) => candidate.id === blockId && candidate.type === "externalActivity");
      if (!block) return;
      if (!externalActivitySync) {
        if (block.url) window.open(block.url, "_blank", "noopener,noreferrer");
        return;
      }
      externalActivitySync.open(block);
    }
    setFocusedBlock({ kind, blockId });
  }

  function stopGame(blockId: string, retry = false) {
    if (htmlGameSync) {
      const pending = retry ? gameLifecycle?.requests[blockId] : undefined;
      const runId = pending?.runId ?? htmlGameSync.authorityRuns[blockId] ?? knownGameRunsRef.current[blockId] ?? htmlGameSync.snapshots[blockId]?.runId ?? gameLaunchId;
      if (!runId || !htmlGameSync.stopRun) return;
      htmlGameSync.stopRun(blockId, runId, pending?.launchId ?? gameLaunchId ?? undefined);
      if (pending?.launchId && pending.launchId !== gameLaunchId) return;
    }
    locallyStoppedGamesRef.current.add(launchKey(blockId));
    setLaunchedGameIds((current) => { const next = new Set(current); next.delete(blockId); return next; });
    setFocusedBlock((current) => current?.blockId === blockId ? null : current);
    window.requestAnimationFrame(() => {
      Array.from(globalThis.document.querySelectorAll<HTMLElement>("[data-playsay-launcher-for]"))
        .find((element) => element.dataset.playsayLauncherFor === blockId)?.focus();
    });
  }

  function closeBlockFocus() {
    const blockId = focusedBlock?.blockId;
    if (focusedBlock?.kind === "htmlGame") {
      if (blockId) minimizedGamesRef.current.add(launchKey(blockId));
    }
    if (focusedBlock?.kind === "externalActivity") {
      if (!externalActivitySync) return;
      if (!externalActivitySync.isHost && externalActivitySync.active?.phase !== "ERROR") return;
      externalActivitySync.returnToLesson();
    }
    setFocusedBlock(null);
    if (blockId) {
      window.requestAnimationFrame(() => {
        Array.from(globalThis.document.querySelectorAll<HTMLElement>("[data-playsay-launcher-for]"))
          .find((element) => element.dataset.playsayLauncherFor === blockId)
          ?.focus();
      });
    }
  }

  useEffect(() => {
    if (!focusedBlock) return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeBlockFocus();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [focusedBlock]);

  function selectPage(pageId: string) {
    if (onActivePageIdChange) {
      onActivePageIdChange(pageId);
    } else {
      setInternalActivePageId(pageId);
    }
  }

  const pagePicker = pagePickerVisible ? (
    <nav className="playsay-page-picker" aria-label={t("materials.renderer.pagePicker")}>
      {document.pages.map((item, index) => (
        <button
          aria-label={t("materials.renderer.selectPage", { number: index + 1, title: item.title })}
          aria-current={item.id === page.id ? "page" : undefined}
          className="playsay-page-picker-button"
          data-active={item.id === page.id ? "true" : "false"}
          disabled={!pagePickerEnabled}
          key={item.id}
          onClick={() => selectPage(item.id)}
          type="button"
        >
          <span>{index + 1}</span>
          <strong>{item.title}</strong>
        </button>
      ))}
    </nav>
  ) : null;

  return (
    <div
      className={`playsay-rendered-material${isStaticImagePage ? " playsay-static-image-page" : ""}`}
      data-playsay-layout={page.layout}
      data-playsay-page-id={page.id}
      data-presentation-kind={focusedBlock?.kind}
    >
      {showScoreBadge && numericScore !== null ? (
        <div className="playsay-material-score-badge">
          <span>{material.cefrLevel}</span>
          <strong>{formatMaterialScore(numericScore)}</strong>
        </div>
      ) : null}
      {!isStaticImagePage && !isHtmlGamePage && !lessonChrome ? (
        <div className="playsay-task-kicker">
          <FileText className="h-4 w-4 text-primary" />
          {material.title}
        </div>
      ) : null}
      {mobilePagesHost && mode === "classroom"
        ? pagePickerVisible ? createPortal(
          <MobilePagePicker
            activePageId={page.id}
            disabled={!pagePickerEnabled}
            onSelectPage={selectPage}
            pages={document.pages}
          />,
          mobilePagesHost,
        ) : null
        : lessonChrome && (pageSelectHost || pagePickerHost)
          ? (
            <>
              {/* The lesson row keeps a compact select; the open lesson panel adds the full list. */}
              {pageSelectHost && pagePickerVisible ? createPortal(
                <MobilePagePicker
                  activePageId={page.id}
                  disabled={!pagePickerEnabled}
                  onSelectPage={selectPage}
                  pages={document.pages}
                />,
                pageSelectHost,
              ) : null}
              {pagePickerHost && pagePicker ? createPortal(pagePicker, pagePickerHost) : null}
            </>
          )
          : pagePicker}
      {assetLoadState === "loading" ? (
        <div aria-live="polite" className="mb-3 inline-flex items-center gap-2 text-sm font-bold text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          {t("materials.renderer.assetsLoading")}
        </div>
      ) : null}
      {assetLoadState === "partial-error" || assetLoadState === "error" ? (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm font-bold" role="alert">
          <span className="inline-flex items-center gap-2">
            <AlertCircle className="h-4 w-4 text-destructive" />
            {assetLoadState === "partial-error"
              ? t("materials.renderer.assetsPartiallyUnavailable")
              : t("materials.renderer.assetsUnavailable")}
          </span>
          <button
            className="inline-flex items-center gap-1.5 font-extrabold text-primary underline"
            onClick={() => setAssetReloadVersion((current) => current + 1)}
            type="button"
          >
            <RefreshCw className="h-4 w-4" />
            {t("materials.renderer.retryAssets")}
          </button>
        </div>
      ) : null}
      {!isStaticImagePage && !isHtmlGamePage && !(lessonChrome && pagePickerVisible) ? <h3>{page.title}</h3> : null}
      {!isStaticImagePage && !isHtmlGamePage && !lessonChrome && material.description ? <p className="playsay-task-subtitle">{material.description}</p> : null}
      <div
        className={`playsay-material-blocks${isStaticImagePage ? " playsay-material-blocks-static-image" : ""}${isHtmlGamePage ? " playsay-material-blocks-html-game" : ""}`}
      >
        {page.blocks.map((block) => {
          const htmlGameAssetId = block.type === "htmlGame" ? block.gameRevisionId ?? materialAssetIdFromUrl(block.url) : null;
          const gameLoading = block.gameRevisionId ? libraryLoadState === "loading" || libraryLoadState === "idle" : assetLoadState === "loading" || (assetLoadState === "idle" && material.id !== "preview");
          const htmlGameContentState = block.type !== "htmlGame"
            ? undefined
            : !htmlGameAssetId
              ? "unavailable" as const
              : htmlForGame(block)
                ? "ready" as const
                : gameLoading
                  ? "loading" as const
                  : "unavailable" as const;
          return <RenderedMaterialBlock
            allowVideoFullscreen={videoFullscreenAllowed}
            answer={answers[block.id]}
            assetsLoading={assetLoadState === "loading"}
            assetTags={assetTags}
            assetUrls={assetUrls}
            block={block.gameId && block.gameRevisionId ? { ...block, gameIconUrl: libraryCovers[block.gameRevisionId] } : block}
            htmlGameContentState={htmlGameContentState}
            key={block.id}
            materialId={material.id}
            mode={mode}
            videoSync={videoSync}
            onAnswerChange={onAnswerChange}
            exerciseParticipants={exerciseParticipants}
            onExerciseInteractionChange={onExerciseInteractionChange}
            onAssetTagsChange={async (assetId, tags) => {
              setAssetTags((current) => ({ ...current, [assetId]: tags }));
              await onAssetTagsChange?.(assetId, tags);
            }}
            onBlockPatchCommit={onBlockPatchCommit}
            onVideoMetadataEdit={onVideoMetadataEdit}
            onBlockPatch={onBlockPatch}
            onRequestFocus={requestBlockFocus}
            pageLayout={page.layout}
            staticImageFocus={!autoFitImageBlockIds.has(block.id)}
            documentExpanded={focusedBlock?.kind === "document" && focusedBlock.blockId === block.id}
            canControlDocumentPage={canControlDocuments}
            documentState={block.type === "document"
              ? documentViewerStates[block.id] ?? defaultDocumentViewerState(block)
              : undefined}
            onDocumentStateChange={block.type === "document"
              ? (state) => updateDocumentState(block, state)
              : undefined}
          />;
        })}
      </div>
      {allBlocks.filter((block) => launchedGameIds.has(block.id) && focusedBlock?.blockId !== block.id).map((block) => (
        <button key={`stop-${block.id}`} className="playsay-material-minimized-stop" onClick={() => stopGame(block.id)} type="button"
          disabled={Boolean(htmlGameSync && !htmlGameSync.stopRun)}
          aria-label={t("materials.renderer.stopGame")}><X className="h-4 w-4" />{t("materials.renderer.stopGame")}</button>
      ))}
      {Object.values(gameLifecycle?.requests ?? {}).map((request) => (
        <div key={request.runId} role="status" className="playsay-material-game-stop-status">
          {t(request.phase === "incompatible" ? "materials.renderer.gameStopUpdateRequired" : "materials.renderer.gameStopPending")}
          <button onClick={() => stopGame(request.blockId, true)} type="button">{t("materials.renderer.gameStopRetry")}</button>
        </div>
      ))}
      <div
        aria-hidden={focusedBlock === null ? "true" : undefined}
        className="playsay-material-focus-stack"
        data-active={focusedBlock === null ? "false" : "true"}
        data-kind={focusedBlock?.kind}
      >
        {focusedBlock?.kind === "htmlGame" ? (
          <button
            aria-label={t("materials.renderer.stopGame")}
            title={t("materials.renderer.stopGame")}
            className="playsay-material-focus-close playsay-material-game-stop"
            data-testid="material-game-stop"
            onClick={() => stopGame(focusedBlock.blockId)}
            disabled={Boolean(htmlGameSync && !htmlGameSync.stopRun)}
            type="button"
          ><X className="h-5 w-5" /></button>
        ) : null}
        {focusedBlock && focusedBlock.kind !== "externalActivity" ? (
          <button
            aria-label={focusedBlock.kind === "htmlGame"
              ? t("materials.renderer.closeGame")
              : focusedBlock.kind === "document"
                ? t("materials.document.restorePanel")
                : t("materials.renderer.closeImage")}
            className={`playsay-material-focus-close${focusedBlock.kind === "htmlGame" ? " playsay-material-game-minimize" : ""}`}
            data-testid="material-focus-close"
            onClick={closeBlockFocus}
            title={focusedBlock.kind === "htmlGame"
              ? t("materials.renderer.closeGame")
              : focusedBlock.kind === "document"
                ? t("materials.document.restorePanel")
                : t("materials.renderer.closeImage")}
            type="button"
          >
            <Minimize2 className="h-5 w-5" />
          </button>
        ) : null}
        {allBlocks.filter((block) => block.type === "htmlGame" && launchedGameIds.has(block.id)).map((block) => {
          const assetId = materialAssetIdFromUrl(block.url);
          const active = focusedBlock?.kind === "htmlGame" && focusedBlock.blockId === block.id;
          const html = htmlForGame(block);
          const contentState = !assetId && !block.gameRevisionId
            ? "unavailable" as const
            : html
              ? "ready" as const
              : block.gameRevisionId ? libraryLoadState === "loading" ? "loading" as const : "unavailable" as const
              : assetLoadState === "loading" || (assetLoadState === "idle" && material.id !== "preview")
                ? "loading" as const
                : "unavailable" as const;
          return (
            <div className="playsay-material-focused-game" data-active={active ? "true" : "false"} key={`${block.id}:${gameLaunchId ?? "local"}`}>
              <HtmlGameFrame
                blockId={block.id}
                fillAvailable={active}
                height={block.height ?? 640}
                html={html}
                contentState={contentState}
                onClose={closeBlockFocus}
                onRetry={() => setAssetReloadVersion((current) => current + 1)}
                sync={htmlGameSync}
                title={block.title}
              />
            </div>
          );
        })}
        {focusedBlock?.kind === "externalActivity" && focusedBlockValue?.type === "externalActivity" && externalActivitySync ? (
          <ExternalActivityFrame block={focusedBlockValue} sync={externalActivitySync} />
        ) : null}
        {focusedBlock?.kind === "image" && focusedBlockValue && (focusedBlockValue.type === "image" || focusedBlockValue.type === "generatedImage") ? (
          <figure className="playsay-material-focused-image" data-playsay-annotation-anchor="true" ref={focusedImageRef}>
            {resolveMaterialImageUrl(focusedBlockValue.url, assetUrls) ? (
              <img
                alt={focusedBlockValue.alt || focusedBlockValue.caption || focusedBlockValue.prompt || focusedBlockValue.title}
                data-playsay-annotation-anchor-id={focusedBlockValue.id}
                draggable={false}
                onDragStart={(event) => event.preventDefault()}
                src={resolveMaterialImageUrl(focusedBlockValue.url, assetUrls)}
              />
            ) : null}
          </figure>
        ) : null}
        {focusedBlock?.kind === "document" && focusedBlockValue?.type === "document" ? (
          <DocumentMaterialViewer
            block={focusedBlockValue}
            canControlPage={canControlDocuments}
            expanded
            onExpandedChange={(expanded) => { if (!expanded) closeBlockFocus(); }}
            onStateChange={(state) => updateDocumentState(focusedBlockValue, state)}
            src={focusedBlockValue.documentAssetId ? assetUrls[focusedBlockValue.documentAssetId] : undefined}
            state={documentViewerStates[focusedBlockValue.id] ?? defaultDocumentViewerState(focusedBlockValue)}
          />
        ) : null}
      </div>
    </div>
  );
}


export function AnnotationToolButton({
  active,
  children,
  disabled = false,
  label,
  onClick,
  testId,
}: {
  active: boolean;
  children: ReactNode;
  disabled?: boolean;
  label: string;
  onClick: () => void;
  testId?: string;
}) {
  return (
    <button
      aria-label={label}
      className="playsay-annotation-button"
      data-active={active ? "true" : "false"}
      data-testid={testId}
      disabled={disabled}
      onClick={onClick}
      title={label}
      type="button"
    >
      {children}
    </button>
  );
}
