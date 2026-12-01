import { describe, expect, it } from "vitest";
import { computeImageFit } from "./imageFit";

const portrait = { naturalWidth: 1055, naturalHeight: 1491 };

describe("computeImageFit", () => {
  it("fits the width on a portrait phone", () => {
    expect(computeImageFit({ ...portrait, areaWidth: 360, areaHeight: 450, windowWidth: 390, windowHeight: 844 }))
      .toEqual({ mode: "width", width: 360 });
  });

  it("fits the width on a portrait tablet", () => {
    expect(computeImageFit({ ...portrait, areaWidth: 680, areaHeight: 780, windowWidth: 768, windowHeight: 1024 }))
      .toEqual({ mode: "width", width: 680 });
  });

  it("fits the width of a tall sheet in a portrait window", () => {
    expect(computeImageFit({ naturalWidth: 800, naturalHeight: 2400, areaWidth: 312, areaHeight: 282, windowWidth: 390, windowHeight: 844 }))
      .toEqual({ mode: "width", width: 312 });
  });

  it("fits the width of an A4 sheet within two screens on a desktop", () => {
    expect(computeImageFit({ ...portrait, areaWidth: 1432, areaHeight: 816, windowWidth: 1920, windowHeight: 1080 }))
      .toEqual({ mode: "width", width: 1432 });
  });

  it("fits the width of an A4 sheet on a laptop", () => {
    expect(computeImageFit({ ...portrait, areaWidth: 950, areaHeight: 434, windowWidth: 1366, windowHeight: 768 }))
      .toEqual({ mode: "width", width: 950 });
  });

  it("limits the side bands of a sheet taller than two screens on an ordinary desktop", () => {
    const result = computeImageFit({ naturalWidth: 800, naturalHeight: 2400, areaWidth: 1432, areaHeight: 816, windowWidth: 1920, windowHeight: 1080 });
    expect(result?.mode).toBe("wide");
    expect(result?.width).toBeCloseTo(1432 - 2 * 0.15 * 1920);
  });

  it("limits the side bands on a landscape tablet", () => {
    const result = computeImageFit({ naturalWidth: 800, naturalHeight: 2400, areaWidth: 772, areaHeight: 555, windowWidth: 1180, windowHeight: 820 });
    expect(result?.mode).toBe("wide");
    expect((772 - result!.width) / 2).toBeLessThanOrEqual(0.15 * 1180 + 1e-6);
  });

  it("shows the sheet whole when its side bands stay within the limit", () => {
    const result = computeImageFit({ naturalWidth: 1000, naturalHeight: 2000, areaWidth: 600, areaHeight: 480, windowWidth: 1600, windowHeight: 500 });
    expect(result?.mode).toBe("page");
    expect(result?.width).toBeCloseTo(240);
  });

  it("limits the side bands on an ultrawide monitor", () => {
    const result = computeImageFit({ ...portrait, areaWidth: 3000, areaHeight: 1260, windowWidth: 3440, windowHeight: 1440 });
    expect(result?.mode).toBe("wide");
    expect(result?.width).toBeCloseTo(3000 - 2 * 0.15 * 3440);
    expect((3000 - result!.width) / 2).toBeLessThanOrEqual(0.15 * 3440 + 1e-6);
  });

  it("limits the side bands on a landscape phone", () => {
    const result = computeImageFit({ ...portrait, areaWidth: 600, areaHeight: 250, windowWidth: 844, windowHeight: 390 });
    expect(result?.mode).toBe("wide");
    expect((600 - result!.width) / 2).toBeLessThanOrEqual(0.15 * 844 + 1e-6);
  });

  it("keeps a wide image at full width", () => {
    expect(computeImageFit({ naturalWidth: 1600, naturalHeight: 900, areaWidth: 1540, areaHeight: 900, windowWidth: 1920, windowHeight: 1080 }))
      .toEqual({ mode: "width", width: 1540 });
  });

  it("switches at two screen heights without flapping inside the hysteresis band", () => {
    const base = { naturalWidth: 1000, naturalHeight: 2000, areaHeight: 400, windowWidth: 1920, windowHeight: 500 };
    expect(computeImageFit({ ...base, areaWidth: 500 })?.mode).toBe("width");
    expect(computeImageFit({ ...base, areaWidth: 510 })?.mode).toBe("page");
    expect(computeImageFit({ ...base, areaWidth: 510, previousMode: "width" })?.mode).toBe("width");
    expect(computeImageFit({ ...base, areaWidth: 490, previousMode: "page" })?.mode).toBe("page");
    expect(computeImageFit({ ...base, areaWidth: 470, previousMode: "page" })?.mode).toBe("width");
  });

  it("returns null before the image or area has a size", () => {
    expect(computeImageFit({ naturalWidth: 0, naturalHeight: 0, areaWidth: 500, areaHeight: 500, windowWidth: 1, windowHeight: 1 })).toBeNull();
    expect(computeImageFit({ ...portrait, areaWidth: 0, areaHeight: 500, windowWidth: 1, windowHeight: 1 })).toBeNull();
  });
});
