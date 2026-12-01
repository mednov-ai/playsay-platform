import { ChevronDown, MoreHorizontal, Presentation } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useAppTranslation } from "../../../shared/i18n";
import type { MobileLessonBarHosts } from "../model/mobileLessonBar";

/**
 * A popover anchored to the compact phone lesson bar. While it is open, a transparent
 * backdrop takes the whole tap outside the panel, so a tap on the sheet only closes the
 * popover and never starts an annotation. It also closes on Escape and on rotation, and
 * returns focus to its trigger.
 */
export function MobileBarPopover({
  children,
  className,
  label,
  panelClassName,
  shouldCloseOnClick,
  trigger,
  triggerClassName,
  triggerLabel,
  triggerTestId,
}: {
  children: (close: () => void) => ReactNode;
  className?: string;
  label: string;
  panelClassName?: string;
  shouldCloseOnClick?: (target: HTMLElement) => boolean;
  trigger: ReactNode;
  triggerClassName?: string;
  triggerLabel: string;
  triggerTestId?: string;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();

  const close = useCallback(() => {
    setOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      // A nested dropdown, such as the color list, closes first on its own Escape.
      if (event.key === "Escape" && !panelRef.current?.querySelector("[aria-expanded='true']")) {
        event.stopPropagation();
        close();
      }
    };
    const handleRotation = () => setOpen(false);
    const orientation = typeof window.matchMedia === "function" ? window.matchMedia("(orientation: portrait)") : null;
    document.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("orientationchange", handleRotation);
    orientation?.addEventListener?.("change", handleRotation);
    const panel = panelRef.current;
    if (panel) {
      // Keep the panel inside the lesson area, above the call controls.
      const area = panel.closest(".playsay-classroom-primary")?.getBoundingClientRect();
      const bottom = area?.bottom ?? window.innerHeight;
      const available = Math.floor(bottom - panel.getBoundingClientRect().top - 8);
      panel.style.setProperty("--playsay-mobile-panel-max-height", `${Math.max(160, available)}px`);
    }
    (panel?.querySelector<HTMLElement>("[aria-current='page']:not(:disabled)")
      ?? panel?.querySelector<HTMLElement>("button:not(:disabled), select:not(:disabled), input:not(:disabled), [tabindex]:not([tabindex='-1'])"))
      ?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("orientationchange", handleRotation);
      orientation?.removeEventListener?.("change", handleRotation);
    };
  }, [close, open]);

  // Portaled content bubbles React events to its owner, not to this panel, so actions are
  // observed on the DOM, where portaled nodes are descendants of the panel.
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel || !shouldCloseOnClick) return undefined;
    const handleClick = (event: Event) => {
      if (event.target instanceof HTMLElement && shouldCloseOnClick(event.target)) close();
    };
    panel.addEventListener("click", handleClick);
    return () => panel.removeEventListener("click", handleClick);
  }, [close, shouldCloseOnClick]);

  return (
    <div className={`playsay-mobile-bar-popover${className ? ` ${className}` : ""}`} data-open={open ? "true" : "false"}>
      <button
        aria-controls={panelId}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={triggerLabel}
        className={`playsay-mobile-bar-button${triggerClassName ? ` ${triggerClassName}` : ""}`}
        data-testid={triggerTestId}
        onClick={() => (open ? close() : setOpen(true))}
        ref={triggerRef}
        title={triggerLabel}
        type="button"
      >
        {trigger}
      </button>
      {open ? (
        <div
          aria-hidden="true"
          className="playsay-mobile-bar-backdrop"
          data-testid="mobile-lesson-bar-backdrop"
          onClick={(event) => {
            event.preventDefault();
            close();
          }}
          onPointerDown={(event) => event.preventDefault()}
        />
      ) : null}
      {/* The panel stays mounted while closed, so portaled content keeps its state. */}
      <div
        aria-label={label}
        className={`playsay-mobile-bar-panel${panelClassName ? ` ${panelClassName}` : ""}`}
        hidden={!open}
        id={panelId}
        ref={panelRef}
        role="dialog"
      >
        {children(close)}
      </div>
    </div>
  );
}

/** Close the overflow menu after an action, but not when a control opens nested content. */
export function mobileMenuClosesOn(target: HTMLElement): boolean {
  const control = target.closest("button, [role='menuitem']");
  if (!control || control.closest("[data-mobile-menu-keep-open]")) return false;
  return !control.matches("[aria-haspopup], [aria-expanded]");
}

export function MobileLessonBar({
  onHostsChange,
  showTools,
  whiteboardActive,
}: {
  onHostsChange: (hosts: MobileLessonBarHosts) => void;
  showTools: boolean;
  whiteboardActive: boolean;
}) {
  const { t } = useAppTranslation();
  const [toolHost, setToolHost] = useState<HTMLDivElement | null>(null);
  const [pagesHost, setPagesHost] = useState<HTMLDivElement | null>(null);
  const [menuHost, setMenuHost] = useState<HTMLDivElement | null>(null);

  useEffect(() => {
    onHostsChange({ menuHost, pagesHost, toolHost: showTools ? toolHost : null });
  }, [menuHost, onHostsChange, pagesHost, showTools, toolHost]);
  useEffect(() => () => onHostsChange({ menuHost: null, pagesHost: null, toolHost: null }), [onHostsChange]);

  return (
    <nav
      aria-label={t("classroom.mobileBar.aria")}
      className="playsay-mobile-lesson-bar"
      data-testid="mobile-lesson-bar"
      data-whiteboard={whiteboardActive ? "true" : "false"}
    >
      {showTools ? <div className="playsay-mobile-lesson-bar-tool" ref={setToolHost} /> : null}
      <div className="playsay-mobile-lesson-bar-pages" ref={setPagesHost} />
      {whiteboardActive ? (
        <span className="playsay-mobile-lesson-bar-marker" data-testid="mobile-lesson-bar-whiteboard" role="status">
          <Presentation aria-hidden="true" className="h-4 w-4" />
          <span>{t("classroom.mobileBar.whiteboardOpen")}</span>
        </span>
      ) : null}
      <MobileBarPopover
        className="playsay-mobile-lesson-bar-more"
        label={t("classroom.mobileBar.menu")}
        panelClassName="playsay-mobile-lesson-menu"
        shouldCloseOnClick={mobileMenuClosesOn}
        trigger={<MoreHorizontal aria-hidden="true" className="h-5 w-5" />}
        triggerLabel={t("classroom.mobileBar.more")}
        triggerTestId="mobile-lesson-bar-more"
      >
        {() => <div className="playsay-mobile-lesson-menu-content" ref={setMenuHost} />}
      </MobileBarPopover>
    </nav>
  );
}

export function MobilePagePicker({
  activePageId,
  disabled,
  onSelectPage,
  pages,
}: {
  activePageId: string;
  disabled: boolean;
  onSelectPage: (pageId: string) => void;
  pages: Array<{ id: string; title: string }>;
}) {
  const { t } = useAppTranslation();
  const activeIndex = Math.max(0, pages.findIndex((page) => page.id === activePageId));
  const activePage = pages[activeIndex];
  const triggerLabel = t("classroom.mobileBar.page", {
    number: activeIndex + 1,
    title: activePage?.title ?? "",
    total: pages.length,
  });

  return (
    <MobileBarPopover
      className="playsay-mobile-page-picker"
      label={t("materials.renderer.pagePicker")}
      panelClassName="playsay-mobile-page-list"
      trigger={(
        <>
          <span className="playsay-mobile-page-count">{activeIndex + 1} / {pages.length}</span>
          <span className="playsay-mobile-page-title">{activePage?.title}</span>
          <ChevronDown aria-hidden="true" className="h-4 w-4 shrink-0" />
        </>
      )}
      triggerClassName="playsay-mobile-page-trigger"
      triggerLabel={triggerLabel}
      triggerTestId="mobile-page-picker"
    >
      {(close) => pages.map((page, index) => (
        <button
          aria-current={page.id === activePageId ? "page" : undefined}
          aria-label={t("materials.renderer.selectPage", { number: index + 1, title: page.title })}
          className="playsay-mobile-page-option"
          data-active={page.id === activePageId ? "true" : "false"}
          disabled={disabled}
          key={page.id}
          onClick={() => {
            onSelectPage(page.id);
            close();
          }}
          type="button"
        >
          <span>{index + 1}</span>
          <strong>{page.title}</strong>
        </button>
      ))}
    </MobileBarPopover>
  );
}
