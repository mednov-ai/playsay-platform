/** Width-fit is kept while the sheet is at most this many window (screen) heights tall. */
export const IMAGE_FIT_MAX_SCREENS = 2;
/** Relative band around the screen limit that prevents flapping during resize. */
export const IMAGE_FIT_HYSTERESIS = 0.05;
/** A window at least this many times wider than tall counts as very wide. */
export const IMAGE_FIT_WIDE_WINDOW_ASPECT = 2;
/** Largest empty band beside a whole sheet in a very wide window, as a share of window width. */
export const IMAGE_FIT_MAX_SIDE_MARGIN = 0.15;

export type ImageFitMode = "width" | "page" | "wide";

export type ImageFitInput = {
  naturalWidth: number;
  naturalHeight: number;
  areaWidth: number;
  areaHeight: number;
  windowWidth: number;
  windowHeight: number;
  previousMode?: ImageFitMode | null;
};

export type ImageFitResult = { mode: ImageFitMode; width: number };

function positive(value: number) {
  return Number.isFinite(value) && value > 0;
}

/**
 * Chooses the displayed image width without user zoom. A portrait window always fits the
 * area width. A landscape window fits the width unless the sheet would exceed about two
 * screen heights; then it shows the sheet whole in the area, and in very wide windows limits
 * the empty side bands instead of shrinking the sheet to a narrow strip.
 */
export function computeImageFit(input: ImageFitInput): ImageFitResult | null {
  const { naturalWidth, naturalHeight, areaWidth, areaHeight, windowWidth, windowHeight, previousMode } = input;
  if (![naturalWidth, naturalHeight, areaWidth, areaHeight].every(positive)) return null;

  const portrait = !(positive(windowWidth) && positive(windowHeight)) || windowHeight > windowWidth;
  if (portrait) return { mode: "width", width: areaWidth };

  const widthFitHeight = areaWidth * naturalHeight / naturalWidth;
  const limitFactor = previousMode === "width"
    ? 1 + IMAGE_FIT_HYSTERESIS
    : previousMode === "page" || previousMode === "wide"
      ? 1 - IMAGE_FIT_HYSTERESIS
      : 1;
  if (widthFitHeight <= IMAGE_FIT_MAX_SCREENS * windowHeight * limitFactor) {
    return { mode: "width", width: areaWidth };
  }

  const pageWidth = Math.min(areaWidth, areaHeight * naturalWidth / naturalHeight);
  if (windowWidth >= IMAGE_FIT_WIDE_WINDOW_ASPECT * windowHeight) {
    const maxMargin = IMAGE_FIT_MAX_SIDE_MARGIN * windowWidth;
    if ((areaWidth - pageWidth) / 2 > maxMargin) {
      return { mode: "wide", width: Math.min(areaWidth, Math.max(pageWidth, areaWidth - 2 * maxMargin)) };
    }
  }
  return { mode: "page", width: pageWidth };
}
