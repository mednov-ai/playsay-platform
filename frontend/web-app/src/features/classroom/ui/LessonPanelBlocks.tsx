import { useEffect, useMemo, useState, type RefObject } from "react";
import type { LessonMaterial } from "../../../shared/api/playsay";
import { useAppTranslation } from "../../../shared/i18n";
import { editorDocumentFromJson, materialBlockLabel } from "../../materials";

const RENDERED_PAGE = "[data-testid='lesson-material-surface'] .playsay-rendered-material[data-playsay-page-id]";

/**
 * Pages of the material (listed by the material view into this section's slot) and the blocks of
 * the page the teacher's sheet shows. Choosing one scrolls the teacher's sheet to it;
 * in a shared lesson that scroll reaches the students like any other teacher scroll.
 */
export function LessonPanelBlocks({ material, pagesHostRef, workbench }: {
  material: LessonMaterial;
  /** Receives the slot where the material view lists the pages, above the blocks. */
  pagesHostRef?: (element: HTMLDivElement | null) => void;
  workbench: RefObject<HTMLElement | null>;
}) {
  const { t } = useAppTranslation();
  const document = useMemo(() => editorDocumentFromJson(material.document, material.title), [material]);
  const [pageId, setPageId] = useState<string | null>(null);

  useEffect(() => {
    const root = workbench.current;
    if (!root) return;
    const read = () => setPageId(root.querySelector(RENDERED_PAGE)?.getAttribute("data-playsay-page-id") ?? null);
    read();
    if (typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(read);
    observer.observe(root, { attributeFilter: ["data-playsay-page-id"], attributes: true, childList: true, subtree: true });
    return () => observer.disconnect();
  }, [workbench]);

  const page = document.pages.find((item) => item.id === pageId) ?? document.pages[0];
  if (!page) return null;

  function scrollToBlock(blockId: string) {
    const target = workbench.current?.querySelector<HTMLElement>(
      `[data-testid='lesson-material-surface'] [data-playsay-block-id="${CSS.escape(blockId)}"]`,
    );
    target?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  return (
    <>
    {pagesHostRef ? <div className="playsay-lesson-panel-pages" ref={pagesHostRef} /> : null}
    <section className="playsay-lesson-panel-blocks" aria-label={t("classroom.lessonPanel.blocksOfPage", { page: page.title })}>
      <strong>{t("classroom.lessonPanel.blocksOfPage", { page: page.title })}</strong>
      <ol>
        {page.blocks.map((block, index) => {
          const title = ("title" in block && typeof block.title === "string" && block.title) || materialBlockLabel(block.type);
          return (
            <li key={block.id}>
              <button
                aria-label={t("classroom.lessonPanel.goToBlock", { number: index + 1, title })}
                onClick={() => scrollToBlock(block.id)}
                type="button"
              >
                <span>{index + 1}</span>
                <strong>{title}</strong>
                <small>{materialBlockLabel(block.type)}</small>
              </button>
            </li>
          );
        })}
      </ol>
    </section>
    </>
  );
}
