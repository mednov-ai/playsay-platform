import { useEffect, useState, type FormEvent } from "react";
import { Button } from "../../../components/ui/button";
import {
  getCatalogEnrichmentBudget,
  updateCatalogEnrichmentBudget,
  type CatalogBudgetLimits,
  type CatalogBudgetUsage,
  type CatalogBudgetView,
} from "../../../shared/api/materialCatalog";
import { useAppTranslation } from "../../../shared/i18n";

const limitKeys = [
  "callsPerHour",
  "callsPerDay",
  "usdPerDay",
  "usdPerMonth",
] as const;
type LimitKey = (typeof limitKeys)[number];
type Draft = Record<LimitKey, string>;

function draftOf(limits: CatalogBudgetLimits): Draft {
  return {
    callsPerHour: String(limits.callsPerHour),
    callsPerDay: String(limits.callsPerDay),
    usdPerDay: String(limits.usdPerDay),
    usdPerMonth: String(limits.usdPerMonth),
  };
}

/** Administrator view of external classification spending and the working limits under the environment ceilings. */
export function CatalogBudgetPanel() {
  const { t, i18n } = useAppTranslation();
  const [view, setView] = useState<CatalogBudgetView | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [state, setState] = useState<
    "loading" | "idle" | "saving" | "saved" | "invalid" | "failed"
  >("loading");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void getCatalogEnrichmentBudget(controller.signal)
      .then((loaded) => {
        if (controller.signal.aborted) return;
        setView(loaded);
        setDraft(draftOf(loaded.limits));
        setState("idle");
      })
      .catch(() => {
        if (!controller.signal.aborted) setState("failed");
      });
    return () => controller.abort();
  }, [reload]);

  const usd = new Intl.NumberFormat(i18n.language, {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 4,
  });
  const number = new Intl.NumberFormat(i18n.language);

  if (!view || !draft) {
    return state === "failed" ? (
      <p role="alert">
        {t("catalog.budget.failed")}{" "}
        <button
          type="button"
          className="catalog-link"
          onClick={() => setReload((n) => n + 1)}
        >
          {t("games.retry")}
        </button>
      </p>
    ) : (
      <p role="status">{t("games.loading")}</p>
    );
  }

  function parse(): CatalogBudgetLimits | null {
    if (!draft || !view) return null;
    const calls = (key: "callsPerHour" | "callsPerDay") => {
      const value = Number(draft[key]);
      return Number.isInteger(value) &&
        value >= 0 &&
        value <= view.ceilings[key]
        ? value
        : null;
    };
    const dollars = (key: "usdPerDay" | "usdPerMonth") => {
      const value = Number(draft[key].replace(",", "."));
      return draft[key].trim() !== "" &&
        Number.isFinite(value) &&
        value >= 0 &&
        value <= view.ceilings[key]
        ? Math.round(value * 10_000) / 10_000
        : null;
    };
    const next = {
      callsPerHour: calls("callsPerHour"),
      callsPerDay: calls("callsPerDay"),
      usdPerDay: dollars("usdPerDay"),
      usdPerMonth: dollars("usdPerMonth"),
    };
    return Object.values(next).some((value) => value === null)
      ? null
      : (next as CatalogBudgetLimits);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (state === "saving") return;
    const limits = parse();
    if (!limits) {
      setState("invalid");
      return;
    }
    setState("saving");
    try {
      const saved = await updateCatalogEnrichmentBudget(limits);
      setView(saved);
      setDraft(draftOf(saved.limits));
      setState("saved");
    } catch {
      setState("failed");
    }
  }

  const row = (key: "hour" | "day" | "month", usage: CatalogBudgetUsage) => (
    <tr key={key}>
      <th scope="row">{t(`catalog.budget.period.${key}`)}</th>
      <td>{number.format(usage.calls)}</td>
      <td>{number.format(usage.inputTokens)}</td>
      <td>{number.format(usage.outputTokens)}</td>
      <td>{view.priced ? usd.format(usage.usd) : "—"}</td>
    </tr>
  );

  return (
    <div className="catalog-budget">
      <p
        className={
          view.externalEnabled
            ? "catalog-budget-status"
            : "catalog-budget-status is-off"
        }
      >
        {t(
          view.externalEnabled
            ? "catalog.budget.enabled"
            : "catalog.budget.disabled",
        )}
      </p>
      <div
        className="catalog-budget-table"
        role="region"
        aria-label={t("catalog.budget.usage")}
        tabIndex={0}
      >
        <table className="catalog-admin-table">
          <caption>{t("catalog.budget.usage")}</caption>
          <thead>
            <tr>
              <th scope="col">{t("catalog.budget.periodLabel")}</th>
              <th scope="col">{t("catalog.budget.calls")}</th>
              <th scope="col">{t("catalog.budget.inputTokens")}</th>
              <th scope="col">{t("catalog.budget.outputTokens")}</th>
              <th scope="col">{t("catalog.budget.cost")}</th>
            </tr>
          </thead>
          <tbody>
            {row("hour", view.hour)}
            {row("day", view.day)}
            {row("month", view.month)}
          </tbody>
        </table>
      </div>
      <p className="catalog-hint">
        {view.priced
          ? t("catalog.budget.prices", {
              input: usd.format(view.inputUsdPerMillion),
              output: usd.format(view.outputUsdPerMillion),
            })
          : t("catalog.budget.unpriced")}
      </p>
      <form className="catalog-budget-form" onSubmit={save} noValidate>
        {limitKeys.map((key) => {
          const money = key.startsWith("usd");
          const ceiling = view.ceilings[key];
          return (
            <div key={key} className="catalog-budget-field">
              <label htmlFor={`catalog-budget-${key}`}>
                {t(`catalog.budget.limit.${key}`)}
              </label>
              <input
                id={`catalog-budget-${key}`}
                type="number"
                inputMode={money ? "decimal" : "numeric"}
                min={0}
                max={ceiling}
                step={money ? "0.01" : "1"}
                value={draft[key]}
                onChange={(event) => {
                  setDraft({ ...draft, [key]: event.target.value });
                  if (state !== "saving") setState("idle");
                }}
                aria-describedby={`catalog-budget-ceiling-${key}`}
              />
              <small id={`catalog-budget-ceiling-${key}`}>
                {t("catalog.budget.ceiling", {
                  value: money ? usd.format(ceiling) : number.format(ceiling),
                })}
              </small>
            </div>
          );
        })}
        <div className="catalog-budget-actions">
          <Button type="submit" disabled={state === "saving"}>
            {t("catalog.budget.save")}
          </Button>
          <span role="status" aria-live="polite">
            {state === "saved" && t("catalog.budget.saved")}
            {state === "invalid" && t("catalog.budget.invalid")}
            {state === "failed" && t("catalog.budget.saveFailed")}
          </span>
        </div>
      </form>
      <p className="catalog-hint">{t("catalog.budget.hint")}</p>
    </div>
  );
}
