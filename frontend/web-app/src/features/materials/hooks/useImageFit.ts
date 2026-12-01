import { useLayoutEffect, type RefObject } from "react";
import { computeImageFit, type ImageFitMode } from "../model/imageFit";

export const IMAGE_FIT_WIDTH_PROPERTY = "--playsay-image-fit-width";

function contentBox(element: HTMLElement) {
  const style = getComputedStyle(element);
  const horizontal = (Number.parseFloat(style.paddingLeft) || 0) + (Number.parseFloat(style.paddingRight) || 0);
  const vertical = (Number.parseFloat(style.paddingTop) || 0) + (Number.parseFloat(style.paddingBottom) || 0);
  return { width: element.clientWidth - horizontal, height: element.clientHeight - vertical };
}

/**
 * Sizes the image inside `figureSelector` to the automatic fit for the scrollable `containerRef`.
 * The figure receives the chosen width as a CSS custom property and the mode as `data-image-fit`.
 */
export function useImageFit(
  containerRef: RefObject<HTMLElement | null>,
  figureSelector: string,
  enabled: boolean,
) {
  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!enabled || !container) return undefined;
    const scrollContainer: HTMLElement = container;
    const view = scrollContainer.ownerDocument.defaultView ?? window;
    let previousMode: ImageFitMode | null = null;
    let fittedFigure: HTMLElement | null = null;
    let frame: number | null = null;
    const observed = new Set<Element>();
    const resizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);

    function clear(figure: HTMLElement | null) {
      if (!figure) return;
      figure.style.removeProperty(IMAGE_FIT_WIDTH_PROPERTY);
      delete figure.dataset.imageFit;
    }

    function observe(element: Element) {
      if (observed.has(element)) return;
      observed.add(element);
      resizeObserver?.observe(element);
    }

    function apply() {
      frame = null;
      const figure = scrollContainer.matches(figureSelector)
        ? scrollContainer
        : scrollContainer.querySelector<HTMLElement>(figureSelector);
      if (figure !== fittedFigure) {
        clear(fittedFigure);
        fittedFigure = figure;
        previousMode = null;
      }
      const image = figure?.querySelector("img");
      if (!figure || !image) return;
      observe(scrollContainer);
      observe(figure);
      const area = contentBox(scrollContainer);
      const figureBox = figure === scrollContainer ? area : contentBox(figure);
      const result = computeImageFit({
        naturalWidth: image.naturalWidth,
        naturalHeight: image.naturalHeight,
        areaWidth: figureBox.width,
        areaHeight: Math.min(area.height, view.innerHeight),
        windowWidth: view.innerWidth,
        windowHeight: view.innerHeight,
        previousMode,
      });
      if (!result) {
        clear(figure);
        previousMode = null;
        return;
      }
      previousMode = result.mode;
      const width = `${Math.floor(result.width)}px`;
      if (figure.style.getPropertyValue(IMAGE_FIT_WIDTH_PROPERTY) !== width) {
        figure.style.setProperty(IMAGE_FIT_WIDTH_PROPERTY, width);
      }
      if (figure.dataset.imageFit !== result.mode) figure.dataset.imageFit = result.mode;
    }

    function schedule() {
      if (frame !== null) return;
      frame = view.requestAnimationFrame(apply);
    }

    const mutationObserver = typeof MutationObserver === "undefined" ? null : new MutationObserver(schedule);
    mutationObserver?.observe(scrollContainer, { childList: true, subtree: true, attributes: true, attributeFilter: ["src"] });
    scrollContainer.addEventListener("load", schedule, true);
    view.addEventListener("resize", schedule);
    apply();

    return () => {
      if (frame !== null) view.cancelAnimationFrame(frame);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      scrollContainer.removeEventListener("load", schedule, true);
      view.removeEventListener("resize", schedule);
      clear(fittedFigure);
    };
  }, [containerRef, enabled, figureSelector]);
}
