import { lazy, Suspense, useState } from "react";
import { useAppTranslation } from "../../../shared/i18n";

const CatalogCollectionAdmin = lazy(() =>
  import("./CatalogCollectionAdmin").then((m) => ({ default: m.CatalogCollectionAdmin })),
);

/** Collapsed by default; the administrator data loads only once the panel is opened. */
export function CatalogCollectionPanel({ onChange }: { onChange: () => void }) {
  const { t } = useAppTranslation();
  const [open, setOpen] = useState(false);
  return (
    <details className="catalog-admin-panel" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{t("catalog.admin.title")}</summary>
      {open && (
        <Suspense fallback={<p role="status">{t("games.loading")}</p>}>
          <CatalogCollectionAdmin onChange={onChange} />
        </Suspense>
      )}
    </details>
  );
}
