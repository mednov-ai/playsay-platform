import { uploadedHtmlGameReference } from "../model/uploadedHtmlGameReference";
import { requestGameProcessing } from "../../../shared/api/games";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { type CourseLessonMap } from "../../../entities/schedule/model";
import {
  fetchMaterial,
  fetchMaterialAssets,
  fetchMaterialAssetText,
  fetchMaterialGameAdaptation,
  fetchMaterialHtmlGameEnrichment,
  applyMaterialGameAdaptation,
  requestMaterialHtmlGameEnrichment,
  requestMaterialGameAdaptation,
  revalidateMaterialGameAdaptation,
  rollbackMaterialGameAdaptation,
  uploadMaterialHtmlGameAsset,
  uploadMaterialImageAsset,
  type Course,
  type CourseLesson,
  type LessonMaterial,
  type LessonMaterialAnswerSuggestionsInput,
  type LessonMaterialAnswerSuggestions,
  type LessonMaterialAsset,
  type LessonMaterialAssetUpdateInput,
  type LessonMaterialDraft,
  type LessonMaterialDraftInput,
  type LessonMaterialGenerateImagesInput,
  type LessonMaterialInput,
  type MaterialHtmlGameEnrichment,
  type MaterialGameAdaptation,
  type MaterialExternalActivityResolution,
  type LessonMaterialUrlDraftInput,
  type MeProfile,
} from "../../../shared/api/playsay";
import { htmlGameUploadErrorMessage, validateHtmlGameUpload } from "../../../shared/api/htmlGameUploadPolicy";
import { isGuaranteedExternalActivityUrl } from "../../../shared/api/externalActivityPolicy";

import {
  MaterialBlockType,
  MaterialDraftSourceImage,
  MaterialEditorBlock,
  MaterialFormState,
  MaterialImageGenerationProgress,
  countPendingMaterialImageTargets,
  defaultMaterialForm,
  duplicateMaterialForm,
  materialDraftToForm,
  materialAssetIdFromUrl,
  materialFormToInput,
  materialFormWithBlockPatch,
  materialPreviewFromForm,
  materialToForm,
  newMaterialBlock,
  prepareMaterialDraftSourceImage,
  readPromptFromSourceMeta,
  readUrlFromSourceMeta,
} from "../model/materialDocument";
import {
  createReadyDocumentMaterial,
  documentFileFingerprint,
  type PendingDocumentMaterialUpload,
} from "../model/documentUpload";
import { hasInvalidManualHtmlGameTitle, isEnglishHtmlGameTitle } from "../model/htmlGameTitle";
import { useMaterialAssets } from "../hooks/useMaterialAssets";
import { useMaterialLibraryState } from "../hooks/useMaterialLibraryState";
import { MaterialAccessMessage } from "./MaterialAccessMessage";
import { MaterialBlockPalette } from "./MaterialBlockPalette";
import { MaterialDetailsDrawer } from "./MaterialDetailsDrawer";
import { MaterialDraftPanel } from "./MaterialDraftPanel";
import { MaterialEditorHeader } from "./MaterialEditorHeader";
import { MaterialEditorForm } from "./MaterialEditorForm";
import { MaterialLessonLinkPanel } from "./MaterialLessonLinkPanel";
import { MaterialLibraryHeader } from "./MaterialLibraryHeader";
import { teacherMaterialCatalogEnabled } from "../../../shared/config/teacherMaterialCatalog";
import { MaterialLibraryList } from "./MaterialLibraryList";
import { TeacherMaterialCatalog } from "./TeacherMaterialCatalog";
import { CatalogCollectionPanel } from "./CatalogCollectionPanel";
import { Button } from "../../../components/ui/button";
import { MaterialPlayPreviewDialog } from "./MaterialPlayPreviewDialog";
import { GameAdaptationReviewDialog } from "./GameAdaptationReviewDialog";
import { MaterialReaderPreview } from "./MaterialReaderPreview";
import { WorksheetImportWorkspace } from "./WorksheetImportWorkspace";
import { useAppTranslation } from "../../../shared/i18n";
import { documentMaterialsEnabled } from "../../../shared/config/documentMaterials";

export function MaterialLibraryPanel({
  courses,
  disabled,
  lessons,
  loading,
  materials,
  message,
  onArchive,
  onDraft,
  onDraftFromUrl,
  onGenerateImages,
  onSuggestAcceptedAnswers,
  onUpdateAsset,
  onLinkLesson,
  onRefresh,
  onSave,
  onAuthoringStateChange,
  profile,
  workspaceNavigation,
}: {
  courses: Course[];
  disabled: boolean;
  lessons: CourseLessonMap;
  loading: boolean;
  materials: LessonMaterial[];
  message: string | null;
  onArchive: (materialId: string) => void;
  onDraft: (input: LessonMaterialDraftInput) => Promise<LessonMaterialDraft | null>;
  onDraftFromUrl: (input: LessonMaterialUrlDraftInput) => Promise<LessonMaterialDraft | null>;
  onGenerateImages: (materialId: string, input: LessonMaterialGenerateImagesInput) => Promise<LessonMaterial | null>;
  onSuggestAcceptedAnswers: (materialId: string, input: LessonMaterialAnswerSuggestionsInput) => Promise<LessonMaterialAnswerSuggestions | null>;
  onUpdateAsset: (materialId: string, assetId: string, input: LessonMaterialAssetUpdateInput) => Promise<LessonMaterialAsset | null>;
  onLinkLesson: (courseId: string, lesson: CourseLesson, materialId: string | null) => void;
  onRefresh: () => void;
  onSave: (input: LessonMaterialInput, materialId?: string) => Promise<LessonMaterial | null>;
  onAuthoringStateChange?: (state: { dirty: boolean; focused: boolean }) => void;
  profile: MeProfile | null;
  workspaceNavigation?: ReactNode;
}) {
  const { t } = useAppTranslation();
  const authorShellRef = useRef<HTMLElement>(null);
  const canManage = profile?.roles.some((role) => role === "TEACHER" || role === "ADMIN") ?? false;
  const { lessonOptions, selectedLessonKey, setSelectedLessonKey } = useMaterialLibraryState({ courses, lessons });
  const [form, setForm] = useState<MaterialFormState>(() => defaultMaterialForm());
  const [draftPrompt, setDraftPrompt] = useState("");
  const [draftUrl, setDraftUrl] = useState("");
  const [draftUrlGuidance, setDraftUrlGuidance] = useState<string | null>(null);
  const [draftImage, setDraftImage] = useState<MaterialDraftSourceImage | null>(null);
  const [draftImageMessage, setDraftImageMessage] = useState<string | null>(null);
  const [selectedDocument, setSelectedDocument] = useState<LessonMaterial | null>(null);
  const [catalogRevision, setCatalogRevision] = useState(0);
  const [workspaceMode, setWorkspaceMode] = useState<"library" | "edit" | "preview">("library");
  const [worksheetImportOpen, setWorksheetImportOpen] = useState(false);
  const [videoMetadataBlockId, setVideoMetadataBlockId] = useState<string | null>(null);
  const [activeBlockId, setActiveBlockId] = useState<string | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [savedFormFingerprint, setSavedFormFingerprint] = useState(() => materialFormFingerprint(form));
  const [playPreviewOpen, setPlayPreviewOpen] = useState(false);
  const [imageGenerationProgress, setImageGenerationProgress] = useState<MaterialImageGenerationProgress | null>(null);
  const [assetUploadMessage, setAssetUploadMessage] = useState<string | null>(null);
  const [htmlGameEnrichments, setHtmlGameEnrichments] = useState<Record<string, MaterialHtmlGameEnrichment>>({});
  const [htmlGameAdaptations, setHtmlGameAdaptations] = useState<Record<string, MaterialGameAdaptation>>({});
  const [gameAdaptationPreview, setGameAdaptationPreview] = useState<{
    blockId: string;
    html: string;
    mechanicsValidation?: string;
    report?: string | null;
    validationReport?: MaterialGameAdaptation["validationReport"];
  } | null>(null);
  const enrichmentPollTokensRef = useRef<Record<string, number>>({});
  const adaptationPollTokensRef = useRef<Record<string, number>>({});
  const assetUploadTokensRef = useRef<Record<string, number>>({});
  const adaptationHydrationKeyRef = useRef("");
  const mountedRef = useRef(true);
  const formRef = useRef(form);
  const savedFormFingerprintRef = useRef(savedFormFingerprint);
  const documentUploadDraftRef = useRef<PendingDocumentMaterialUpload | null>(null);
  const catalogEnabled = teacherMaterialCatalogEnabled();
  const assetMaterials = useMemo(() => {
    if (!catalogEnabled) return materials;
    if (workspaceMode === "library") return [];
    const selected = materials.find(item => item.id === form.id) ?? (selectedDocument?.id === form.id ? selectedDocument : null);
    return selected ? [selected, ...materials.filter(item => item.id !== selected.id)] : materials;
  }, [catalogEnabled, workspaceMode, materials, form.id, selectedDocument]);
  function refreshLibrary() {
    if (catalogEnabled) setCatalogRevision(revision => revision + 1);
    onRefresh();
  }

  const { assetLibrary, currentMaterialAssets, syncMaterialAssets } = useMaterialAssets({
    canManage,
    formMaterialId: form.id,
    materials: assetMaterials,
  });
  const canGenerateDraft = draftPrompt.trim().length > 0 || draftImage !== null;
  const canGenerateUrlDraft = draftUrl.trim().length > 0;
  const pendingImageTargetsCount = countPendingMaterialImageTargets(form.document, currentMaterialAssets);
  const canGenerateImages = pendingImageTargetsCount > 0;
  const blocks = form.document.pages[0]?.blocks ?? [];
  const hasInvalidGameTitle = hasInvalidManualHtmlGameTitle(form.document);
  const canSave = form.title.trim().length > 0 && blocks.length > 0 && !hasInvalidGameTitle;
  const isDirty = materialFormFingerprint(form) !== savedFormFingerprint;
  const authoringFocused = workspaceMode !== "library";

  formRef.current = form;
  savedFormFingerprintRef.current = savedFormFingerprint;

  useEffect(() => {
    onAuthoringStateChange?.({ dirty: authoringFocused && isDirty, focused: authoringFocused });
  }, [authoringFocused, isDirty, onAuthoringStateChange]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      onAuthoringStateChange?.({ dirty: false, focused: false });
    };
  }, [onAuthoringStateChange]);

  async function pollHtmlGameEnrichment(materialId: string, assetId: string, blockId: string) {
    const token = (enrichmentPollTokensRef.current[blockId] ?? 0) + 1;
    enrichmentPollTokensRef.current[blockId] = token;
    for (let attempt = 0; attempt < 60; attempt += 1) {
      await new Promise((resolve) => window.setTimeout(resolve, attempt < 5 ? 2_000 : 5_000));
      if (!mountedRef.current || enrichmentPollTokensRef.current[blockId] !== token) return;
      try {
        const status = await fetchMaterialHtmlGameEnrichment(materialId, assetId, blockId);
        setHtmlGameEnrichments((current) => ({ ...current, [blockId]: status }));
        if (status.status === "READY") {
          const currentForm = formRef.current;
          if (currentForm.id === materialId && status.gameIconUrl) {
            const currentBlock = currentForm.document.pages.flatMap((page) => page.blocks).find((block) => block.id === blockId);
            const nextForm = materialFormWithBlockPatch(currentForm, blockId, {
              gameIconUrl: status.gameIconUrl,
              ...(currentBlock?.gameTitleSource === "USER" ? {} : {
                title: status.title ?? currentBlock?.title,
                gameTitleSource: normalizeGameTitleSource(status.titleSource),
              }),
            });
            const wasClean = materialFormFingerprint(currentForm) === savedFormFingerprintRef.current;
            formRef.current = nextForm;
            setForm(nextForm);
            if (wasClean) {
              const fingerprint = materialFormFingerprint(nextForm);
              savedFormFingerprintRef.current = fingerprint;
              setSavedFormFingerprint(fingerprint);
            }
          }
          const assets = await fetchMaterialAssets(materialId);
          const material = assetMaterials.find((item) => item.id === materialId);
          if (material) syncMaterialAssets(material, assets);
          refreshLibrary();
          return;
        }
        if (status.status === "FAILED") return;
      } catch {
        if (attempt >= 59) return;
      }
    }
  }

  async function pollGameAdaptation(materialId: string, assetId: string, blockId: string, jobId: string) {
    const token = (adaptationPollTokensRef.current[blockId] ?? 0) + 1;
    adaptationPollTokensRef.current[blockId] = token;
    for (let attempt = 0; attempt < 90; attempt += 1) {
      await new Promise((resolve) => window.setTimeout(resolve, attempt < 5 ? 2_000 : 5_000));
      if (!mountedRef.current || adaptationPollTokensRef.current[blockId] !== token) return;
      try {
        const status = await fetchMaterialGameAdaptation(materialId, assetId, jobId);
        setHtmlGameAdaptations((current) => ({ ...current, [blockId]: status }));
        if (status.status === "READY_FOR_REVIEW" || status.status === "FAILED") {
          if (status.status === "READY_FOR_REVIEW") {
            const assets = await fetchMaterialAssets(materialId);
            const material = assetMaterials.find((item) => item.id === materialId);
            if (material) syncMaterialAssets(material, assets);
          }
          return;
        }
      } catch {
        if (attempt >= 89) return;
      }
    }
  }

  const adaptationHydrationKey = form.id
    ? `${form.id}:${blocks
      .filter((block) => block.gameAdaptationJobId && block.gameAdaptationSourceAssetId)
      .map((block) => `${block.id}:${block.gameAdaptationSourceAssetId}:${block.gameAdaptationJobId}`)
      .join("|")}`
    : "";

  useEffect(() => {
    if (!adaptationHydrationKey || adaptationHydrationKeyRef.current === adaptationHydrationKey || !form.id) {
      return;
    }
    adaptationHydrationKeyRef.current = adaptationHydrationKey;
    let cancelled = false;
    const materialId = form.id;
    const resumable = blocks.filter(
      (block) => block.gameAdaptationJobId && block.gameAdaptationSourceAssetId,
    );

    void Promise.all(resumable.map(async (block) => {
      const sourceAssetId = block.gameAdaptationSourceAssetId!;
      const jobId = block.gameAdaptationJobId!;
      try {
        const status = await fetchMaterialGameAdaptation(materialId, sourceAssetId, jobId);
        if (cancelled || !mountedRef.current) return;
        setHtmlGameAdaptations((current) => ({ ...current, [block.id]: status }));
        if (!["READY_FOR_REVIEW", "APPLIED", "ROLLED_BACK", "FAILED"].includes(status.status)) {
          void pollGameAdaptation(materialId, sourceAssetId, block.id, jobId);
        }
      } catch {
        // A removed or inaccessible adaptation must not block opening the material.
      }
    }));

    return () => {
      cancelled = true;
    };
  }, [adaptationHydrationKey, blocks, form.id]);

  async function startHtmlGameEnrichment(
    materialId: string,
    assetId: string,
    blockId: string,
    preferredTitle?: string,
    regenerateIcon = false,
  ) {
    const status = await requestMaterialHtmlGameEnrichment(materialId, assetId, {
      blockId,
      preferredTitle,
      regenerateIcon,
    });
    setHtmlGameEnrichments((current) => ({ ...current, [blockId]: status }));
    void pollHtmlGameEnrichment(materialId, assetId, blockId);
  }

  function updateForm<Key extends keyof MaterialFormState>(field: Key, value: MaterialFormState[Key]) {
    setForm((current) => ({ ...current, [field]: value }));
  }

  function resetForm() {
    const nextForm = defaultMaterialForm();
    setForm(nextForm);
    setSavedFormFingerprint(materialFormFingerprint(nextForm));
    setDraftPrompt("");
    setDraftUrl("");
    setDraftImage(null);
    setDraftImageMessage(null);
    setActiveBlockId(null);
    setDetailsOpen(false);
    setHtmlGameEnrichments({});
    setHtmlGameAdaptations({});
    enrichmentPollTokensRef.current = {};
    adaptationPollTokensRef.current = {};
    setWorkspaceMode("edit");
  }

  const [worksheetFailed, setWorksheetFailed] = useState(false);
  useEffect(() => {
    const url = new URL(window.location.href);
    const id = url.searchParams.get("mcpWorksheet");
    if (!id || !canManage || form.id || loading || workspaceMode !== "library") return;
    let active = true;
    const finish = () => {
      const current = new URL(window.location.href);
      if (!active || current.searchParams.get("mcpWorksheet") !== id) return false;
      current.searchParams.delete("mcpWorksheet");
      window.history.replaceState(window.history.state, "", current);
      return true;
    };
    // The storefront loads pages on demand. A new draft may be outside the current page.
    const valid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id);
    const request = valid ? fetchMaterial(id) : Promise.reject(new Error("INVALID_ID"));
    void request.then((material) => {
      if (material.id !== id || material.ownerTeacherSubject !== profile?.subject) throw new Error("NOT_FOUND");
      if (!finish()) return;
      selectMaterial(material);
      setWorkspaceMode("edit");
    }).catch(() => {
      if (finish()) setWorksheetFailed(true);
    });
    return () => { active = false; };
  }, [canManage, form.id, loading, profile?.subject, workspaceMode]);

  function selectMaterial(material: LessonMaterial) {
    setSelectedDocument(material);
    const nextForm = materialToForm(material);
    setForm(nextForm);
    setSavedFormFingerprint(materialFormFingerprint(nextForm));
    setDraftPrompt(readPromptFromSourceMeta(material.sourceMeta));
    setDraftUrl(readUrlFromSourceMeta(material.sourceMeta));
    setDraftImage(null);
    setDraftImageMessage(null);
    setActiveBlockId(nextForm.document.pages[0]?.blocks[0]?.id ?? null);
    setDetailsOpen(false);
    setHtmlGameEnrichments({});
    setHtmlGameAdaptations({});
    enrichmentPollTokensRef.current = {};
    adaptationPollTokensRef.current = {};
    setWorkspaceMode("preview");
  }

  function addBlock(type: MaterialBlockType) {
    const nextBlock = newMaterialBlock(type);
    setWorkspaceMode("edit");
    setForm((current) => ({
      ...current,
      document: {
        ...current.document,
        pages: current.document.pages.map((page, index) => {
          if (index !== 0) {
            return page;
          }
          const activeIndex = page.blocks.findIndex((block) => block.id === activeBlockId);
          const insertionIndex = activeIndex >= 0 ? activeIndex + 1 : page.blocks.length;
          return {
            ...page,
            blocks: [
              ...page.blocks.slice(0, insertionIndex),
              nextBlock,
              ...page.blocks.slice(insertionIndex),
            ],
          };
        }),
      },
    }));
    setActiveBlockId(nextBlock.id);
    setPaletteOpen(false);
  }

  function updateBlock(blockId: string, patch: Partial<MaterialEditorBlock>) {
    setForm((current) => materialFormWithBlockPatch(current, blockId, patch));
  }

  function removeBlock(blockId: string) {
    setForm((current) => ({
      ...current,
      document: {
        ...current.document,
        pages: current.document.pages.map((page) => ({
          ...page,
          blocks: page.blocks.filter((block) => block.id !== blockId),
        })),
      },
    }));
    if (activeBlockId === blockId) {
      const blockIndex = blocks.findIndex((block) => block.id === blockId);
      setActiveBlockId(blocks[blockIndex + 1]?.id ?? blocks[blockIndex - 1]?.id ?? null);
    }
  }

  function moveBlock(blockId: string, direction: -1 | 1) {
    setForm((current) => ({
      ...current,
      document: {
        ...current.document,
        pages: current.document.pages.map((page, pageIndex) => {
          if (pageIndex !== 0) {
            return page;
          }
          const currentIndex = page.blocks.findIndex((block) => block.id === blockId);
          const targetIndex = currentIndex + direction;
          if (currentIndex < 0 || targetIndex < 0 || targetIndex >= page.blocks.length) {
            return page;
          }
          const nextBlocks = [...page.blocks];
          const [movedBlock] = nextBlocks.splice(currentIndex, 1);
          nextBlocks.splice(targetIndex, 0, movedBlock);
          return { ...page, blocks: nextBlocks };
        }),
      },
    }));
    setActiveBlockId(blockId);
  }

  async function saveCurrentMaterial() {
    if (hasInvalidGameTitle) {
      setAssetUploadMessage(t("materials.messages.gameTitleEnglishOnly"));
      return;
    }
    if (!canSave || disabled) {
      return;
    }
    const saved = await saveMaterialAndMaybeGenerate({ generateMissing: true });
    if (saved) {
      const nextForm = materialToForm(saved);
      setForm(nextForm);
      setSavedFormFingerprint(materialFormFingerprint(nextForm));
      setWorkspaceMode("preview");
    }
  }

  async function generateDraft() {
    const prompt = draftPrompt.trim() || t("materials.draft.defaultPrompt");
    const draft = await onDraft({
      title: form.title || null,
      prompt,
      language: form.language,
      cefrLevel: form.cefrLevel,
      sourceImageDataUrl: draftImage?.dataUrl ?? null,
      sourceFileName: draftImage?.fileName ?? null,
    });
    if (draft) {
      const nextForm = materialDraftToForm(draft);
      setForm(nextForm);
      setSavedFormFingerprint("");
      setDraftPrompt(readPromptFromSourceMeta(draft.sourceMeta) || prompt);
      setActiveBlockId(nextForm.document.pages[0]?.blocks[0]?.id ?? null);
      setWorkspaceMode("edit");
    }
  }

  async function generateDraftFromUrl() {
    const url = draftUrl.trim();
    if (!url) {
      return;
    }
    if (isGuaranteedExternalActivityUrl(url)) {
      setDraftUrlGuidance(t("materials.draft.externalActivityGuidance"));
      return;
    }
    setDraftUrlGuidance(null);
    const draft = await onDraftFromUrl({
      url,
      title: form.title || null,
      prompt: draftPrompt.trim() || null,
      language: form.language,
      cefrLevel: form.cefrLevel,
    });
    if (draft) {
      const nextForm = materialDraftToForm(draft);
      setForm(nextForm);
      setSavedFormFingerprint("");
      setDraftPrompt(readPromptFromSourceMeta(draft.sourceMeta));
      setDraftUrl(readUrlFromSourceMeta(draft.sourceMeta) || url);
      setActiveBlockId(nextForm.document.pages[0]?.blocks[0]?.id ?? null);
      setWorkspaceMode("edit");
    }
  }

  async function suggestAcceptedAnswers(blockId: string, itemIds: string[]) {
    if (!form.id) {
      return;
    }
    const result = await onSuggestAcceptedAnswers(form.id, { blockId, itemIds });
    if (!result) {
      return;
    }
    setWorkspaceMode("edit");
    setForm((current) => ({
      ...current,
      document: {
        ...current.document,
        pages: current.document.pages.map((page) => ({
          ...page,
          blocks: page.blocks.map((block) => {
            if (block.id !== result.blockId || !block.items?.length) {
              return block;
            }
            return {
              ...block,
              items: block.items.map((item, index) => {
                const itemId = item.id?.trim() || `${item.prompt}-${index}`;
                const suggested = result.items.find((suggestionItem) => suggestionItem.itemId === itemId);
                if (!suggested) {
                  return item;
                }
                const existingValues = new Set([
                  item.answer?.trim().toLowerCase(),
                  ...(item.acceptedAnswers ?? []).map((answer) => answer.trim().toLowerCase()),
                ].filter(Boolean));
                const aiSuggestedAnswers = [
                  ...(item.aiSuggestedAnswers ?? []),
                  ...suggested.suggestions.filter((suggestion) => !existingValues.has(suggestion.value.trim().toLowerCase())),
                ];
                return {
                  ...item,
                  aiSuggestedAnswers: aiSuggestedAnswers.filter((suggestion, suggestionIndex, allSuggestions) => (
                    suggestion.value.trim() &&
                    allSuggestions.findIndex((candidate) => candidate.value.trim().toLowerCase() === suggestion.value.trim().toLowerCase()) === suggestionIndex
                  )),
                };
              }),
            };
          }),
        })),
      },
    }));
  }

  async function handleDraftImageChange(file: File | null) {
    setDraftImageMessage(null);
    if (!file) {
      return;
    }

    try {
      const image = await prepareMaterialDraftSourceImage(file);
      setDraftImage(image);
      if (draftPrompt.trim().length === 0) {
        setDraftPrompt(t("materials.draft.defaultScanPrompt"));
      }
    } catch (caught) {
      setDraftImage(null);
      setDraftImageMessage(caught instanceof Error ? caught.message : t("materials.draft.imagePrepareFailed"));
    }
  }

  function linkSelectedLesson() {
    const option = lessonOptions.find((item) => item.key === selectedLessonKey);
    if (!option) {
      return;
    }
    onLinkLesson(option.courseId, option.lesson, form.id);
  }

  function duplicateCurrentMaterial() {
    const nextForm = duplicateMaterialForm(form);
    setForm(nextForm);
    setSavedFormFingerprint("");
    setActiveBlockId(nextForm.document.pages[0]?.blocks[0]?.id ?? null);
    setWorkspaceMode("edit");
  }

  async function saveMaterialAndMaybeGenerate({
    generateMissing = false,
  }: {
    generateMissing?: boolean;
  } = {}): Promise<LessonMaterial | null> {
    const saved = await onSave(materialFormToInput(form), form.id ?? undefined);
    if (!saved) {
      return null;
    }
    if (!generateMissing) {
      return saved;
    }

    let currentMaterial = saved;
    let currentAssets: LessonMaterialAsset[] = [];
    try {
      currentAssets = await fetchMaterialAssets(saved.id);
      syncMaterialAssets(saved, currentAssets);
    } catch {
      currentAssets = [];
    }
    const targetCount = countPendingMaterialImageTargets(materialToForm(currentMaterial).document, currentAssets);
    if (targetCount === 0) {
      return saved;
    }

    try {
      for (let index = 1; index <= targetCount; index += 1) {
        setImageGenerationProgress({ current: index, label: t("materials.progress.generatingImages"), total: targetCount });
        const generated = await onGenerateImages(currentMaterial.id, { maxImages: 1 });
        if (!generated) {
          return currentMaterial;
        }
        currentMaterial = generated;
        setForm(materialToForm(generated));
        try {
          currentAssets = await fetchMaterialAssets(generated.id);
          syncMaterialAssets(generated, currentAssets);
        } catch {
          currentAssets = [];
        }
        const remaining = countPendingMaterialImageTargets(materialToForm(generated).document, currentAssets);
        if (remaining === 0) {
          break;
        }
      }
      return currentMaterial;
    } finally {
      setImageGenerationProgress(null);
    }
  }

  async function generateCurrentImages() {
    const saved = await saveMaterialAndMaybeGenerate({ generateMissing: true });
    if (saved) {
      const nextForm = materialToForm(saved);
      setForm(nextForm);
      setSavedFormFingerprint(materialFormFingerprint(nextForm));
      setWorkspaceMode("preview");
    }
  }

  function updateMaterialBlock(blockId: string, patch: Partial<MaterialEditorBlock>) {
    updateBlock(blockId, patch);
  }

  async function updatePreviewAssetTags(assetId: string, tags: string[]): Promise<LessonMaterialAsset | null> {
    if (!form.id) {
      return null;
    }
    return onUpdateAsset(form.id, assetId, { tags });
  }

  async function persistMaterialBlockPatch(blockId: string, patch: Partial<MaterialEditorBlock>) {
    const nextForm = materialFormWithBlockPatch(form, blockId, patch);
    setForm(nextForm);
    const saved = await onSave(materialFormToInput(nextForm), nextForm.id ?? undefined);
    if (saved) {
      const savedForm = materialToForm(saved);
      setForm(savedForm);
      setSavedFormFingerprint(materialFormFingerprint(savedForm));
    }
  }

  async function persistResolvedExternalActivity(blockId: string, resolution: MaterialExternalActivityResolution) {
    const currentForm = formRef.current;
    const nextForm = materialFormWithBlockPatch(currentForm, blockId, {
      url: resolution.normalizedUrl,
      provider: resolution.provider,
      externalActivitySupportLevel: resolution.supportLevel,
    });
    const saved = await onSave(materialFormToInput(nextForm), nextForm.id ?? undefined);
    if (!saved) {
      throw new Error("EXTERNAL_ACTIVITY_SAVE_FAILED");
    }
    if (!mountedRef.current) return;
    const savedForm = materialToForm(saved);
    setForm(savedForm);
    setSavedFormFingerprint(materialFormFingerprint(savedForm));
  }

  async function uploadBlockAsset(blockId: string, kind: "image" | "htmlGame", file: File) {
    const token = (assetUploadTokensRef.current[blockId] ?? 0) + 1;
    assetUploadTokensRef.current[blockId] = token;
    const isCurrentAttempt = () => mountedRef.current
      && assetUploadTokensRef.current[blockId] === token
      && formRef.current.document.pages.some((page) => page.blocks.some((block) => block.id === blockId));
    setAssetUploadMessage(null);
    if (kind === "htmlGame") {
      try {
        validateHtmlGameUpload(file);
      } catch (caught) {
        if (isCurrentAttempt()) setAssetUploadMessage(htmlGameUploadErrorMessage(caught));
        return;
      }
    }
    const fallbackTitle = file.name.replace(/\.[^.]+$/, "").trim() || t("materials.defaults.materialTitle");
    let workingForm = form.title.trim() ? form : { ...form, title: fallbackTitle };
    let materialId = workingForm.id;
    if (!materialId) {
      const saved = await onSave(materialFormToInput(workingForm));
      if (!isCurrentAttempt()) return;
      if (!saved) {
        setAssetUploadMessage(t("materials.messages.assetUploadFailed"));
        return;
      }
      workingForm = materialToForm(saved);
      materialId = saved.id;
      setForm(workingForm);
      setSavedFormFingerprint(materialFormFingerprint(workingForm));
    }

    try {
      const asset = kind === "image"
        ? await uploadMaterialImageAsset(materialId, file)
        : await uploadMaterialHtmlGameAsset(materialId, file);
      if (!isCurrentAttempt()) return;
      const gameTitle = typeof asset.metadata.gameTitle === "string" ? asset.metadata.gameTitle.trim() : fallbackTitle;
      const gameTitleSource = normalizeGameTitleSource(typeof asset.metadata.gameTitleSource === "string" ? asset.metadata.gameTitleSource : undefined);
      const gameSyncCompatibility = normalizeGameSyncCompatibility(asset.metadata.syncCompatibility);
      const reference: Partial<MaterialEditorBlock> = kind === "htmlGame" ? uploadedHtmlGameReference(asset) : { url: `material-asset:${asset.id}` };
      const nextForm = materialFormWithBlockPatch(workingForm, blockId, {
        ...reference,
        ...(kind === "image"
          ? { alt: fallbackTitle, imageSize: workingForm.document.pages.flatMap((page) => page.blocks).find((block) => block.id === blockId)?.imageSize ?? "MEDIUM" }
          : {
              height: 640,
              title: gameTitle || fallbackTitle,
              gameTitleSource: gameTitleSource ?? "FILE",
              gameSyncCompatibility,
            }),
      });
      const saved = await onSave(materialFormToInput(nextForm), materialId);
      if (!isCurrentAttempt()) return;
      if (!saved) {
        setForm(nextForm);
        setAssetUploadMessage(t("materials.messages.assetLinkSaveFailed"));
        return;
      }
      const savedForm = materialToForm(saved);
      setForm(savedForm);
      setSavedFormFingerprint(materialFormFingerprint(savedForm));
      const assets = await fetchMaterialAssets(materialId);
      if (!isCurrentAttempt()) return;
      syncMaterialAssets(saved, assets);
      if (kind === "htmlGame") {
        try {
          if (reference.gameId && reference.gameRevisionId) {
            await requestGameProcessing({ id: reference.gameId, revisionId: reference.gameRevisionId }, "ENRICH", asset.id);
          } else {
            await startHtmlGameEnrichment(materialId, asset.id, blockId);
          }
          if (!isCurrentAttempt()) return;
        } catch {
          if (isCurrentAttempt()) setAssetUploadMessage(t("materials.messages.htmlGameUploadedIconFailed"));
          return;
        }
      }
      if (isCurrentAttempt()) {
        setAssetUploadMessage(kind === "image" ? t("materials.messages.imageUploaded") : t("materials.messages.htmlGameUploaded"));
      }
    } catch (caught) {
      if (isCurrentAttempt()) {
        setAssetUploadMessage(
          kind === "htmlGame"
            ? htmlGameUploadErrorMessage(caught)
            : caught instanceof Error ? caught.message : t("materials.messages.assetUploadFailed"),
        );
      }
    }
  }

  async function uploadDocumentMaterial(file: File) {
    setAssetUploadMessage(t("materials.document.uploading"));
    try {
      const fileFingerprint = documentFileFingerprint(file);
      const pending = documentUploadDraftRef.current?.fileFingerprint === fileFingerprint
        ? documentUploadDraftRef.current
        : null;
      const saved = await createReadyDocumentMaterial({
        file,
        onPending: (nextPending) => { documentUploadDraftRef.current = nextPending; },
        pending,
        save: onSave,
        titleFallback: t("materials.defaults.materialTitle"),
      });
      selectMaterial(saved);
      setWorkspaceMode("preview");
      setAssetUploadMessage(t("materials.document.uploadReady"));
      documentUploadDraftRef.current = null;
      refreshLibrary();
    } catch (caught) {
      const reason = caught instanceof Error ? caught.message : t("materials.document.uploadFailed");
      setAssetUploadMessage(`${reason} ${t("materials.document.uploadRecovery")}`);
    }
  }

  async function regenerateHtmlGameIcon(blockId: string) {
    const currentForm = formRef.current;
    const block = currentForm.document.pages.flatMap((page) => page.blocks).find((item) => item.id === blockId);
    const materialId = currentForm.id;
    const assetId = materialAssetIdFromUrl(block?.url);
    if (!block || !materialId || !assetId) return;
    if (!isEnglishHtmlGameTitle(block.title)) {
      setAssetUploadMessage(t("materials.messages.gameTitleEnglishOnly"));
      return;
    }
    const nextForm = materialFormWithBlockPatch(currentForm, blockId, { gameTitleSource: "USER" });
    const saved = await onSave(materialFormToInput(nextForm), materialId);
    if (!saved) {
      setAssetUploadMessage(t("materials.messages.gameIconRegenerationFailed"));
      return;
    }
    const savedForm = materialToForm(saved);
    setForm(savedForm);
    setSavedFormFingerprint(materialFormFingerprint(savedForm));
    try {
      await startHtmlGameEnrichment(materialId, assetId, blockId, block.title, true);
      setAssetUploadMessage(t("materials.messages.gameIconRegenerationStarted"));
    } catch {
      setAssetUploadMessage(t("materials.messages.gameIconRegenerationFailed"));
    }
  }

  async function requestGameAdaptation(blockId: string) {
    const currentForm = formRef.current;
    const block = currentForm.document.pages.flatMap((page) => page.blocks).find((item) => item.id === blockId);
    const materialId = currentForm.id;
    const assetId = materialAssetIdFromUrl(block?.url);
    if (!block || !materialId || !assetId) return;
    try {
      const adaptation = await requestMaterialGameAdaptation(materialId, assetId, { blockId });
      setHtmlGameAdaptations((current) => ({ ...current, [blockId]: adaptation }));
      setAssetUploadMessage(
        adaptation.status === "READY_FOR_REVIEW"
          ? t("materials.messages.gameSyncAlreadyCompatible")
          : t("materials.messages.gameAdaptationStarted"),
      );
      if (adaptation.status !== "READY_FOR_REVIEW") {
        void pollGameAdaptation(materialId, assetId, blockId, adaptation.id);
      } else if (adaptation.compatibility === "SDK_V1" && !adaptation.adaptedAssetId) {
        const nextForm = materialFormWithBlockPatch(currentForm, blockId, { gameSyncCompatibility: "SDK_V1" });
        formRef.current = nextForm;
        setForm(nextForm);
      }
    } catch (caught) {
      setAssetUploadMessage(caught instanceof Error ? caught.message : t("materials.messages.gameAdaptationFailed"));
    }
  }

  async function previewGameAdaptation(blockId: string) {
    const adaptation = htmlGameAdaptations[blockId];
    if (!form.id || !adaptation?.adaptedAssetId) return;
    try {
      const html = await fetchMaterialAssetText(form.id, adaptation.adaptedAssetId);
      setGameAdaptationPreview({
        blockId,
        html,
        mechanicsValidation: adaptation.mechanicsValidation,
        report: adaptation.report,
        validationReport: adaptation.validationReport,
      });
    } catch (caught) {
      setAssetUploadMessage(caught instanceof Error ? caught.message : t("materials.messages.gameAdaptationPreviewFailed"));
    }
  }

  async function revalidateGameAdaptation(blockId: string) {
    const adaptation = htmlGameAdaptations[blockId];
    const materialId = formRef.current.id;
    if (!materialId || !adaptation) return;
    try {
      const revalidation = await revalidateMaterialGameAdaptation(
        materialId,
        adaptation.sourceAssetId,
        adaptation.id,
      );
      setHtmlGameAdaptations((current) => ({ ...current, [blockId]: revalidation }));
      setGameAdaptationPreview(null);
      setAssetUploadMessage(t("materials.messages.gameAdaptationRevalidationStarted"));
      if (revalidation.status !== "READY_FOR_REVIEW") {
        void pollGameAdaptation(materialId, adaptation.sourceAssetId, blockId, revalidation.id);
      }
    } catch (caught) {
      setAssetUploadMessage(caught instanceof Error ? caught.message : t("materials.messages.gameAdaptationFailed"));
    }
  }

  async function applyGameAdaptation(blockId: string) {
    const adaptation = htmlGameAdaptations[blockId];
    const materialId = formRef.current.id;
    if (!materialId || !adaptation) return;
    try {
      const applied = await applyMaterialGameAdaptation(
        materialId,
        adaptation.sourceAssetId,
        adaptation.id,
      );
      setHtmlGameAdaptations((current) => ({ ...current, [blockId]: applied }));
      setGameAdaptationPreview(null);
      await reloadAdaptedMaterial(materialId);
      setAssetUploadMessage(t("materials.messages.gameAdaptationApplied"));
    } catch (caught) {
      setAssetUploadMessage(caught instanceof Error ? caught.message : t("materials.messages.gameAdaptationFailed"));
    }
  }

  async function rollbackGameAdaptation(blockId: string) {
    const adaptation = htmlGameAdaptations[blockId];
    const materialId = formRef.current.id;
    if (!materialId || !adaptation) return;
    try {
      const rolledBack = await rollbackMaterialGameAdaptation(
        materialId,
        adaptation.sourceAssetId,
        adaptation.id,
      );
      setHtmlGameAdaptations((current) => ({ ...current, [blockId]: rolledBack }));
      await reloadAdaptedMaterial(materialId);
      setAssetUploadMessage(t("materials.messages.gameAdaptationRolledBack"));
    } catch (caught) {
      setAssetUploadMessage(caught instanceof Error ? caught.message : t("materials.messages.gameAdaptationFailed"));
    }
  }

  async function reloadAdaptedMaterial(materialId: string) {
    const [material, assets] = await Promise.all([
      fetchMaterial(materialId),
      fetchMaterialAssets(materialId),
    ]);
    const nextForm = materialToForm(material);
    formRef.current = nextForm;
    setForm(nextForm);
    const fingerprint = materialFormFingerprint(nextForm);
    savedFormFingerprintRef.current = fingerprint;
    setSavedFormFingerprint(fingerprint);
    syncMaterialAssets(material, assets);
    refreshLibrary();
  }

  function requestPalette() {
    setPaletteOpen(true);
    window.requestAnimationFrame(() => {
      document.querySelector<HTMLButtonElement>("[data-material-palette-first='true']")?.focus();
    });
  }

  function backToLibrary() {
    if (isDirty && !window.confirm(t("materials.editor.unsavedConfirm"))) {
      return;
    }
    setDetailsOpen(false);
    setPaletteOpen(false);
    enrichmentPollTokensRef.current = {};
    adaptationPollTokensRef.current = {};
    setWorkspaceMode("library");
  }

  function archiveCurrentMaterial() {
    if (!form.id) {
      return;
    }
    onArchive(form.id);
    setDetailsOpen(false);
    setPaletteOpen(false);
    setWorkspaceMode("library");
  }

  useEffect(() => {
    if (workspaceMode === "library" || !isDirty) {
      return undefined;
    }
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [isDirty, workspaceMode]);

  useEffect(() => {
    if (workspaceMode === "library") {
      return undefined;
    }
    const frame = window.requestAnimationFrame(() => {
      authorShellRef.current?.scrollIntoView?.({ block: "start" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [workspaceMode]);

  useEffect(() => {
    if (workspaceMode === "library") {
      return undefined;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setDetailsOpen(false);
        setPaletteOpen(false);
        return;
      }
      if (event.key.toLowerCase() === "s" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        void saveCurrentMaterial();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [canSave, disabled, form, workspaceMode]);

  if (!profile) {
    return (
      <section className="rounded-[1.25rem] border border-border bg-white/80 p-4">
        <MaterialLibraryHeader />
        <MaterialAccessMessage message={t("materials.loginRequired")} />
      </section>
    );
  }

  if (canManage && worksheetImportOpen) {
    return <WorksheetImportWorkspace
      disabled={disabled}
      onClose={() => setWorksheetImportOpen(false)}
      onMaterialized={(materialId) => {
        setWorksheetImportOpen(false);
        void fetchMaterial(materialId).then((material) => {
          selectMaterial(material);
          refreshLibrary();
        });
      }}
    />;
  }

  return (
    <section
      className="playsay-material-author-shell rounded-[1.25rem] border border-border bg-white/80"
      data-workspace-mode={workspaceMode}
      ref={authorShellRef}
    >
      <MaterialPlayPreviewDialog
        material={materialPreviewFromForm(form)}
        onClose={() => setPlayPreviewOpen(false)}
        open={playPreviewOpen && Boolean(form.title.trim())}
      />
      {gameAdaptationPreview ? (
        <GameAdaptationReviewDialog
          html={gameAdaptationPreview.html}
          mechanicsValidation={gameAdaptationPreview.mechanicsValidation}
          onApply={() => void applyGameAdaptation(gameAdaptationPreview.blockId)}
          onClose={() => setGameAdaptationPreview(null)}
          report={gameAdaptationPreview.report}
          validationReport={gameAdaptationPreview.validationReport}
        />
      ) : null}
      {!canManage ? (
        <div className="p-4">
          <MaterialLibraryHeader />
          <MaterialAccessMessage message={t("materials.studentAvailability")} />
        </div>
      ) : workspaceMode === "library" ? (
        <div className="p-4">
          <MaterialLibraryHeader
            disabled={disabled}
            loading={loading}
            onRefresh={refreshLibrary}
            withBorder
          />
          <div className="playsay-material-library-workspace" data-catalog-enabled={teacherMaterialCatalogEnabled()}>
            {worksheetFailed && <p role="alert">{t("mcp.worksheetFailed")}</p>}
            {teacherMaterialCatalogEnabled() ? <div className="min-w-0">
              <Button type="button" variant="outline" disabled={disabled} onClick={resetForm}>{t("materials.library.new")}</Button>
              <TeacherMaterialCatalog refreshRevision={catalogRevision} key={profile.subject} admin={profile.roles.includes("ADMIN")} disabled={disabled} onAuthor={selectMaterial}/>
              {profile.roles.includes("ADMIN") && <CatalogCollectionPanel onChange={refreshLibrary}/>}
            </div> : <MaterialLibraryList activeMaterialId={form.id} disabled={disabled} materials={materials} onCreateNew={resetForm} onSelectMaterial={selectMaterial}/>}
            <div className="grid content-start gap-3">
              <MaterialDraftPanel
                canGenerateDraft={canGenerateDraft}
                canGenerateUrlDraft={canGenerateUrlDraft}
                disabled={disabled}
                draftImage={draftImage}
                draftImageMessage={draftImageMessage}
                draftPrompt={draftPrompt}
                draftUrl={draftUrl}
                draftUrlGuidance={draftUrlGuidance}
                onDraftFromUrl={() => void generateDraftFromUrl()}
                onCreateBlank={resetForm}
                onDraftImageChange={(file) => void handleDraftImageChange(file)}
                onGenerateDraft={() => void generateDraft()}
                onOpenWorksheetImport={() => setWorksheetImportOpen(true)}
                onDocumentUpload={documentMaterialsEnabled() ? (file) => void uploadDocumentMaterial(file) : undefined}
                onRemoveDraftImage={() => setDraftImage(null)}
                onUpdateDraftPrompt={setDraftPrompt}
                onUpdateDraftUrl={(value) => {
                  setDraftUrl(value);
                  setDraftUrlGuidance(null);
                }}
              />
              <MaterialLessonLinkPanel
                disabled={disabled}
                formMaterialId={form.id}
                lessonOptions={lessonOptions}
                onLinkSelectedLesson={linkSelectedLesson}
                onSelectLessonKey={setSelectedLessonKey}
                onUnlinkSelectedLesson={() => {
                  const option = lessonOptions.find((item) => item.key === selectedLessonKey);
                  if (option) {
                    onLinkLesson(option.courseId, option.lesson, null);
                  }
                }}
                selectedLessonKey={selectedLessonKey}
              />
            </div>
          </div>
        </div>
      ) : (
        <div className="playsay-material-focused-editor">
          <MaterialEditorHeader
            canGenerateImages={canGenerateImages}
            canSave={canSave}
            disabled={disabled}
            dirty={isDirty}
            hasMaterial={Boolean(form.id)}
            mode={workspaceMode}
            onArchive={archiveCurrentMaterial}
            onBack={backToLibrary}
            onDuplicate={duplicateCurrentMaterial}
            onGenerateImages={() => void generateCurrentImages()}
            onOpenDetails={() => setDetailsOpen(true)}
            onPlay={() => setPlayPreviewOpen(true)}
            onSave={() => void saveCurrentMaterial()}
            onToggleMode={() => setWorkspaceMode((current) => current === "edit" ? "preview" : "edit")}
            onUpdateTitle={(value) => updateForm("title", value)}
            pendingImageTargetsCount={pendingImageTargetsCount}
            title={form.title}
            workspaceNavigation={workspaceNavigation}
          />

          {workspaceMode === "preview" ? (
            <div className="playsay-material-preview-workspace">
              <MaterialReaderPreview
                form={form}
                imageGenerationProgress={imageGenerationProgress}
                message={assetUploadMessage ?? message}
                onVideoMetadataEdit={disabled ? undefined : (blockId) => {
                  setVideoMetadataBlockId(blockId);
                  setActiveBlockId(blockId);
                  setWorkspaceMode("edit");
                }}
                onBlockPatch={updateMaterialBlock}
                onBlockPatchCommit={(blockId, patch) => void persistMaterialBlockPatch(blockId, patch)}
                onUpdateAssetTags={updatePreviewAssetTags}
              />
            </div>
          ) : (
            <div className="playsay-material-editor-workspace">
              <MaterialBlockPalette
                disabled={disabled}
                mobileOpen={paletteOpen}
                onAddBlock={addBlock}
                onClose={() => setPaletteOpen(false)}
              />
              <div className="grid min-w-0 gap-4">
                <MaterialEditorForm
                  activeBlockId={activeBlockId}
                  initialExpandedBlockId={videoMetadataBlockId}
                  assetLibrary={assetLibrary}
                  canSuggestAcceptedAnswers={Boolean(form.id)}
                  disabled={disabled}
                  form={form}
                  imageGenerationProgress={imageGenerationProgress}
                  message={assetUploadMessage ?? message}
                  htmlGameEnrichments={htmlGameEnrichments}
                  htmlGameAdaptations={htmlGameAdaptations}
                  onActivateBlock={setActiveBlockId}
                  onMoveBlock={moveBlock}
                  onRegenerateHtmlGameIcon={(blockId) => void regenerateHtmlGameIcon(blockId)}
                  onApplyGameAdaptation={(blockId) => void applyGameAdaptation(blockId)}
                  onPreviewGameAdaptation={(blockId) => void previewGameAdaptation(blockId)}
                  onRequestGameAdaptation={(blockId) => void requestGameAdaptation(blockId)}
                  onRevalidateGameAdaptation={(blockId) => void revalidateGameAdaptation(blockId)}
                  onRollbackGameAdaptation={(blockId) => void rollbackGameAdaptation(blockId)}
                  onRemoveBlock={removeBlock}
                  onResolveExternalActivity={(blockId, resolution) => persistResolvedExternalActivity(blockId, resolution)}
                  onRequestPalette={requestPalette}
                  onSuggestAcceptedAnswers={(blockId, itemIds) => void suggestAcceptedAnswers(blockId, itemIds)}
                  onUpdateBlock={updateBlock}
                  onUploadBlockAsset={(blockId, kind, file) => uploadBlockAsset(blockId, kind, file)}
                />
              </div>
            </div>
          )}

          <MaterialDetailsDrawer
            disabled={disabled}
            form={form}
            onClose={() => setDetailsOpen(false)}
            onUpdateForm={updateForm}
            open={detailsOpen}
          />
        </div>
      )}
    </section>
  );
}

function normalizeGameTitleSource(value: string | null | undefined): MaterialEditorBlock["gameTitleSource"] {
  return value === "FILE" || value === "HTML" || value === "AI" || value === "USER" ? value : undefined;
}

function normalizeGameSyncCompatibility(value: unknown): MaterialEditorBlock["gameSyncCompatibility"] {
  return value === "SDK_V1" ||
    value === "LEGACY_PREDICTIVE" ||
    value === "LEGACY_MIRROR" ||
    value === "UNSUPPORTED"
    ? value
    : undefined;
}

function materialFormFingerprint(form: MaterialFormState): string {
  return JSON.stringify(materialFormToInput(form));
}
