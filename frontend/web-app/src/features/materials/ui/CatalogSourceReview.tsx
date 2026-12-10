import { useEffect, useState } from "react";
import type { LessonMaterial } from "../../../shared/api/types";
import { catalogAssetLoader, confirmCatalogTeachingAsset } from "../../../shared/api/materialCatalog";
import { useAppTranslation } from "../../../shared/i18n";
import { Button } from "../../../components/ui/button";
import {
  editorDocumentFromJson,
  materialAssetIdFromUrl,
  type MaterialEditorBlock,
} from "../model/materialDocument";
import { defaultDocumentViewerState, DocumentMaterialViewer } from "./document/DocumentMaterialViewer";

type Candidate = { assetId: string; label: string; block: MaterialEditorBlock };

export function CatalogSourceReview({
  material,
  loader,
}: {
  material: LessonMaterial;
  loader: ReturnType<typeof catalogAssetLoader>;
}) {
  const { t } = useAppTranslation();
  const candidates = editorDocumentFromJson(material.document).pages.flatMap((page, index) =>
    page.blocks.flatMap((block) => {
      const image = block.type === "image" ? block.url : block.sourceAsset;
      const assetId =
        block.type === "document" && block.documentFormat === "PPTX"
          ? block.documentAssetId
          : materialAssetIdFromUrl(image);
      return assetId
        ? [
            {
              assetId,
              block,
              label: [t("catalog.page", { page: index + 1 }), block.title || page.title].join(" · "),
            },
          ]
        : [];
    }),
  );
  const [selected, setSelected] = useState("");
  const candidate = candidates.find((c) => c.assetId === selected);
  if (!candidates.length) return null;
  return (
    <details className="catalog-filters">
      <summary>{t("catalog.cleanSource")}</summary>
      <label>
        {t("catalog.sourceFile")}
        <select value={selected} onChange={(e) => setSelected(e.target.value)}>
          <option value="">{t("catalog.selectFile")}</option>
          {candidates.map((c) => (
            <option key={c.block.id} value={c.assetId}>
              {c.label}
            </option>
          ))}
        </select>
      </label>
      {candidate && (
        <ReviewFile key={candidate.assetId} materialId={material.id} candidate={candidate} loader={loader} />
      )}
    </details>
  );
}

function ReviewFile({
  candidate,
  materialId,
  loader,
}: {
  candidate: Candidate;
  materialId: string;
  loader: ReturnType<typeof catalogAssetLoader>;
}) {
  const { t } = useAppTranslation();
  const [file, setFile] = useState<{ url: string; hash: string } | null>(null);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [reviewed, setReviewed] = useState(false);
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState(false);
  const [state, setState] = useState(() => defaultDocumentViewerState(candidate.block));
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    let active = true;
    let url: string | undefined;
    setError(false);
    setReviewed(false);
    setFile(null);
    async function load() {
      const source = await loader.objectUrl(materialId, candidate.assetId);
      if (!active) {
        URL.revokeObjectURL(source);
        return;
      }
      url = source;
      const bytes = await (await fetch(source)).arrayBuffer();
      const digest = await crypto.subtle.digest("SHA-256", bytes);
      const hash = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
      if (active) setFile({ url: source, hash });
    }
    void load().catch(() => {
      if (active) setError(true);
    });
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [materialId, candidate.assetId, loader, retry]);
  async function confirm() {
    if (!file || !reviewed || pending) return;
    setPending(true);
    setError(false);
    try {
      await confirmCatalogTeachingAsset(materialId, candidate.assetId, file.hash);
      setSaved(true);
    } catch {
      setError(true);
      setReviewed(false);
    } finally {
      setPending(false);
    }
  }
  if (saved) return <p role="status">{t("catalog.cleanSaved")}</p>;
  return (
    <section className="catalog-source">
      {error && (
        <p role="alert">
          {t("catalog.error")}{" "}
          <button type="button" onClick={() => setRetry((n) => n + 1)}>
            {t("games.retry")}
          </button>
        </p>
      )}
      {file &&
        (candidate.block.type === "document" ? (
          <DocumentMaterialViewer
            block={candidate.block}
            expanded={expanded}
            onExpandedChange={setExpanded}
            state={state}
            onStateChange={setState}
            src={file.url}
          />
        ) : (
          <img src={file.url} alt={candidate.label} />
        ))}
      <label>
        <input
          type="checkbox"
          disabled={!file || pending || error}
          checked={reviewed}
          onChange={(e) => setReviewed(e.target.checked)}
        />{" "}
        {t("catalog.cleanCheck")}
      </label>
      <Button type="button" disabled={!reviewed || !file || pending || error} onClick={() => void confirm()}>
        {t("catalog.cleanConfirm")}
      </Button>
    </section>
  );
}
