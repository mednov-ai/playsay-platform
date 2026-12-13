import { lazy, Suspense, useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  BookOpen,
  FileText,
  Gamepad2,
  Heart,
  Image as ImageIcon,
  Layers,
  ListChecks,
  Mic,
  PenLine,
  Search,
  Sparkles,
  Video,
  X,
  type LucideIcon,
} from "lucide-react";
import { Button } from "../../../components/ui/button";
import { useAppTranslation } from "../../../shared/i18n";
import {
  catalogParameters,
  decideCatalogTitle,
  fetchCatalog,
  sendCatalogSearchFeedback,
  setCatalogFavourite,
  type CatalogContext,
  type CatalogItem,
  type CatalogPage,
  type CatalogValue,
} from "../../../shared/api/materialCatalog";
import type { LessonMaterial } from "../../../shared/api/types";
import type { CatalogSelection } from "./CatalogPreview";
import { CatalogBulkBar } from "./CatalogBulkBar";
import { CatalogSortingDesk } from "./CatalogSortingDesk";
import { CatalogDepartments, catalogPurposeOf, StorefrontCard } from "./CatalogStorefront";
import { CatalogThumbnail } from "./CatalogThumbnail";
import "./teacher-material-catalog.css";

const CatalogPreview = lazy(() => import("./CatalogPreview").then((m) => ({ default: m.CatalogPreview })));
const CatalogBoards = lazy(() =>
  import("../../schedule/ui/StudentWhiteboardHistory").then((m) => ({ default: m.StudentWhiteboardHistory })),
);

/** Where the catalog was opened; it decides the start screen sections and their order. */
export type CatalogEntryPoint = "LIBRARY" | "PREPARATION" | "LESSON";
type SectionMode = "PLAN" | "PREVIOUS" | "RECENT" | "RECOMMENDATIONS" | "FAVOURITES" | "REVIEW";

export type TeacherCatalogProps = CatalogContext & {
  entryPoint?: CatalogEntryPoint;
  /** Any change reloads the lists while the query, filters and open section stay. */
  refreshRevision?: number | string;
  admin?: boolean;
  disabled?: boolean;
  actionLabel?: string;
  onChoose?: (id: string) => Promise<boolean>;
  onAuthor?: (material: LessonMaterial) => void;
};

const sectionsByEntry: Record<CatalogEntryPoint, SectionMode[]> = {
  LESSON: ["PLAN", "PREVIOUS", "RECENT", "RECOMMENDATIONS"],
  PREPARATION: ["PLAN", "RECOMMENDATIONS", "PREVIOUS", "RECENT"],
  LIBRARY: ["RECENT", "FAVOURITES", "REVIEW"],
};
const SECTION_SIZE = 5;
const PAGE_SIZE = 12;
const SHELF_SIZE = 24;
/** One load of the sorting desk; decided materials leave it and the next ones move up. */
const DESK_SIZE = 60;
const IMAGE_PAGE_SIZE = 6;
const defaultFilters = { category: "ALL", owner: "ALL", level: "", grammar: "", topic: "", skill: "", activity: "", purpose: "" };
type Filters = typeof defaultFilters;
const pedagogicalFilters = ["level", "grammar", "topic", "skill", "activity"] as const;
const levelOrder = ["PRE-A1", "A1", "A2", "B1", "B2", "C1", "C2", "UNSPECIFIED"];
/** A query counts as abandoned only after it stayed unchanged this long with results shown. */
const SEARCH_SETTLED_MS = 2_500;

const blockIcons: Record<string, LucideIcon> = {
  document: FileText,
  text: FileText,
  interactiveWorksheet: FileText,
  image: ImageIcon,
  generatedImage: ImageIcon,
  htmlGame: Gamepad2,
  externalActivity: Gamepad2,
  speakingPrompt: Mic,
  freeWriting: PenLine,
  fillGaps: PenLine,
  drawingArea: PenLine,
  multipleChoice: ListChecks,
  matchingPairs: ListChecks,
  flashcards: Layers,
  videoEmbed: Video,
};

export function TeacherCatalogPicker({ trigger, ...props }: TeacherCatalogProps & { trigger?: string }) {
  const { t } = useAppTranslation();
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!open) return;
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, [open]);
  return (
    <>
      <Button type="button" variant="outline" disabled={props.disabled} onClick={() => setOpen(true)}>
        <Search aria-hidden="true" size={16} />
        {trigger ?? t("catalog.open")}
      </Button>
      {open && (
        <dialog
          className="catalog-dialog"
          ref={dialog}
          aria-label={t("catalog.title")}
          onCancel={(event) => {
            event.preventDefault();
            setOpen(false);
          }}
        >
          <div className="catalog-dialog-head">
            <h2>{t("catalog.title")}</h2>
            <button type="button" aria-label={t("catalog.close")} onClick={() => setOpen(false)}>
              <X aria-hidden="true" size={20} />
            </button>
          </div>
          <TeacherMaterialCatalog
            {...props}
            onChoose={
              props.onChoose &&
              (async (id) => {
                if (!(await props.onChoose!(id))) return false;
                setOpen(false);
                return true;
              })
            }
          />
        </dialog>
      )}
    </>
  );
}

/** Opens the private preview of one known material directly, without the catalog lists. */
export function CatalogPreviewButton({
  materialId,
  title,
  trigger,
  ...context
}: CatalogContext & { materialId: string; title: string; trigger: string }) {
  const { t } = useAppTranslation();
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, [open]);
  function close() {
    setOpen(false);
    requestAnimationFrame(() => opener.current?.focus({ preventScroll: true }));
  }
  return (
    <>
      <Button ref={opener} type="button" variant="outline" onClick={() => setOpen(true)}>
        <BookOpen aria-hidden="true" size={16} />
        {trigger}
      </Button>
      {open && (
        <dialog
          className="catalog-dialog"
          ref={dialog}
          aria-label={t("catalog.preview")}
          onCancel={(event) => {
            event.preventDefault();
            close();
          }}
        >
          <Suspense fallback={<p role="status">{t("games.loading")}</p>}>
            <CatalogPreview
              selection={{ id: materialId, title, owned: false, readOnly: true }}
              {...context}
              backLabel={t("catalog.close")}
              onBack={close}
              onChange={() => undefined}
            />
          </Suspense>
        </dialog>
      )}
    </>
  );
}

/** Loads one catalog page for the given query string; `null` keeps the slot idle. */
function useCatalogPage(params: string | null, revision: string) {
  const [response, setResponse] = useState<{ key: string; params: string; page?: CatalogPage; failed?: boolean }>();
  const [attempt, setAttempt] = useState(0);
  const key = params === null ? null : `${params}:${revision}:${attempt}`;
  useEffect(() => {
    if (key === null || params === null) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void fetchCatalog(params, controller.signal)
        .then((page) => {
          if (!controller.signal.aborted) setResponse({ key, params, page });
        })
        .catch(() => {
          if (!controller.signal.aborted) setResponse({ key, params, failed: true });
        });
    }, 160);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [key, params]);
  const current = key !== null && response?.key === key ? response : undefined;
  // A refresh of the same request keeps the confirmed page visible; other parameters never reuse it.
  const refreshing = !current && params !== null && response?.params === params ? response.page : undefined;
  return {
    page: current?.page ?? refreshing,
    failed: Boolean(current?.failed),
    retry: () => setAttempt((value) => value + 1),
  };
}

export function TeacherMaterialCatalog({
  lessonId,
  participantSubject,
  entryPoint = lessonId ? "PREPARATION" : "LIBRARY",
  refreshRevision = 0,
  admin,
  disabled,
  actionLabel,
  onChoose,
  onAuthor,
}: TeacherCatalogProps) {
  const { t, i18n } = useAppTranslation();
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState<Filters>(defaultFilters);
  const [section, setSection] = useState<SectionMode | null>(null);
  const [desk, setDesk] = useState(false);
  const [offset, setOffset] = useState(0);
  const [imageOffset, setImageOffset] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [actionError, setActionError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [selection, setSelection] = useState<CatalogSelection | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [copiesOpen, setCopiesOpen] = useState<string | null>(null);
  const [titleEdit, setTitleEdit] = useState<{ id: string; value: string } | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const focusOrigin = useRef<HTMLElement | null>(null);
  const previousScroll = useRef<Array<{ element: HTMLElement; top: number }>>([]);
  const results = useRef<HTMLDivElement>(null);

  const trimmed = query.trim();
  const filtered = (Object.keys(defaultFilters) as Array<keyof Filters>).some((key) => filters[key] !== defaultFilters[key]);
  // The library opens as a storefront. A query, or looking for lesson materials, searches everything instead.
  const library = entryPoint === "LIBRARY";
  const shelved = library && !trimmed && filters.category !== "LESSON";
  const browsing = !shelved && (Boolean(trimmed) || filtered);
  const shelf = shelved && !section && !desk;
  const revision = `${refresh}:${refreshRevision}`;
  const base = { lessonId, participantSubject, ...filters, query: trimmed, entryPoint };
  const sections = sectionsByEntry[entryPoint];

  // Section totals are always known so empty sections stay hidden in every view.
  function sectionParams(index: number) {
    const mode = sections[index];
    if (mode === undefined) return null;
    const isOpen = section === mode;
    return catalogParameters({ ...base, mode, limit: isOpen ? PAGE_SIZE : SECTION_SIZE, offset: isOpen ? offset : 0 });
  }
  const section0 = useCatalogPage(sectionParams(0), revision);
  const section1 = useCatalogPage(sectionParams(1), revision);
  const section2 = useCatalogPage(sectionParams(2), revision);
  const section3 = useCatalogPage(sectionParams(3), revision);
  const sectionPages = [section0, section1, section2, section3].map((state, index) => ({ mode: sections[index], ...state }));
  // The general search also supplies the facet values that decide which filters are offered.
  const general = useCatalogPage(
    catalogParameters({
      ...base,
      mode: shelved ? "SHELF" : "SEARCH",
      limit: shelf ? SHELF_SIZE : browsing && !section && !desk ? PAGE_SIZE : 1,
      offset: (shelf || browsing) && !section && !desk ? offset : 0,
    }),
    revision,
  );
  // The desk is independent of the query and filters, so its count always means everything left to sort.
  const unsorted = useCatalogPage(
    library ? catalogParameters({ mode: "UNSORTED", category: "ALL", entryPoint, limit: desk ? DESK_SIZE : 1 }) : null,
    revision,
  );
  const unsortedTotal = unsorted.page?.total ?? 0;
  // With nothing on the shelves yet, sorting is the first useful step. It opens by itself only once.
  const deskOffered = useRef(false);
  const shelfEmpty = shelf && !filtered && general.page?.total === 0;
  useEffect(() => {
    if (!shelfEmpty || unsortedTotal === 0 || deskOffered.current) return;
    deskOffered.current = true;
    setDesk(true);
  }, [shelfEmpty, unsortedTotal]);
  const images = useCatalogPage(
    browsing && !section && !desk
      ? catalogParameters({
          ...base,
          level: "",
          taskLevel: filters.level,
          images: true,
          mode: "SEARCH",
          limit: IMAGE_PAGE_SIZE,
          offset: imageOffset,
        })
      : null,
    revision,
  );

  // A settled query whose results were never opened is reported once, without any identity.
  const opened = useRef(false);
  const generalTotal = browsing && !section && !desk ? (general.page?.total ?? 0) : 0;
  useEffect(() => {
    if (!trimmed || generalTotal === 0) return;
    opened.current = false;
    let settled = false;
    const timer = window.setTimeout(() => {
      settled = true;
    }, SEARCH_SETTLED_MS);
    return () => {
      window.clearTimeout(timer);
      if (settled && !opened.current) void sendCatalogSearchFeedback(trimmed, entryPoint);
    };
  }, [trimmed, generalTotal, entryPoint]);

  function resetPaging() {
    setOffset(0);
    setImageOffset(0);
    setExpanded(null);
  }
  function filter<K extends keyof Filters>(name: K, value: Filters[K]) {
    setFilters((current) => ({ ...current, [name]: value }));
    setDesk(false);
    resetPaging();
  }
  function openSection(next: SectionMode | null) {
    setSection(next);
    setDesk(false);
    // Recent and favourite lists are not split into departments.
    if (library && next) setFilters((current) => ({ ...current, purpose: "" }));
    resetPaging();
    setActionError(false);
  }
  function openDepartment(purpose: string) {
    setSection(null);
    filter("purpose", purpose);
  }
  function openDesk() {
    setSection(null);
    setDesk(true);
    resetPaging();
  }
  function toggleFavourite(item: CatalogItem) {
    void run(async () => {
      await setCatalogFavourite(item.id, !item.favourite);
      setRefresh((value) => value + 1);
    });
  }
  function clearAll() {
    setQuery("");
    setFilters(defaultFilters);
    setSection(null);
    setDesk(false);
    resetPaging();
  }
  async function run(action: () => Promise<boolean | void>) {
    if (busy) return;
    setBusy(true);
    setActionError(false);
    try {
      if ((await action()) === false) setActionError(true);
    } catch {
      setActionError(true);
    } finally {
      setBusy(false);
    }
  }
  function openPreview(next: CatalogSelection, origin: HTMLElement) {
    opened.current = true;
    focusOrigin.current = origin;
    const positions = [];
    for (let element: HTMLElement | null = origin.parentElement; element; element = element.parentElement) {
      if (element.scrollTop) positions.push({ element, top: element.scrollTop });
    }
    previousScroll.current = positions;
    setSelection(next);
    origin.closest("dialog")?.scrollTo?.({ top: 0 });
  }
  function closePreview() {
    setSelection(null);
    requestAnimationFrame(() => {
      for (const { element, top } of previousScroll.current) if (element.isConnected) element.scrollTop = top;
      (focusOrigin.current?.isConnected ? focusOrigin.current : results.current)?.focus({ preventScroll: true });
    });
  }
  function valueLabel(value: Pick<CatalogValue, "labelEn" | "labelRu">) {
    return i18n.language?.startsWith("ru") ? value.labelRu : value.labelEn;
  }
  function choose(id: string) {
    opened.current = true;
    if (onChoose) void run(() => onChoose(id));
  }
  function decideTitle(item: CatalogItem, action: "ACCEPT" | "EDIT" | "REJECT", title?: string) {
    void run(async () => {
      await decideCatalogTitle(item.id, { action, expectedTitle: item.title, title: title ?? null });
      setTitleEdit(null);
      setRefresh((value) => value + 1);
    });
  }
  function togglePicked(id: string) {
    setPicked((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  function sectionTitle(mode: SectionMode) {
    return t(mode === "PLAN" && entryPoint === "LESSON" ? "catalog.section.CURRENT" : `catalog.section.${mode}`);
  }

  const facets = general.page?.facets ?? [];
  function filterOptions(name: (typeof pedagogicalFilters)[number]) {
    if (name === "level") {
      const levels = facets.filter((f) => f.field === "LEVEL" && f.count > 0).map((f) => f.concept);
      // A level filter needs at least one evidenced level; "unspecified" alone is not evidence.
      if (!levels.some((level) => level !== "UNSPECIFIED") && !filters.level) return [];
      const values = new Set([...levels, ...(filters.level ? [filters.level] : [])]);
      return levelOrder
        .filter((level) => values.has(level))
        .map((level) => ({
          value: level,
          label: level === "UNSPECIFIED" ? t("catalog.unspecified") : level,
        }));
    }
    const field = name.toUpperCase();
    const options = facets
      .filter((f) => f.field === field && f.count > 0)
      .map((f) => ({ value: f.concept, label: valueLabel(f) }));
    if (filters[name] && !options.some((option) => option.value === filters[name])) {
      options.unshift({ value: filters[name], label: filters[name] });
    }
    return options;
  }

  const nonEmptySections = sectionPages.filter((s) => s.mode && (s.page?.total ?? 0) > 0);
  const openSectionPage = sectionPages.find((s) => s.mode === section);
  const sectionsLoaded = sectionPages.every((s) => !s.mode || s.page || s.failed);

  function renderCard(item: CatalogItem, mode?: SectionMode) {
    const first = item.occurrences[0];
    const id = first?.materialId ?? item.id;
    const cardKey = [item.id, first?.assetId, first?.pageId].join("/");
    const group = item.occurrences.length > 1;
    const values = [...item.values, ...(first && !group ? first.values : [])];
    const aiDerived = values.some((v) => v.source === "AI") || item.occurrences.some((o) => o.values.some((v) => v.source === "AI"));
    const action = values.find((v) => v.field === "ACTION");
    const chips = values.filter((v) => ["TOPIC", "SKILL", "ACTIVITY", "GRAMMAR", "LEVEL"].includes(v.field));
    const selectionFor = (target: CatalogSelection) => ({
      ...target,
      readOnly: item.readOnly,
    });
    const preview = (element: HTMLElement) =>
      openPreview(
        selectionFor({
          id,
          title: first?.title ?? item.title,
          owned: first?.owned ?? item.owned,
          pageId: first?.pageId,
          purpose: first ? undefined : catalogPurposeOf(item),
        }),
        element,
      );
    const notes: string[] = [];
    if (mode === "RECOMMENDATIONS") {
      if (item.reasonValue) {
        notes.push(t(`catalog.reasonValue.${item.reasonValue.field}`, { value: valueLabel(item.reasonValue) }));
      }
      if (item.reasonLevel) {
        notes.push(t(filters.level ? "catalog.reasonLevelSelected" : "catalog.reasonLevelLesson", { level: item.reasonLevel }));
      }
    }
    if (mode === "RECENT" && item.recentKind === "ASSIGNED") notes.push(t("catalog.recent.ASSIGNED"));
    if (mode === "REVIEW" && item.unconfirmed) notes.push(t("catalog.reviewNote"));
    if (mode === "PREVIOUS" && item.historyKind) notes.push(t(`catalog.history.${item.historyKind}`));
    if (item.useCount > 0) notes.push(t("catalog.uses", { count: item.useCount }));
    if (mode === "RECENT" && item.lastUsedAt) {
      notes.push(t("catalog.lastUsed", { date: new Date(item.lastUsedAt).toLocaleDateString(i18n.language) }));
    }
    const Icon = blockIcons[item.primaryBlockType ?? ""] ?? BookOpen;
    const editable = !item.readOnly && (item.owned || Boolean(admin)) && !first;
    const suggested = editable && item.suggestedTitle ? valueLabel(item.suggestedTitle) : null;
    const copies = first ? [] : (item.copies ?? []);
    const pickable = selecting && editable;
    return (
      <article className="catalog-card" key={cardKey} data-picked={pickable && picked.has(item.id) ? "" : undefined}>
        <div className="catalog-card-main">

          <CatalogThumbnail
            materialId={id}
            assetId={first?.assetId ?? item.thumbnailAssetId}
            lessonId={lessonId}
            participantSubject={participantSubject}
          >
            <Icon aria-hidden="true" size={24} />
          </CatalogThumbnail>
          <div className="catalog-copy">
            <button className="catalog-title" type="button" onClick={(event) => preview(event.currentTarget)}>
              {group ? item.title : (first?.title ?? item.title)}
            </button>
            {first && !group && <span className="catalog-page-label">{t("catalog.page", { page: first.pagePosition + 1 })}</span>}
            {(action || item.description) && (
              <p className="catalog-description">{action ? valueLabel(action) : item.description}</p>
            )}
            {item.matchField && (
              <p className="catalog-match">{t("catalog.matched", { field: t(`catalog.matchField.${item.matchField}`) })}</p>
            )}
          </div>
          {!item.readOnly && !first && (
            <button
              type="button"
              className="catalog-heart"
              disabled={busy || disabled}
              aria-pressed={item.favourite}
              aria-label={t("catalog.favourite", { title: item.title })}
              onClick={() => toggleFavourite(item)}
            >
              <Heart aria-hidden="true" size={19} fill={item.favourite ? "currentColor" : "none"} />
            </button>
          )}
        </div>
        {(chips.length > 0 || aiDerived || item.isLessonMaterial) && (
          <div className="catalog-chips">
            {chips.slice(0, 4).map((v) => (
              <span key={[v.field, v.concept].join("/")}>
                <span className="sr-only">{t(`catalog.field.${v.field}`)}: </span>
                {valueLabel(v)}
              </span>
            ))}
            {item.isLessonMaterial && <span className="catalog-origin">{t("lessonMaterials.mark")}</span>}
            {aiDerived && (
              <span className="catalog-ai" title={t("catalog.aiHint")}>
                <Sparkles aria-hidden="true" size={13} />
                {t("catalog.source.AI")}
              </span>
            )}
          </div>
        )}
        {suggested && (
          <div className="catalog-suggestion">
            {titleEdit?.id === item.id ? (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  if (titleEdit.value.trim()) decideTitle(item, "EDIT", titleEdit.value.trim());
                }}
              >
                <label>
                  {t("catalog.titleSuggestion.edit")}
                  <input
                    name="title"
                    maxLength={160}
                    required
                    autoFocus
                    value={titleEdit.value}
                    onChange={(event) => setTitleEdit({ id: item.id, value: event.target.value })}
                  />
                </label>
                <div className="catalog-actions">
                  <Button type="submit" disabled={busy}>
                    {t("games.save")}
                  </Button>
                  <Button type="button" variant="outline" onClick={() => setTitleEdit(null)}>
                    {t("whiteboard.cancel")}
                  </Button>
                </div>
              </form>
            ) : (
              <>
                <p>
                  {t("catalog.titleSuggestion.label")} <strong>{suggested}</strong>
                </p>
                <div className="catalog-actions">
                  <Button type="button" variant="outline" disabled={busy || disabled} onClick={() => decideTitle(item, "ACCEPT", suggested)}>
                    {t("catalog.titleSuggestion.accept")}
                  </Button>
                  <Button type="button" variant="outline" disabled={busy || disabled} onClick={() => setTitleEdit({ id: item.id, value: suggested })}>
                    {t("catalog.titleSuggestion.change")}
                  </Button>
                  <Button type="button" variant="outline" disabled={busy || disabled} onClick={() => decideTitle(item, "REJECT")}>
                    {t("catalog.titleSuggestion.reject")}
                  </Button>
                </div>
              </>
            )}
          </div>
        )}
        {notes.length > 0 && (
          <ul className="catalog-notes">
            {notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        )}
        <div className="catalog-card-action">
          {pickable && (
            <label className="catalog-pick">
              <input
                type="checkbox"
                checked={picked.has(item.id)}
                aria-label={t("catalog.bulk.pick", { title: item.title })}
                onChange={() => togglePicked(item.id)}
              />
              {t("catalog.bulk.pickShort")}
            </label>
          )}
          {group ? (
            <Button
              type="button"
              variant="outline"
              aria-expanded={expanded === cardKey}
              onClick={() => setExpanded((current) => (current === cardKey ? null : cardKey))}
            >
              {t("catalog.openPages", { count: item.occurrences.length })}
            </Button>
          ) : onChoose && !item.readOnly ? (
            <Button type="button" variant="outline" disabled={disabled || busy} onClick={() => choose(id)}>
              {actionLabel}
            </Button>
          ) : (
            <Button type="button" variant="outline" onClick={(event) => preview(event.currentTarget)}>
              {t("catalog.openPreview")}
            </Button>
          )}
          {group && item.lessonCount > 0 && (
            <span className="catalog-lessons">{t("catalog.lessonCount", { count: item.lessonCount })}</span>
          )}
          {copies.length > 0 && (
            <button
              type="button"
              className="catalog-link"
              aria-expanded={copiesOpen === cardKey}
              onClick={() => setCopiesOpen((current) => (current === cardKey ? null : cardKey))}
            >
              {t("catalog.copies.toggle", { count: item.lessonCount || copies.length })}
            </button>
          )}
        </div>
        {copies.length > 0 && copiesOpen === cardKey && (
          <ul className="catalog-copies" aria-label={t("catalog.copies.list", { title: item.title })}>
            {copies.map((copy) => (
              <li key={copy.materialId}>
                <button
                  className="catalog-occurrence"
                  type="button"
                  onClick={(event) =>
                    openPreview(
                      { id: copy.materialId, title: copy.title, owned: copy.owned, readOnly: item.readOnly },
                      event.currentTarget,
                    )
                  }
                >
                  <strong>
                    {copy.lessonStart
                      ? t("catalog.copies.lesson", { date: new Date(copy.lessonStart).toLocaleDateString(i18n.language) })
                      : copy.title}
                  </strong>
                  <span>
                    {copy.addedPages > 0 ? t("catalog.copies.added", { count: copy.addedPages }) : t("catalog.copies.same")}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {group && expanded === cardKey && (
          <ul className="catalog-occurrences">
            {item.occurrences.map((o) => {
              const level = o.values.find((v) => v.field === "LEVEL");
              return (
                <li key={[o.materialId, o.pageId, o.assetId].join("/")}>
                  <button
                    className="catalog-occurrence"
                    type="button"
                    onClick={(event) =>
                      openPreview(
                        selectionFor({ id: o.materialId, title: o.title, owned: o.owned, pageId: o.pageId }),
                        event.currentTarget,
                      )
                    }
                  >
                    <strong>{o.title}</strong>
                    <span>{t("catalog.page", { page: o.pagePosition + 1 })}</span>
                    {level && <span>{valueLabel(level)}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </article>
    );
  }

  function openItem(item: CatalogItem, origin: HTMLElement) {
    openPreview(
      { id: item.id, title: item.title, owned: item.owned, readOnly: item.readOnly, purpose: catalogPurposeOf(item) },
      origin,
    );
  }
  function renderShelfCard(item: CatalogItem) {
    const Icon = blockIcons[item.primaryBlockType ?? ""] ?? BookOpen;
    return (
      <StorefrontCard
        key={item.id}
        item={item}
        icon={<Icon aria-hidden="true" size={40} />}
        busy={busy || disabled}
        picked={selecting && item.editable ? picked.has(item.id) : undefined}
        valueLabel={valueLabel}
        onOpen={(origin) => openItem(item, origin)}
        onFavourite={() => toggleFavourite(item)}
        onPick={() => togglePicked(item.id)}
      />
    );
  }

  function pager(page: CatalogPage, current: number, size: number, move: (value: number) => void, label: string) {
    if (page.total <= size && current === 0) return null;
    return (
      <nav aria-label={label} className="catalog-pager">
        <Button type="button" variant="outline" disabled={current === 0} onClick={() => move(Math.max(0, current - size))}>
          {t("games.previous")}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={current + page.limit >= page.total}
          onClick={() => move(current + page.limit)}
        >
          {t("games.next")}
        </Button>
      </nav>
    );
  }
  function loadState(state: { page?: CatalogPage; failed: boolean; retry: () => void }) {
    if (state.failed) {
      return (
        <p role="alert" className="catalog-status">
          {t("catalog.error")}{" "}
          <button type="button" className="catalog-link" onClick={state.retry}>
            {t("games.retry")}
          </button>
        </p>
      );
    }
    return state.page ? null : <p role="status" className="catalog-status">{t("games.loading")}</p>;
  }
  const scrollToResults = () => results.current?.scrollIntoView?.({ block: "nearest" });

  return (
    <div className="teacher-catalog" data-entry={entryPoint}>
      {actionError && (
        <p role="alert" className="catalog-error">
          {t("catalog.actionFailed")}
        </p>
      )}
      <div hidden={Boolean(selection)}>
        <label className="catalog-search">
          <Search aria-hidden="true" size={20} />
          <input
            type="search"
            name="materialSearch"
            autoComplete="off"
            aria-label={t("lessonMaterials.search")}
            placeholder={t("catalog.searchHint")}
            value={query}
            maxLength={200}
            onChange={(e) => {
              setQuery(e.target.value);
              setDesk(false);
              resetPaging();
            }}
          />
        </label>
        <div className="catalog-filter-row" role="group" aria-label={t("catalog.filters")}>
          <label>
            <span>{t("lessonMaterials.category")}</span>
            <select value={filters.category} onChange={(e) => filter("category", e.target.value)}>
              {["ALL", "STUDY", "LESSON"].map((origin) => (
                <option key={origin} value={origin}>
                  {t(`lessonMaterials.${origin.toLowerCase()}`)}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>{t("catalog.owner")}</span>
            <select value={filters.owner} onChange={(e) => filter("owner", e.target.value)}>
              {["ALL", "OWNED", "SHARED"].map((owner) => (
                <option key={owner} value={owner}>
                  {t(`catalog.scope.${owner}`)}
                </option>
              ))}
            </select>
          </label>
          {pedagogicalFilters.map((name) => {
            const options = filterOptions(name);
            if (options.length === 0) return null;
            return (
              <label key={name}>
                <span>{t(`catalog.field.${name.toUpperCase()}`)}</span>
                <select value={filters[name]} onChange={(e) => filter(name, e.target.value)}>
                  <option value="">{t("catalog.any")}</option>
                  {options.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
            );
          })}
          {library && !desk && (
            <button
              type="button"
              className="catalog-link"
              aria-pressed={selecting}
              onClick={() => {
                setSelecting((value) => !value);
                setPicked(new Set());
              }}
            >
              {t(selecting ? "catalog.bulk.stop" : "catalog.bulk.start")}
            </button>
          )}
          {(trimmed || filtered || section) && (
            <button type="button" className="catalog-link catalog-reset" onClick={clearAll}>
              {t("catalog.reset")}
            </button>
          )}
        </div>
        {library && (
          <div className="catalog-store-nav">
            <CatalogDepartments
              departments={general.page?.departments ?? []}
              selected={desk || section ? null : filters.purpose}
              onSelect={openDepartment}
            />
            <nav className="catalog-store-links" aria-label={t("catalog.sections")}>
              {(unsortedTotal > 0 || desk) && (
                <button type="button" className="catalog-link" aria-pressed={desk} onClick={openDesk}>
                  {t("catalog.desk.open", { count: unsortedTotal })}
                </button>
              )}
              {sectionPages.map(
                (s) =>
                  s.mode &&
                  ((s.page?.total ?? 0) > 0 || section === s.mode) && (
                    <button
                      type="button"
                      className="catalog-link"
                      key={s.mode}
                      aria-pressed={section === s.mode}
                      onClick={() => openSection(s.mode!)}
                    >
                      {t("catalog.sectionCount", { title: sectionTitle(s.mode), count: s.page?.total ?? 0 })}
                    </button>
                  ),
              )}
            </nav>
          </div>
        )}
        {!library && (browsing || section) && nonEmptySections.length > 0 && (
          <nav className="catalog-sections" aria-label={t("catalog.sections")}>
            <button type="button" aria-pressed={section === null} onClick={() => openSection(null)}>
              {browsing ? t("catalog.allResults") : t("catalog.backToStart")}
            </button>
            {nonEmptySections.map((s) => (
              <button type="button" key={s.mode} aria-pressed={section === s.mode} onClick={() => openSection(s.mode!)}>
                {t("catalog.sectionCount", { title: sectionTitle(s.mode!), count: s.page!.total })}
              </button>
            ))}
          </nav>
        )}
        {selecting && (
          <CatalogBulkBar
            selected={[...picked]}
            onClear={() => {
              setSelecting(false);
              setPicked(new Set());
            }}
            onDone={() => setRefresh((value) => value + 1)}
          />
        )}
        <div ref={results} tabIndex={-1} className="catalog-body">
          {desk ? (
            <CatalogSortingDesk
              page={unsorted.page}
              failed={unsorted.failed}
              onRetry={unsorted.retry}
              onBack={() => setDesk(false)}
              onOpen={openItem}
              onChange={() => setRefresh((value) => value + 1)}
            />
          ) : section && openSectionPage ? (
            <section aria-labelledby="catalog-open-section">
              <div className="catalog-section-head">
                <button type="button" className="catalog-back" onClick={() => openSection(null)}>
                  <ArrowLeft aria-hidden="true" size={18} />
                  {browsing ? t("catalog.allResults") : t(library ? "catalog.storefront.back" : "catalog.backToStart")}
                </button>
                <h3 id="catalog-open-section">{sectionTitle(section)}</h3>
              </div>
              {loadState(openSectionPage) ??
                (openSectionPage.page!.total === 0 ? (
                  <p className="catalog-status">{t(`catalog.empty.${section}`)}</p>
                ) : (
                  <>
                    <div className="catalog-cards">{openSectionPage.page!.items.map((item) => renderCard(item, section))}</div>
                    {pager(openSectionPage.page!, offset, PAGE_SIZE, (value) => {
                      setOffset(value);
                      scrollToResults();
                    }, t("catalog.pages"))}
                  </>
                ))}
            </section>
          ) : shelf ? (
            <section aria-label={t("catalog.storefront.shelf")}>
              {loadState(general) ??
                (general.page!.total === 0 ? (
                  <p className="catalog-status">
                    {t(filtered ? "catalog.empty.SEARCH" : unsortedTotal > 0 ? "catalog.storefront.emptyUnsorted" : "catalog.storefront.empty")}
                  </p>
                ) : (
                  <>
                    <div className="storefront-grid">{general.page!.items.map(renderShelfCard)}</div>
                    {pager(general.page!, offset, SHELF_SIZE, (value) => {
                      setOffset(value);
                      scrollToResults();
                    }, t("catalog.pages"))}
                  </>
                ))}
            </section>
          ) : browsing ? (
            <>
              <section aria-label={t("catalog.results")}>
                {loadState(general) ?? (
                  <>
                    <p className="catalog-count" role="status">
                      {general.page!.total ? t("catalog.resultsFound", { count: general.page!.total }) : t("catalog.empty.SEARCH")}
                    </p>
                    <div className="catalog-cards">{general.page!.items.map((item) => renderCard(item))}</div>
                    {pager(general.page!, offset, PAGE_SIZE, (value) => {
                      setOffset(value);
                      scrollToResults();
                    }, t("catalog.pages"))}
                  </>
                )}
              </section>
              {images.page && images.page.total > 0 && (
                <section className="catalog-images" aria-labelledby="catalog-image-block">
                  <div className="catalog-section-head">
                    <h3 id="catalog-image-block">{t("catalog.imageMatches")}</h3>
                    <span>{t("catalog.resultsFound", { count: images.page.total })}</span>
                  </div>
                  <div className="catalog-cards">{images.page.items.map((item) => renderCard(item))}</div>
                  {pager(images.page, imageOffset, IMAGE_PAGE_SIZE, setImageOffset, t("catalog.imagePages"))}
                </section>
              )}
              {library &&
                trimmed &&
                filters.category !== "STUDY" &&
                filters.owner === "ALL" &&
                !filters.purpose &&
                pedagogicalFilters.every((name) => !filters[name]) && (
                  <Suspense fallback={null}>
                    <CatalogBoards key={trimmed} query={trimmed} initiallyOpen />
                  </Suspense>
                )}
            </>
          ) : (
            <>
              {sectionPages.map(
                (s) =>
                  s.mode &&
                  (s.failed ? (
                    <section key={s.mode} className="catalog-start-section">
                      <h3>{sectionTitle(s.mode)}</h3>
                      {loadState(s)}
                    </section>
                  ) : s.page && s.page.total > 0 ? (
                    <section key={s.mode} className="catalog-start-section" aria-labelledby={`catalog-section-${s.mode}`}>
                      <div className="catalog-section-head">
                        <h3 id={`catalog-section-${s.mode}`}>{sectionTitle(s.mode)}</h3>
                        {s.page.total > s.page.items.length && (
                          <button type="button" className="catalog-link" onClick={() => openSection(s.mode!)}>
                            {t("catalog.showAll", { count: s.page.total })}
                          </button>
                        )}
                      </div>
                      <div className="catalog-cards">{s.page.items.map((item) => renderCard(item, s.mode))}</div>
                    </section>
                  ) : null),
              )}
              {!sectionsLoaded ? (
                <p role="status" className="catalog-status">{t("games.loading")}</p>
              ) : (
                nonEmptySections.length === 0 &&
                sectionPages.every((s) => !s.failed) && <p className="catalog-status">{t("catalog.startEmpty")}</p>
              )}
            </>
          )}
        </div>
      </div>
      {selection && (
        <Suspense fallback={<p role="status">{t("games.loading")}</p>}>
          <CatalogPreview
            key={selection.id + (selection.pageId ?? "")}
            selection={selection}
            lessonId={lessonId}
            participantSubject={participantSubject}
            admin={admin}
            actionLabel={actionLabel}
            disabled={disabled || busy}
            onBack={closePreview}
            onChoose={!selection.readOnly && onChoose ? choose : undefined}
            onAuthor={selection.readOnly ? undefined : onAuthor}
            onChange={() => setRefresh((v) => v + 1)}
          />
        </Suspense>
      )}
    </div>
  );
}
