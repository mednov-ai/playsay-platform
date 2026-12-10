import { useEffect, useState } from "react";
import { Button } from "../../../components/ui/button";
import {
  decideCatalogVocabularyCandidate,
  getCatalogInventory,
  getCatalogSearchMisses,
  getCatalogVocabulary,
  getCatalogVocabularyCandidates,
  type CatalogInventory,
  type CatalogSearchMiss,
  type CatalogVocabularyCandidate,
  type CatalogVocabularyEntry,
} from "../../../shared/api/materialCatalog";
import { useAppTranslation } from "../../../shared/i18n";
import { CatalogBudgetPanel } from "./CatalogBudgetPanel";

const fields = ["TOPIC", "SKILL", "ACTIVITY", "GRAMMAR"] as const;
type Loaded = {
  candidates: CatalogVocabularyCandidate[];
  vocabulary: CatalogVocabularyEntry[];
  inventory: CatalogInventory;
  misses: CatalogSearchMiss[];
};

/** Administrator view of the collection: vocabulary decisions, coverage counts and unanswered searches. */
export function CatalogCollectionAdmin({ onChange }: { onChange: () => void }) {
  const { t } = useAppTranslation();
  const [data, setData] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setFailed(false);
    void Promise.all([
      getCatalogVocabularyCandidates(controller.signal),
      getCatalogVocabulary(controller.signal),
      getCatalogInventory(controller.signal),
      getCatalogSearchMisses(controller.signal),
    ])
      .then(([candidates, vocabulary, inventory, misses]) => {
        if (!controller.signal.aborted) setData({ candidates, vocabulary, inventory, misses });
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [reload]);

  if (failed) {
    return (
      <p role="alert">
        {t("catalog.error")}{" "}
        <button type="button" className="catalog-link" onClick={() => setReload((n) => n + 1)}>
          {t("games.retry")}
        </button>
      </p>
    );
  }
  if (!data) return <p role="status">{t("games.loading")}</p>;
  const { inventory } = data;
  return (
    <div className="catalog-admin">
      <section aria-labelledby="catalog-admin-budget">
        <h4 id="catalog-admin-budget">{t("catalog.budget.title")}</h4>
        <CatalogBudgetPanel />
      </section>
      <section aria-labelledby="catalog-admin-candidates">
        <h4 id="catalog-admin-candidates">{t("catalog.admin.candidates")}</h4>
        {data.candidates.length === 0 ? (
          <p>{t("catalog.admin.noCandidates")}</p>
        ) : (
          <ul className="catalog-admin-list">
            {data.candidates.slice(0, 50).map((candidate) => (
              <CandidateRow
                key={[candidate.source, candidate.field, candidate.term].join("/")}
                candidate={candidate}
                vocabulary={data.vocabulary}
                onDone={() => {
                  setReload((n) => n + 1);
                  onChange();
                }}
              />
            ))}
          </ul>
        )}
      </section>
      <section aria-labelledby="catalog-admin-inventory">
        <h4 id="catalog-admin-inventory">{t("catalog.admin.inventory")}</h4>
        <dl className="catalog-admin-stats">
          <dt>{t("catalog.admin.materials")}</dt>
          <dd>{inventory.materials}</dd>
          {inventory.origins.map((origin) => (
            <div key={origin.code}>
              <dt>{t(`catalog.admin.origin.${origin.code}`)}</dt>
              <dd>{origin.count}</dd>
            </div>
          ))}
          <dt>{t("catalog.admin.uninformativeTitles")}</dt>
          <dd>{inventory.uninformativeTitles}</dd>
          <dt>{t("catalog.admin.imageRepeats")}</dt>
          <dd>{inventory.imageRepeatGroups}</dd>
          <dt>{t("catalog.admin.groupedCopies")}</dt>
          <dd>{inventory.groupedLessonCopies}</dd>
          <dt>{t("catalog.admin.unused", { days: inventory.unusedDays })}</dt>
          <dd>{inventory.unusedMaterials}</dd>
        </dl>
        <table className="catalog-admin-table">
          <caption>{t("catalog.admin.coverage")}</caption>
          <thead>
            <tr>
              <th scope="col">{t("catalog.admin.field")}</th>
              <th scope="col">{t("catalog.source.TEACHER")}</th>
              <th scope="col">{t("catalog.source.AI")}</th>
              <th scope="col">{t("catalog.admin.missing")}</th>
            </tr>
          </thead>
          <tbody>
            {inventory.coverage.map((row) => (
              <tr key={row.field}>
                <th scope="row">{t(`catalog.field.${row.field}`)}</th>
                <td>{row.confirmed}</td>
                <td>{row.automatic}</td>
                <td>{row.missing}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="catalog-hint">{t("catalog.admin.readOnly")}</p>
      </section>
      <section aria-labelledby="catalog-admin-misses">
        <h4 id="catalog-admin-misses">{t("catalog.admin.misses")}</h4>
        {data.misses.length === 0 ? (
          <p>{t("catalog.admin.noMisses")}</p>
        ) : (
          <ul className="catalog-admin-list">
            {data.misses.slice(0, 50).map((miss) => (
              <li key={[miss.term, miss.entryPoint, miss.kind].join("/")}>
                <strong>{miss.term}</strong>{" "}
                <span>
                  {t(`catalog.admin.missKind.${miss.kind}`)}, {t(`catalog.admin.entry.${miss.entryPoint}`)},{" "}
                  {t("catalog.admin.repeats", { count: miss.repeatCount })}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function CandidateRow({
  candidate,
  vocabulary,
  onDone,
}: {
  candidate: CatalogVocabularyCandidate;
  vocabulary: CatalogVocabularyEntry[];
  onDone: () => void;
}) {
  const { t, i18n } = useAppTranslation();
  const [field, setField] = useState(candidate.field ?? "TOPIC");
  const [target, setTarget] = useState("");
  const [labelRu, setLabelRu] = useState("");
  const [state, setState] = useState<"idle" | "saving" | "failed">("idle");
  const options = vocabulary
    .filter((entry) => entry.field === field)
    .map((entry) => ({ value: entry.concept, label: i18n.language?.startsWith("ru") ? entry.labelRu : entry.labelEn }));

  async function decide(action: "ACCEPT" | "MERGE" | "REJECT") {
    if (state === "saving") return;
    setState("saving");
    try {
      await decideCatalogVocabularyCandidate({
        source: candidate.source,
        field: candidate.field ?? null,
        term: candidate.term,
        action,
        targetField: field,
        targetConcept: action === "MERGE" ? target : null,
        labelEn: action === "ACCEPT" ? candidate.term : null,
        labelRu: action === "ACCEPT" ? labelRu.trim() || candidate.term : null,
      });
      onDone();
    } catch {
      setState("failed");
    }
  }

  return (
    <li className="catalog-admin-candidate">
      <p>
        <strong>{candidate.term}</strong>{" "}
        <span>
          {t(`catalog.admin.source.${candidate.source}`)}, {t("catalog.admin.repeats", { count: candidate.repeatCount })}
        </span>
      </p>
      <div className="catalog-bulk">
        {!candidate.field && (
          <label>
            <span>{t("catalog.admin.field")}</span>
            <select value={field} onChange={(event) => setField(event.target.value)}>
              {fields.map((value) => (
                <option key={value} value={value}>
                  {t(`catalog.field.${value}`)}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          <span>{t("catalog.admin.mergeInto")}</span>
          <select value={target} onChange={(event) => setTarget(event.target.value)}>
            <option value="">{t("catalog.bulk.choose")}</option>
            {options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>{t("catalog.admin.labelRu")}</span>
          <input value={labelRu} maxLength={120} onChange={(event) => setLabelRu(event.target.value)} />
        </label>
        <div className="catalog-actions">
          <Button type="button" variant="outline" disabled={!target || state === "saving"} onClick={() => void decide("MERGE")}>
            {t("catalog.admin.merge")}
          </Button>
          <Button type="button" variant="outline" disabled={state === "saving"} onClick={() => void decide("ACCEPT")}>
            {t("catalog.admin.accept")}
          </Button>
          <Button type="button" variant="outline" disabled={state === "saving"} onClick={() => void decide("REJECT")}>
            {t("catalog.admin.reject")}
          </Button>
        </div>
      </div>
      {state === "failed" && <p role="alert">{t("catalog.error")}</p>}
    </li>
  );
}
