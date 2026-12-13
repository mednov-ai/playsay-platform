import type {
  CatalogAssignmentRequest,
  CatalogBudgetLimits,
  CatalogBudgetView,
  CatalogBulkEdit,
  CatalogBulkResult,
  CatalogInventory,
  CatalogSearchMiss,
  CatalogTitleDecision,
  CatalogVocabularyCandidate,
  CatalogVocabularyDecision,
  CatalogVocabularyEntry,
  CatalogEnrichmentEdit,
  CatalogEnrichmentValue,
  CatalogFileDecision,
  CatalogFileOutcome,
  CatalogPresentationRequest,
  CatalogPresentationRestoreRequest,
  MaterialCatalogPage,
} from "../../generated/playsay-api";
import { authConfig, getCredentialGeneration } from "./auth";
import { apiErrorFromResponse, apiFetch } from "./errors";
import { apiJson, assertAuthorizedResponse, authorizedOptions } from "./http";
import type { LessonMaterial, LessonMaterialAsset, ScheduledLesson } from "./types";

export type CatalogMode = "SEARCH" | "RECENT" | "RECOMMENDATIONS" | "FAVOURITES" | "PLAN" | "PREVIOUS" | "REVIEW" | "SHELF" | "UNSORTED";

/** Storefront departments in shelf order. */
export const catalogPurposes = ["grammar", "vocabulary", "reading", "listening", "speaking", "writing"] as const;
export type CatalogPurpose = (typeof catalogPurposes)[number];
export type {
  MaterialCatalogItem as CatalogItem,
  MaterialCatalogCopy as CatalogCopy,
  CatalogVocabularyCandidate,
  CatalogVocabularyEntry,
  CatalogInventory,
  CatalogSearchMiss,
  CatalogBudgetLimits,
  CatalogBudgetUsage,
  CatalogBudgetView,
  MaterialCatalogValue as CatalogValue,
} from "../../generated/playsay-api";
export type CatalogAnnotation = CatalogEnrichmentValue;
export type CatalogPage = MaterialCatalogPage;
export type CatalogContext = { lessonId?: string; participantSubject?: string };

export function catalogParameters(values: Record<string, string | number | boolean | null | undefined>) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== null && value !== undefined && value !== "") params.set(key, String(value));
  }
  return params.toString();
}

export function fetchCatalog(params: string, signal: AbortSignal) {
  return apiJson<MaterialCatalogPage>(
    `/api/material-catalog?${params}`,
    { method: "GET", signal, cache: "no-store" },
    authConfig,
  );
}

export function fetchCatalogPreview(id: string, context: CatalogContext, signal: AbortSignal) {
  return apiJson<LessonMaterial>(
    `/api/material-catalog/${encodeURIComponent(id)}/preview?${catalogParameters(context)}`,
    { method: "GET", signal, cache: "no-store" },
    authConfig,
  );
}

export async function fetchCatalogAssetBlob(
  id: string,
  assetId: string,
  context: CatalogContext,
  signal: AbortSignal,
  display: boolean,
) {
  const options = await authorizedOptions(authConfig);
  const generation = getCredentialGeneration();
  const url = `/api/material-catalog/${encodeURIComponent(id)}/assets/${encodeURIComponent(assetId)}/content?${catalogParameters({ ...context, display })}`;
  const response = await apiFetch(url, { ...options, signal, cache: "no-store" });
  assertAuthorizedResponse(response, options, generation);
  if (!response.ok) throw await apiErrorFromResponse(response, "");
  const blob = await response.blob();
  assertAuthorizedResponse(response, options, generation);
  return blob;
}

export async function fetchCatalogThumbnail(
  id: string,
  assetId: string,
  context: CatalogContext,
  signal: AbortSignal,
) {
  return URL.createObjectURL(await fetchCatalogAssetBlob(id, assetId, context, signal, false));
}

export function catalogAssetLoader(context: CatalogContext, signal: AbortSignal) {
  return {
    list: (id: string) =>
      apiJson<LessonMaterialAsset[]>(
        `/api/material-catalog/${encodeURIComponent(id)}/assets?${catalogParameters(context)}`,
        { method: "GET", signal, cache: "no-store" },
        authConfig,
      ),
    objectUrl: async (id: string, assetId: string) =>
      URL.createObjectURL(await fetchCatalogAssetBlob(id, assetId, context, signal, true)),
    text: async (id: string, assetId: string) =>
      (await fetchCatalogAssetBlob(id, assetId, context, signal, true)).text(),
  };
}

export function setCatalogFavourite(id: string, marked: boolean) {
  return apiJson<void>(
    `/api/material-catalog/${encodeURIComponent(id)}/favourite`,
    { method: marked ? "PUT" : "DELETE" },
    authConfig,
    204,
  );
}

export function presentCatalogMaterial(lessonId: string, input: CatalogPresentationRequest) {
  return apiJson<ScheduledLesson>(
    `/api/lessons/${encodeURIComponent(lessonId)}/catalog-presentation`,
    { method: "POST", body: JSON.stringify(input) },
    authConfig,
  );
}

/** Returns the target to its previous material; 409 means the target changed in the meantime. */
export function restoreCatalogPresentation(lessonId: string, commandId: string, input: CatalogPresentationRestoreRequest) {
  return apiJson<ScheduledLesson>(
    `/api/lessons/${encodeURIComponent(lessonId)}/catalog-presentation/${encodeURIComponent(commandId)}/restore`,
    { method: "POST", body: JSON.stringify(input) },
    authConfig,
  );
}

export function assignCatalogMaterial(lessonId: string, input: CatalogAssignmentRequest) {
  return apiJson<ScheduledLesson>(
    `/api/lessons/${encodeURIComponent(lessonId)}/catalog-assignment`,
    { method: "POST", body: JSON.stringify(input) },
    authConfig,
  );
}

export function confirmCatalogTeachingAsset(materialId: string, assetId: string, expectedSha256: string) {
  return apiJson<void>(
    `${enrichmentUrl(materialId)}/clean-image/${encodeURIComponent(assetId)}`,
    { method: "PUT", body: JSON.stringify({ expectedSha256 }) },
    authConfig,
    204,
  );
}

/** Decides up to 12 displayed pictures; every file gets its own outcome. */
export function decideCatalogFiles(files: CatalogFileDecision[]) {
  return apiJson<CatalogFileOutcome[]>(
    "/api/library/catalog-enrichment/files",
    { method: "POST", body: JSON.stringify({ files }) },
    authConfig,
  );
}

export function restoreExcludedCatalogImage(materialId: string, assetId: string) {
  return apiJson<void>(
    `${enrichmentUrl(materialId)}/excluded-image/${encodeURIComponent(assetId)}`,
    { method: "DELETE" },
    authConfig,
    204,
  );
}

export function setCatalogPurpose(materialId: string, purpose: CatalogPurpose) {
  return apiJson<void>(
    `${enrichmentUrl(materialId)}/purpose`,
    { method: "PUT", body: JSON.stringify({ purpose }) },
    authConfig,
    204,
  );
}

function enrichmentUrl(materialId: string) {
  return `/api/materials/${encodeURIComponent(materialId)}/catalog-enrichment`;
}

export function getCatalogAnnotations(materialId: string, signal: AbortSignal) {
  return apiJson<CatalogAnnotation[]>(
    enrichmentUrl(materialId),
    { method: "GET", signal, cache: "no-store" },
    authConfig,
  );
}

export function getCatalogConcepts(signal: AbortSignal) {
  return apiJson<Record<string, string[]>>("/api/library/catalog-concepts", { method: "GET", signal }, authConfig);
}

export function editCatalogAnnotation(
  materialId: string,
  annotation: CatalogAnnotation,
  reject: boolean,
  replacementConcept?: string,
) {
  const { pageId, field, concept, labelEn, labelRu, evidence, evidencePageId } = annotation;
  const edit: CatalogEnrichmentEdit = {
    pageId,
    field,
    concept,
    labelEn,
    labelRu,
    evidence,
    evidencePageId,
    reject,
    expectedRevision: annotation.revision,
    replacementConcept,
  };
  return apiJson<CatalogEnrichmentValue[]>(
    enrichmentUrl(materialId),
    { method: "PUT", body: JSON.stringify(edit) },
    authConfig,
  );
}

/** Confirms all current automatic values; the revisions must be exactly the ones the teacher saw. */
export function confirmCatalogAnnotations(materialId: string, revisions: string[]) {
  return apiJson<CatalogEnrichmentValue[]>(
    `${enrichmentUrl(materialId)}/confirm`,
    { method: "POST", body: JSON.stringify({ revisions }) },
    authConfig,
  );
}

export function decideCatalogTitle(materialId: string, decision: CatalogTitleDecision) {
  return apiJson<{ title: string }>(
    `/api/materials/${encodeURIComponent(materialId)}/catalog-title`,
    { method: "PUT", body: JSON.stringify(decision) },
    authConfig,
  );
}

export function bulkEditCatalog(edit: CatalogBulkEdit) {
  return apiJson<CatalogBulkResult>(
    "/api/library/catalog-enrichment/bulk",
    { method: "POST", body: JSON.stringify(edit) },
    authConfig,
  );
}

/** Saves a lesson material, or one page of it, as a new private study material. */
export function saveCatalogStudyCopy(materialId: string, pageId?: string) {
  return apiJson<LessonMaterial>(
    `/api/materials/${encodeURIComponent(materialId)}/study-copy`,
    { method: "POST", body: JSON.stringify({ pageId: pageId ?? null }) },
    authConfig,
    201,
  );
}

/** Reports that a search's results were left unopened; failures are ignored on purpose. */
export function sendCatalogSearchFeedback(query: string, entryPoint: string) {
  return apiJson<void>(
    "/api/material-catalog/search-feedback",
    { method: "POST", body: JSON.stringify({ query, entryPoint }), keepalive: true },
    authConfig,
    204,
  ).catch(() => undefined);
}

export function getCatalogVocabulary(signal: AbortSignal) {
  return apiJson<CatalogVocabularyEntry[]>("/api/library/catalog-vocabulary", { method: "GET", signal }, authConfig);
}

export function getCatalogVocabularyCandidates(signal: AbortSignal) {
  return apiJson<CatalogVocabularyCandidate[]>(
    "/api/admin/catalog-vocabulary/candidates",
    { method: "GET", signal, cache: "no-store" },
    authConfig,
  );
}

export function decideCatalogVocabularyCandidate(decision: CatalogVocabularyDecision) {
  return apiJson<CatalogVocabularyEntry | null>(
    "/api/admin/catalog-vocabulary/candidates/decision",
    { method: "POST", body: JSON.stringify(decision) },
    authConfig,
  );
}

export function getCatalogInventory(signal: AbortSignal) {
  return apiJson<CatalogInventory>("/api/admin/catalog-inventory", { method: "GET", signal, cache: "no-store" }, authConfig);
}

export function getCatalogEnrichmentBudget(signal: AbortSignal) {
  return apiJson<CatalogBudgetView>(
    "/api/admin/catalog-enrichment/budget",
    { method: "GET", signal, cache: "no-store" },
    authConfig,
  );
}

export function updateCatalogEnrichmentBudget(limits: CatalogBudgetLimits) {
  return apiJson<CatalogBudgetView>(
    "/api/admin/catalog-enrichment/budget",
    { method: "PUT", body: JSON.stringify(limits), cache: "no-store" },
    authConfig,
  );
}

export function getCatalogSearchMisses(signal: AbortSignal) {
  return apiJson<CatalogSearchMiss[]>(
    "/api/admin/catalog-search-misses",
    { method: "GET", signal, cache: "no-store" },
    authConfig,
  );
}
