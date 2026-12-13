import { useEffect, useState } from "react";
import {
  confirmCatalogAnnotations,
  editCatalogAnnotation,
  getCatalogAnnotations,
  getCatalogConcepts,
  type CatalogAnnotation,
} from "../../../shared/api/materialCatalog";
import { useAppTranslation } from "../../../shared/i18n";
import { Button } from "../../../components/ui/button";

import type { LessonMaterial } from "../../../shared/api/types";
import { editorDocumentFromJson } from "../model/materialDocument";

export function CatalogMetadataEditor({ material, onChange }: { material: LessonMaterial; onChange: () => void }) {
  const materialId = material.id;
  const pages = editorDocumentFromJson(material.document).pages;
  const { t, i18n } = useAppTranslation();
  const [replacement, setReplacement] = useState("");
  const [concepts, setConcepts] = useState<Record<string, string[]>>({});
  const [items, setItems] = useState<CatalogAnnotation[] | null>(null);
  const [editing, setEditing] = useState<CatalogAnnotation | null>(null);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState(false);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setError(false);
    setItems(null);
    void Promise.all([getCatalogAnnotations(materialId, controller.signal), getCatalogConcepts(controller.signal)])
      .then(([data, allowed]) => {
        if (!controller.signal.aborted) {
          setItems(data);
          setConcepts(allowed);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(true);
      });
    return () => controller.abort();
  }, [materialId, retry]);

  async function save(reject: boolean) {
    if (!editing || saving) return;
    setSaving(true);
    setError(false);
    try {
      await editCatalogAnnotation(
        materialId,
        editing,
        reject,
        !reject && replacement !== editing.concept ? replacement : undefined,
      );
      setEditing(null);
      setRetry((value) => value + 1);
      onChange();
    } catch {
      setError(true);
    } finally {
      setSaving(false);
    }
  }
  const automatic = items?.filter((item) => item.source === "AI") ?? [];
  async function confirmAll() {
    if (saving || automatic.length === 0) return;
    setSaving(true);
    setError(false);
    try {
      setItems(await confirmCatalogAnnotations(materialId, automatic.map((item) => item.revision)));
      setEditing(null);
      onChange();
    } catch {
      // A conflict means the values changed after they were shown; the reload shows the current ones.
      setError(true);
    } finally {
      setSaving(false);
    }
  }
  return (
    <section className="catalog-metadata">
      <h3>{t("catalog.metadata")}</h3>
      {error && (
        <p role="alert">
          {t("catalog.error")}{" "}
          <button
            type="button"
            onClick={() => {
              setEditing(null);
              setRetry((n) => n + 1);
            }}
          >
            {t("games.retry")}
          </button>
        </p>
      )}
      {!error && !items && <p role="status">{t("games.loading")}</p>}
      {items?.length === 0 && <p>{t("catalog.noMetadata")}</p>}
      {automatic.length > 0 && !editing && (
        <div className="catalog-actions">
          <Button type="button" disabled={saving} onClick={() => void confirmAll()}>
            {t("catalog.confirmAll", { count: automatic.length })}
          </Button>
          <span className="catalog-hint">{t("catalog.confirmAllHint")}</span>
        </div>
      )}
      <div className="catalog-chips">
        {/* The department has its own one-press control in the preview. */}
        {items?.filter((item) => item.field !== "PURPOSE").map((item) => (
          <button
            type="button"
            key={[item.pageId, item.field, item.concept].join("/")}
            onClick={() => {
              setEditing(item);
              setReplacement(item.concept);
            }}
          >
            {t(`catalog.field.${item.field}`)} · {i18n.language.startsWith("ru") ? item.labelRu : item.labelEn} ·{" "}
            {t(`catalog.source.${item.source}`)}
          </button>
        ))}
      </div>
      {editing && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void save(false);
          }}
        >
          <p>
            {t(`catalog.field.${editing.field}`)} ·{" "}
            {editing.pageId
              ? t("catalog.taskScope", { id: pages.findIndex((p) => p.id === editing.pageId) + 1 })
              : t("catalog.materialScope")}
          </p>
          <label>
            {t("catalog.evidence")}
            <textarea
              name="evidence"
              maxLength={480}
              value={editing.evidence}
              onChange={(e) => setEditing({ ...editing, evidence: e.target.value })}
            />
          </label>
          <label>
            {t("catalog.evidencePage")}
            <select
              name="evidencePageId"
              value={editing.evidencePageId}
              onChange={(e) => setEditing({ ...editing, evidencePageId: e.target.value })}
            >
              <option value="">{t("catalog.materialScope")}</option>
              {pages.map((page, index) => (
                <option key={page.id} value={page.id}>
                  {t("catalog.page", { page: index + 1 })}
                  {page.title && " · " + page.title}
                </option>
              ))}
            </select>
          </label>
          {concepts[editing.field] && (
            <label>
              {t("catalog.concept")}
              <select
                name="concept"
                value={replacement}
                onChange={(e) => {
                  setReplacement(e.target.value);
                  setEditing({ ...editing, labelEn: e.target.value.replaceAll("-", " "), labelRu: "" });
                }}
              >
                {concepts[editing.field].map((code) => (
                  <option key={code} value={code}>
                    {code}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            {t("catalog.labelEn")}
            <input
              required
              name="labelEn"
              value={editing.labelEn}
              onChange={(event) =>
                setEditing({
                  ...editing,
                  labelEn: event.target.value,
                  ...(editing.field === "LEVEL" ? { labelRu: event.target.value } : {}),
                })
              }
            />
          </label>
          {editing.field !== "LEVEL" && (
            <label>
              {t("catalog.labelRu")}
              <input
                required
                name="labelRu"
                value={editing.labelRu}
                onChange={(event) => setEditing({ ...editing, labelRu: event.target.value })}
              />
            </label>
          )}
          <div className="catalog-actions">
            <Button disabled={saving} type="submit">
              {t("games.save")}
            </Button>
            <Button disabled={saving} type="button" variant="outline" onClick={() => void save(true)}>
              {t("catalog.reject")}
            </Button>
            <Button disabled={saving} type="button" variant="outline" onClick={() => setEditing(null)}>
              {t("whiteboard.cancel")}
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}
