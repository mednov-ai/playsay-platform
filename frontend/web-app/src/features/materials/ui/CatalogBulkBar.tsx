import { useEffect, useState } from "react";
import { Button } from "../../../components/ui/button";
import {
  bulkEditCatalog,
  getCatalogVocabulary,
  type CatalogVocabularyEntry,
} from "../../../shared/api/materialCatalog";
import { useAppTranslation } from "../../../shared/i18n";

const fields = ["TOPIC", "SKILL", "ACTIVITY", "GRAMMAR"] as const;
const operations = ["ADD", "REPLACE", "REMOVE"] as const;
type Operation = (typeof operations)[number];

/**
 * Applies one vocabulary value to the selected materials. The server runs the whole request as one transaction and
 * reports which materials changed, were already correct, or could not be edited.
 */
export function CatalogBulkBar({
  selected,
  onClear,
  onDone,
}: {
  selected: string[];
  onClear: () => void;
  onDone: () => void;
}) {
  const { t, i18n } = useAppTranslation();
  const [vocabulary, setVocabulary] = useState<CatalogVocabularyEntry[] | null>(null);
  const [field, setField] = useState<(typeof fields)[number]>("TOPIC");
  const [operation, setOperation] = useState<Operation>("ADD");
  const [concept, setConcept] = useState("");
  const [replacement, setReplacement] = useState("");
  const [state, setState] = useState<"idle" | "saving" | "failed">("idle");
  const [result, setResult] = useState<{ changed: number; unchanged: number; skipped: number } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void getCatalogVocabulary(controller.signal)
      .then((entries) => {
        if (!controller.signal.aborted) setVocabulary(entries);
      })
      .catch(() => {
        if (!controller.signal.aborted) setState("failed");
      });
    return () => controller.abort();
  }, []);

  const options = (vocabulary ?? [])
    .filter((entry) => entry.field === field)
    .map((entry) => ({ value: entry.concept, label: i18n.language?.startsWith("ru") ? entry.labelRu : entry.labelEn }))
    .sort((a, b) => a.label.localeCompare(b.label, i18n.language));
  const ready =
    selected.length > 0 &&
    selected.length <= 100 &&
    Boolean(concept) &&
    (operation !== "REPLACE" || (Boolean(replacement) && replacement !== concept));

  async function apply() {
    if (!ready || state === "saving") return;
    setState("saving");
    setResult(null);
    try {
      const response = await bulkEditCatalog({
        materialIds: selected,
        field,
        operation,
        concept,
        replacementConcept: operation === "REPLACE" ? replacement : null,
      });
      setResult({ changed: response.changed.length, unchanged: response.unchanged.length, skipped: response.skipped.length });
      setState("idle");
      onDone();
    } catch {
      setState("failed");
    }
  }

  return (
    <form
      className="catalog-bulk"
      aria-label={t("catalog.bulk.title")}
      onSubmit={(event) => {
        event.preventDefault();
        void apply();
      }}
    >
      <p role="status">{t("catalog.bulk.selected", { count: selected.length })}</p>
      <label>
        <span>{t("catalog.bulk.operation")}</span>
        <select value={operation} onChange={(event) => setOperation(event.target.value as Operation)}>
          {operations.map((value) => (
            <option key={value} value={value}>
              {t(`catalog.bulk.op.${value}`)}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span>{t("catalog.bulk.field")}</span>
        <select
          value={field}
          onChange={(event) => {
            setField(event.target.value as (typeof fields)[number]);
            setConcept("");
            setReplacement("");
          }}
        >
          {fields.map((value) => (
            <option key={value} value={value}>
              {t(`catalog.field.${value}`)}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span>{t("catalog.bulk.value")}</span>
        <select value={concept} required onChange={(event) => setConcept(event.target.value)}>
          <option value="">{t("catalog.bulk.choose")}</option>
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
      {operation === "REPLACE" && (
        <label>
          <span>{t("catalog.bulk.replacement")}</span>
          <select value={replacement} required onChange={(event) => setReplacement(event.target.value)}>
            <option value="">{t("catalog.bulk.choose")}</option>
            {options
              .filter((option) => option.value !== concept)
              .map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
          </select>
        </label>
      )}
      <div className="catalog-actions">
        <Button type="submit" disabled={!ready || state === "saving"}>
          {t("catalog.bulk.apply", { count: selected.length })}
        </Button>
        <Button type="button" variant="outline" onClick={onClear}>
          {t("catalog.bulk.cancel")}
        </Button>
      </div>
      {selected.length > 100 && <p role="alert">{t("catalog.bulk.tooMany")}</p>}
      {state === "failed" && <p role="alert">{t("catalog.bulk.failed")}</p>}
      {result && <p role="status">{t("catalog.bulk.result", result)}</p>}
    </form>
  );
}
