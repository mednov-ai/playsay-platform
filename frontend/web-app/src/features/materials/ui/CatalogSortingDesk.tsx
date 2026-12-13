import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, BookOpen, Maximize2, X } from "lucide-react";
import { Button } from "../../../components/ui/button";
import {
  decideCatalogFiles,
  fetchCatalogAssetBlob,
  restoreExcludedCatalogImage,
  type CatalogItem,
  type CatalogPage,
} from "../../../shared/api/materialCatalog";
import { useAppTranslation } from "../../../shared/i18n";
import { CatalogPurposePicker } from "./CatalogStorefront";
import { CatalogThumbnail } from "./CatalogThumbnail";

/** The server accepts at most this many files in one decision. */
const BATCH_SIZE = 12;
const LIST_SIZE = 12;

type Picture = { materialId: string; assetId: string; title: string };
type Shown = { hash: string; seen: boolean } | { failed: true };

export function CatalogSortingDesk({
  page,
  failed,
  onRetry,
  onBack,
  onOpen,
  onChange,
}: {
  page?: CatalogPage;
  failed: boolean;
  onRetry: () => void;
  onBack: () => void;
  onOpen: (item: CatalogItem, origin: HTMLElement) => void;
  onChange: () => void;
}) {
  const { t } = useAppTranslation();
  const [notice, setNotice] = useState<string[]>([]);
  const [visible, setVisible] = useState(LIST_SIZE);
  // Pictures that could not be decided go to the end, so they never block the following ones.
  const [postponed, setPostponed] = useState<string[]>([]);
  const [round, setRound] = useState(0);
  const status = useRef<HTMLDivElement>(null);
  function report(lines: string[]) {
    setNotice(lines);
    status.current?.focus({ preventScroll: true });
    status.current?.scrollIntoView?.({ block: "nearest" });
  }
  const items = page?.items ?? [];
  const awaiting = items.flatMap((item) =>
    (item.pictures ?? [])
      .filter((picture) => picture.state === "AWAITING")
      .map((picture) => ({ materialId: item.id, assetId: picture.assetId, title: item.title })),
  );
  const ordered = [
    ...awaiting.filter((picture) => !postponed.includes(picture.assetId)),
    ...awaiting.filter((picture) => postponed.includes(picture.assetId)),
  ];
  const batch = ordered.slice(0, BATCH_SIZE);

  function reason(item: CatalogItem) {
    const document = item.unsortedReason === "AWAITING_CONFIRMATION" && !item.pictures?.some((p) => p.state === "AWAITING");
    return t(`catalog.desk.reason.${document ? "AWAITING_DOCUMENT" : (item.unsortedReason ?? "UNDETERMINED")}`);
  }
  async function restore(item: CatalogItem) {
    try {
      for (const picture of item.pictures.filter((p) => p.state === "EXCLUDED")) {
        await restoreExcludedCatalogImage(item.id, picture.assetId);
      }
      report([t("catalog.desk.restored", { title: item.title })]);
      onChange();
    } catch {
      report([t("catalog.actionFailed")]);
    }
  }

  return (
    <section className="catalog-desk" aria-labelledby="catalog-desk-title">
      <div className="catalog-section-head">
        <button type="button" className="catalog-back" onClick={onBack}>
          <ArrowLeft aria-hidden="true" size={18} />
          {t("catalog.storefront.back")}
        </button>
        <h3 id="catalog-desk-title">{t("catalog.desk.title")}</h3>
      </div>
      <p className="catalog-desk-intro">{t("catalog.desk.intro")}</p>
      <div ref={status} tabIndex={-1} role="status" className="catalog-desk-notice">
        {notice.map((line) => (
          <p key={line}>{line}</p>
        ))}
      </div>
      {failed ? (
        <p role="alert" className="catalog-status">
          {t("catalog.error")}{" "}
          <button type="button" className="catalog-link" onClick={onRetry}>
            {t("games.retry")}
          </button>
        </p>
      ) : !page ? (
        <p role="status" className="catalog-status">
          {t("games.loading")}
        </p>
      ) : page.total === 0 ? (
        <p className="catalog-status">{t("catalog.desk.empty")}</p>
      ) : (
        <>
          {batch.length > 0 && (
            <PictureBatch
              key={`${round}:${batch.map((picture) => picture.assetId).join()}`}
              pictures={batch}
              total={awaiting.length}
              onDecided={(lines, undecided) => {
                setPostponed((current) => [...new Set([...current, ...undecided])]);
                setRound((value) => value + 1);
                report(lines);
                onChange();
              }}
            />
          )}
          <section aria-labelledby="catalog-desk-manual">
            <h4 id="catalog-desk-manual">{t("catalog.desk.manual", { count: page.total })}</h4>
            <ul className="catalog-desk-list">
              {items.slice(0, visible).map((item) => (
                <li key={item.id}>
                  <CatalogThumbnail materialId={item.id} assetId={item.thumbnailAssetId}>
                    <BookOpen aria-hidden="true" size={24} />
                  </CatalogThumbnail>
                  <div>
                    <button type="button" className="catalog-title" onClick={(event) => onOpen(item, event.currentTarget)}>
                      {item.title}
                    </button>
                    <p className="catalog-desk-reason">
                      {reason(item)}
                      {item.pictures?.some((picture) => picture.state === "EXCLUDED") && (
                        <button type="button" className="catalog-link" onClick={() => void restore(item)}>
                          {t("catalog.desk.restore")}
                        </button>
                      )}
                    </p>
                    {item.excerpt && <p className="catalog-desk-excerpt">{item.excerpt}</p>}
                    <CatalogPurposePicker
                      materialId={item.id}
                      title={item.title}
                      onSaved={(purpose) => {
                        report([t("catalog.desk.placed", { title: item.title, department: t(`catalog.purpose.${purpose}`) })]);
                        onChange();
                      }}
                    />
                  </div>
                </li>
              ))}
            </ul>
            {items.length > visible && (
              <Button type="button" variant="outline" onClick={() => setVisible((value) => value + LIST_SIZE)}>
                {t("catalog.desk.more")}
              </Button>
            )}
          </section>
        </>
      )}
    </section>
  );
}

function PictureBatch({
  pictures,
  total,
  onDecided,
}: {
  pictures: Picture[];
  total: number;
  /** Receives the summary lines and the files that must not hold up the next screen. */
  onDecided: (summary: string[], undecided: string[]) => void;
}) {
  const { t } = useAppTranslation();
  const [shown, setShown] = useState<Record<string, Shown>>({});
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const show = useCallback((assetId: string, value: Shown) => setShown((current) => ({ ...current, [assetId]: value })), []);

  const readable = pictures.filter((picture) => !("failed" in (shown[picture.assetId] ?? {})));
  const isSeen = (picture: Picture) => {
    const state = shown[picture.assetId];
    return Boolean(state && "seen" in state && state.seen);
  };
  const seen = readable.filter(isSeen).length;
  const included = readable.filter((picture) => !excluded.has(picture.assetId));
  const ready = readable.length > 0 && seen === readable.length;

  async function submit() {
    if (!ready || saving) return;
    setSaving(true);
    setError(false);
    try {
      const outcomes = await decideCatalogFiles(
        readable.map(({ materialId, assetId }) => ({
          materialId,
          assetId,
          expectedSha256: (shown[assetId] as { hash: string }).hash,
          decision: excluded.has(assetId) ? "EXCLUDE" : "CONFIRM",
        })),
      );
      const broken = pictures.filter((picture) => !readable.includes(picture)).map((picture) => picture.assetId);
      const unavailable = outcomes.filter((outcome) => outcome.status === "UNAVAILABLE").map((outcome) => outcome.assetId);
      const counts: Record<string, number> = { UNAVAILABLE: broken.length };
      for (const outcome of outcomes) counts[outcome.status] = (counts[outcome.status] ?? 0) + 1;
      onDecided(
        ["CONFIRMED", "EXCLUDED", "CHANGED", "BLOCKED", "UNAVAILABLE"]
          .filter((code) => counts[code])
          .map((code) => t(`catalog.desk.outcome.${code}`, { count: counts[code] })),
        [...broken, ...unavailable],
      );
    } catch {
      setError(true);
      setSaving(false);
    }
  }

  return (
    <section aria-labelledby="catalog-desk-pictures">
      <h4 id="catalog-desk-pictures">{t("catalog.desk.pictures", { count: total })}</h4>
      <p className="catalog-desk-intro">{t("catalog.desk.picturesHint")}</p>
      <ul className="catalog-desk-pictures">
        {pictures.map((picture) => (
          <PictureTile
            key={picture.assetId}
            picture={picture}
            excluded={excluded.has(picture.assetId)}
            disabled={saving}
            onShown={show}
            onToggle={() =>
              setExcluded((current) => {
                const next = new Set(current);
                if (!next.delete(picture.assetId)) next.add(picture.assetId);
                return next;
              })
            }
          />
        ))}
      </ul>
      <div className="catalog-desk-confirm">
        {error && <p role="alert">{t("catalog.actionFailed")}</p>}
        <p id="catalog-desk-statement">
          {included.length > 0 ? t("catalog.desk.statement") : t("catalog.desk.allExcluded")}
        </p>
        <Button
          type="button"
          disabled={!ready || saving}
          aria-describedby="catalog-desk-statement catalog-desk-progress"
          onClick={() => void submit()}
        >
          {included.length > 0 ? t("catalog.desk.confirm", { count: included.length }) : t("catalog.desk.exclude", { count: readable.length })}
        </Button>
        <span id="catalog-desk-progress" className="catalog-hint">
          {t("catalog.desk.progress", { seen, count: readable.length })}
        </span>
      </div>
    </section>
  );
}

function PictureTile({
  picture,
  excluded,
  disabled,
  onShown,
  onToggle,
}: {
  picture: Picture;
  excluded: boolean;
  disabled: boolean;
  onShown: (assetId: string, value: Shown) => void;
  onToggle: () => void;
}) {
  const { t } = useAppTranslation();
  const { materialId, assetId } = picture;
  const [file, setFile] = useState<{ url: string; hash: string } | null>(null);
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [enlarged, setEnlarged] = useState(false);
  const tile = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    let url: string | undefined;
    async function load() {
      // The digest is taken from exactly the bytes that are displayed.
      const blob = await fetchCatalogAssetBlob(materialId, assetId, {}, controller.signal, true);
      const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
      if (controller.signal.aborted) return;
      url = URL.createObjectURL(blob);
      setFile({ url, hash: Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("") });
    }
    void load().catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [materialId, assetId]);
  useEffect(() => {
    if (failed) onShown(assetId, { failed: true });
  }, [assetId, failed, onShown]);
  // A picture counts as displayed once it has loaded and most of it has been on screen.
  useEffect(() => {
    if (!loaded || !file || !tile.current) return;
    const seen = () => onShown(assetId, { hash: file.hash, seen: true });
    if (typeof IntersectionObserver === "undefined") {
      seen();
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          seen();
        }
      },
      { threshold: 0.6 },
    );
    observer.observe(tile.current);
    return () => observer.disconnect();
  }, [assetId, file, loaded, onShown]);
  useEffect(() => {
    if (!enlarged) return;
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, [enlarged]);
  function closeLarge() {
    setEnlarged(false);
    requestAnimationFrame(() => opener.current?.focus({ preventScroll: true }));
  }
  return (
    <li data-excluded={excluded ? "" : undefined}>
      <div ref={tile} className="catalog-desk-picture">
        {failed ? (
          <p>{t("catalog.desk.broken")}</p>
        ) : file ? (
          <button ref={opener} type="button" aria-label={t("catalog.desk.enlarge", { title: picture.title })} onClick={() => setEnlarged(true)}>
            <img src={file.url} alt="" onLoad={() => setLoaded(true)} onError={() => setFailed(true)} />
            <Maximize2 aria-hidden="true" size={18} />
          </button>
        ) : (
          <p>{t("games.loading")}</p>
        )}
      </div>
      <span className="catalog-desk-name">{picture.title}</span>
      {!failed && (
        <label className="catalog-pick">
          <input
            type="checkbox"
            checked={excluded}
            disabled={disabled}
            aria-label={t("catalog.desk.keepOutLabel", { title: picture.title })}
            onChange={onToggle}
          />
          {t("catalog.desk.keepOut")}
        </label>
      )}
      {enlarged && file && (
        <dialog
          ref={dialog}
          className="catalog-dialog catalog-desk-large"
          aria-label={picture.title}
          onCancel={(event) => {
            event.preventDefault();
            closeLarge();
          }}
        >
          <div className="catalog-dialog-head">
            <h2>{picture.title}</h2>
            <button type="button" aria-label={t("games.close")} onClick={() => closeLarge()}>
              <X aria-hidden="true" size={20} />
            </button>
          </div>
          <img src={file.url} alt={picture.title} />
        </dialog>
      )}
    </li>
  );
}
