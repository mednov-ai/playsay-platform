// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IMAGE_FIT_WIDTH_PROPERTY, useImageFit } from "./useImageFit";

function Harness({ enabled }: { enabled: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useImageFit(ref, ".sheet", enabled);
  return (
    <div className="area" ref={ref}>
      <figure className="sheet"><img alt="Worksheet" src="sheet.png" /></figure>
    </div>
  );
}

function setup(windowWidth: number, windowHeight: number, areaWidth: number, areaHeight: number) {
  vi.spyOn(window, "innerWidth", "get").mockReturnValue(windowWidth);
  vi.spyOn(window, "innerHeight", "get").mockReturnValue(windowHeight);
  vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(1055);
  vi.spyOn(HTMLImageElement.prototype, "naturalHeight", "get").mockReturnValue(1491);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
    return this.matches(".area, .sheet") ? areaWidth : 0;
  });
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.matches(".area") ? areaHeight : this.matches(".sheet") ? 3000 : 0;
  });
  return render(<Harness enabled />);
}

describe("useImageFit", () => {
  afterEach(() => vi.restoreAllMocks());

  it("limits the side bands of a tall sheet on an ordinary desktop", () => {
    const view = setup(1920, 1080, 1700, 900);
    const figure = view.container.querySelector<HTMLElement>(".sheet")!;
    expect(figure.dataset.imageFit).toBe("wide");
    expect(figure.style.getPropertyValue(IMAGE_FIT_WIDTH_PROPERTY)).toBe(`${Math.floor(1700 - 2 * 0.15 * 1920)}px`);
  });

  it("fits the width of a portrait phone", () => {
    const view = setup(390, 844, 360, 450);
    const figure = view.container.querySelector<HTMLElement>(".sheet")!;
    expect(figure.dataset.imageFit).toBe("width");
    expect(figure.style.getPropertyValue(IMAGE_FIT_WIDTH_PROPERTY)).toBe("360px");
  });

  it("limits side bands in a very wide window", () => {
    const view = setup(3440, 1440, 3000, 1260);
    const figure = view.container.querySelector<HTMLElement>(".sheet")!;
    expect(figure.dataset.imageFit).toBe("wide");
    expect(figure.style.getPropertyValue(IMAGE_FIT_WIDTH_PROPERTY)).toBe(`${Math.floor(3000 - 2 * 0.15 * 3440)}px`);
  });

  it("clears the fit when disabled", () => {
    const view = setup(1920, 1080, 1540, 900);
    view.rerender(<Harness enabled={false} />);
    const figure = view.container.querySelector<HTMLElement>(".sheet")!;
    expect(figure.dataset.imageFit).toBeUndefined();
    expect(figure.style.getPropertyValue(IMAGE_FIT_WIDTH_PROPERTY)).toBe("");
  });
});
