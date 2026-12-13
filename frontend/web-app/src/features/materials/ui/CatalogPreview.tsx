import { useEffect, useRef, useState } from "react";
import { ArrowLeft } from "lucide-react";
import {
  catalogAssetLoader,
  fetchCatalogPreview,
  saveCatalogStudyCopy,
  type CatalogContext,
} from "../../../shared/api/materialCatalog";
import { fetchMaterial } from "../../../shared/api/materials";
import type { LessonMaterial } from "../../../shared/api/types";
import { useAppTranslation } from "../../../shared/i18n";
import { LessonChrome } from "../../classroom/model/lessonPagePickerHost";
import { MobileLessonBarHostsContext } from "../../classroom/model/mobileLessonBar";
import { LessonMaterialDocumentView } from "./LessonMaterialDocumentView";
import { CatalogSourceReview } from "./CatalogSourceReview";
import { CatalogMetadataEditor } from "./CatalogMetadataEditor";
import { CatalogPurposePicker } from "./CatalogStorefront";
import { Button } from "../../../components/ui/button";

export type CatalogSelection = {
  id: string;
  title: string;
  owned: boolean;
  readOnly?: boolean;
  pageId?: string;
  /** Current storefront department, when known. */
  purpose?: string;
};

export function CatalogPreview({
  selection,
  lessonId,
  participantSubject,
  admin,
  actionLabel,
  backLabel,
  disabled,
  onBack,
  onChoose,
  onAuthor,
  onChange,
}: CatalogContext & {
  selection: CatalogSelection;
  admin?: boolean;
  actionLabel?: string;
  /** Label of the return control; defaults to returning to the results list. */
  backLabel?: string;
  disabled?: boolean;
  onBack: () => void;
  onChoose?: (id: string) => void;
  onAuthor?: (material: LessonMaterial) => void;
  onChange: () => void;
}) {
  const { t } = useAppTranslation();
  const [material, setMaterial] = useState<LessonMaterial | null>(null);
  const [assetLoader, setAssetLoader] = useState<ReturnType<typeof catalogAssetLoader> | null>(null);
  const [error, setError] = useState(false);
  const [authorError, setAuthorError] = useState(false);
  const [openingAuthor, setOpeningAuthor] = useState(false);
  const [retry, setRetry] = useState(0);
  const [page, setPage] = useState(selection.pageId ?? null);
  const [metadata, setMetadata] = useState(false);
  const [purpose, setPurpose] = useState(selection.purpose);
  const [studyCopy, setStudyCopy] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    back.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    setMaterial(null);
    setAssetLoader(catalogAssetLoader({ lessonId, participantSubject }, controller.signal));
    setError(false);
    void fetchCatalogPreview(selection.id, { lessonId, participantSubject }, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setMaterial(value);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(true);
      });
    return () => controller.abort();
  }, [selection.id, lessonId, participantSubject, retry]);

  async function openAuthor() {
    if (!onAuthor || openingAuthor) return;
    setOpeningAuthor(true);
    setAuthorError(false);
    try {
      onAuthor(await fetchMaterial(selection.id));
    } catch {
      setAuthorError(true);
    } finally {
      setOpeningAuthor(false);
    }
  }

  async function saveStudy(pageId?: string) {
    if (studyCopy === "saving") return;
    setStudyCopy("saving");
    try {
      await saveCatalogStudyCopy(selection.id, pageId);
      setStudyCopy("saved");
      onChange();
    } catch {
      setStudyCopy("failed");
    }
  }
  const lessonMaterial = Boolean(material?.isLessonMaterial);

  return (
    <section
      aria-label={t("catalog.preview")}
      className="catalog-preview"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault();
          event.stopPropagation();
          onBack();
        }
      }}
    >
      <button type="button" className="catalog-back" ref={back} onClick={onBack}>
        <ArrowLeft aria-hidden="true" size={18} />
        {backLabel ?? t("catalog.back")}
      </button>
      <h3>{selection.title}</h3>
      {error ? (
        <p role="alert">
          {t("catalog.error")}{" "}
          <button type="button" onClick={() => setRetry((n) => n + 1)}>
            {t("games.retry")}
          </button>
        </p>
      ) : !material ? (
        <p role="status">{t("games.loading")}</p>
      ) : (
        <>
          <div className="catalog-actions">
            {onChoose && (
              <Button type="button" disabled={disabled} onClick={() => onChoose(material.id)}>
                {actionLabel}
              </Button>
            )}
            {onAuthor && (
              <Button type="button" variant="outline" disabled={openingAuthor} onClick={() => void openAuthor()}>
                {t("catalog.author")}
              </Button>
            )}
            {onAuthor && (selection.owned || admin) && (
              <Button
                type="button"
                variant="outline"
                aria-expanded={metadata}
                onClick={() => setMetadata((value) => !value)}
              >
                {t("catalog.metadata")}
              </Button>
            )}
          </div>
          {authorError && <p role="alert">{t("catalog.error")}</p>}
          {!lessonMaterial && onAuthor && (selection.owned || admin) && (
            <div className="catalog-preview-purpose">
              <span>{t("catalog.field.PURPOSE")}</span>
              <CatalogPurposePicker
                materialId={selection.id}
                title={selection.title}
                current={purpose}
                onSaved={(value) => {
                  setPurpose(value);
                  onChange();
                }}
              />
            </div>
          )}
          {lessonMaterial && onAuthor && (
            <div className="catalog-study-copy">
              <p>{t("catalog.studyCopyHint")}</p>
              <div className="catalog-actions">
                {page && (
                  <Button type="button" variant="outline" disabled={studyCopy === "saving"} onClick={() => void saveStudy(page)}>
                    {t("catalog.studyCopyPage")}
                  </Button>
                )}
                <Button type="button" variant="outline" disabled={studyCopy === "saving"} onClick={() => void saveStudy()}>
                  {t("catalog.studyCopyAll")}
                </Button>
              </div>
              {studyCopy === "saved" && <p role="status">{t("catalog.studyCopySaved")}</p>}
              {studyCopy === "failed" && <p role="alert">{t("catalog.error")}</p>}
            </div>
          )}
          {metadata && (
            <>
              <CatalogMetadataEditor material={material} onChange={onChange} />
              {assetLoader && <CatalogSourceReview material={material} loader={assetLoader} />}
            </>
          )}
          <LessonChrome.Provider value={false}>
            <MobileLessonBarHostsContext.Provider value={null}>
              <div className="playsay-material-reader catalog-reader">
                <LessonMaterialDocumentView
                  assetLoader={assetLoader ?? undefined}
                  material={material}
                  activePageId={page}
                  onActivePageIdChange={setPage}
                  canControlDocuments
                  canControlPages
                  showScoreBadge={false}
                />
              </div>
            </MobileLessonBarHostsContext.Provider>
          </LessonChrome.Provider>
        </>
      )}
    </section>
  );
}
