import { useId, useState, type ReactNode } from "react";
import { Heart } from "lucide-react";
import {
  catalogPurposes,
  setCatalogPurpose,
  type CatalogItem,
  type CatalogPage,
  type CatalogPurpose,
  type CatalogValue,
} from "../../../shared/api/materialCatalog";
import { useAppTranslation } from "../../../shared/i18n";
import { CatalogThumbnail } from "./CatalogThumbnail";

export function catalogPurposeOf(item: Pick<CatalogItem, "values">) {
  return item.values.find((value) => value.field === "PURPOSE")?.concept as CatalogPurpose | undefined;
}

/** Department shelves with their counts; an empty department is hidden unless it is the selected one. */
export function CatalogDepartments({
  departments,
  selected,
  onSelect,
}: {
  departments: CatalogPage["departments"];
  selected: string | null;
  onSelect: (purpose: string) => void;
}) {
  const { t } = useAppTranslation();
  const counts = new Map(departments.map((entry) => [entry.purpose, entry.count]));
  const visible = catalogPurposes.filter((purpose) => counts.get(purpose) || purpose === selected);
  if (visible.length === 0) return null;
  return (
    <nav className="catalog-departments" aria-label={t("catalog.storefront.departments")}>
      <button type="button" aria-pressed={selected === ""} onClick={() => onSelect("")}>
        {t("catalog.storefront.all")}
      </button>
      {visible.map((purpose) => (
        <button type="button" key={purpose} aria-pressed={selected === purpose} onClick={() => onSelect(purpose)}>
          {t(`catalog.purpose.${purpose}`)} <span>{counts.get(purpose) ?? 0}</span>
        </button>
      ))}
    </nav>
  );
}

/** Places a material in a department with one press. */
export function CatalogPurposePicker({
  materialId,
  title,
  current,
  onSaved,
}: {
  materialId: string;
  title: string;
  current?: string;
  onSaved: (purpose: CatalogPurpose) => void;
}) {
  const { t } = useAppTranslation();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  async function place(purpose: CatalogPurpose) {
    if (saving || purpose === current) return;
    setSaving(true);
    setFailed(false);
    try {
      await setCatalogPurpose(materialId, purpose);
      onSaved(purpose);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }
  return (
    <div>
      <div className="catalog-purpose-picker" role="group" aria-label={t("catalog.storefront.placeLabel", { title })}>
        {catalogPurposes.map((purpose) => (
          <button
            type="button"
            key={purpose}
            aria-pressed={current === purpose}
            disabled={saving}
            onClick={() => void place(purpose)}
          >
            {t(`catalog.purpose.${purpose}`)}
          </button>
        ))}
      </div>
      {failed && <p role="alert">{t("catalog.actionFailed")}</p>}
    </div>
  );
}

/** A shop card: cover, title, level and one focus. Everything else is in the preview. */
export function StorefrontCard({
  item,
  icon,
  busy,
  picked,
  valueLabel,
  onOpen,
  onFavourite,
  onPick,
}: {
  item: CatalogItem;
  icon: ReactNode;
  busy?: boolean;
  /** Undefined while the card cannot be selected for a bulk change. */
  picked?: boolean;
  valueLabel: (value: CatalogValue) => string;
  onOpen: (origin: HTMLElement) => void;
  onFavourite: () => void;
  onPick: () => void;
}) {
  const { t } = useAppTranslation();
  const titleId = useId();
  const find = (field: string) => item.values.find((value) => value.field === field);
  const level = find("LEVEL");
  const focus = catalogPurposeOf(item) === "grammar" ? (find("GRAMMAR") ?? find("TOPIC")) : find("TOPIC");
  return (
    <article className="storefront-card" data-picked={picked ? "" : undefined}>
      <button
        type="button"
        className="storefront-open"
        aria-labelledby={titleId}
        onClick={(event) => onOpen(event.currentTarget)}
      >
        <CatalogThumbnail className="storefront-cover" materialId={item.id} assetId={item.thumbnailAssetId}>
          {item.excerpt ? <span className="storefront-excerpt">{item.excerpt}</span> : icon}
        </CatalogThumbnail>
        <span className="storefront-title" id={titleId}>
          {item.title}
        </span>
      </button>
      {(level || focus) && (
        <p className="storefront-meta">
          {level && <strong>{valueLabel(level)}</strong>}
          {focus && <span>{valueLabel(focus)}</span>}
        </p>
      )}
      <button
        type="button"
        className="catalog-heart storefront-heart"
        disabled={busy}
        aria-pressed={item.favourite}
        aria-label={t("catalog.favourite", { title: item.title })}
        onClick={onFavourite}
      >
        <Heart aria-hidden="true" size={19} fill={item.favourite ? "currentColor" : "none"} />
      </button>
      {picked !== undefined && (
        <label className="catalog-pick">
          <input
            type="checkbox"
            checked={picked}
            aria-label={t("catalog.bulk.pick", { title: item.title })}
            onChange={onPick}
          />
          {t("catalog.bulk.pickShort")}
        </label>
      )}
    </article>
  );
}
