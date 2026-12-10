import type { ExternalInput } from "./protocol";

export type TrustedViewport = { height: number; width: number };

export type TrustedInputCommand = {
  method: "Input.dispatchKeyEvent" | "Input.dispatchMouseEvent";
  params: Record<string, unknown>;
};

/** Chrome performs the action of a non-text key only when the event carries its virtual key code. */
const virtualKeyCodes: Readonly<Record<string, number>> = {
  Backspace: 8, Tab: 9, Enter: 13, Escape: 27, PageUp: 33, PageDown: 34, End: 35, Home: 36,
  ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46,
};

export function trustedInputCommand(
  input: ExternalInput,
  viewport: TrustedViewport,
  pressedButtons = 0,
  frameAspect?: number,
): TrustedInputCommand {
  if (input.type === "key") {
    const params: Record<string, unknown> = {
      type: input.action === "down" ? "keyDown" : "keyUp",
      key: input.key,
      code: input.code ?? "",
      modifiers: input.modifiers ?? 0,
    };
    if (Object.hasOwn(virtualKeyCodes, input.key)) params.windowsVirtualKeyCode = virtualKeyCodes[input.key];
    const text = input.key === "Enter" ? "\r" : input.text;
    if (input.action === "down" && text) {
      params.text = text;
      params.unmodifiedText = text;
    }
    return { method: "Input.dispatchKeyEvent", params };
  }

  const shown = visibleFraction(viewport, frameAspect);
  const x = coordinate(withoutBars(input.normalizedX, shown.width), input.x, viewport.width);
  const y = coordinate(withoutBars(input.normalizedY, shown.height), input.y, viewport.height);
  if (input.type === "scroll") {
    return {
      method: "Input.dispatchMouseEvent",
      params: { type: "mouseWheel", x, y, deltaX: input.deltaX, deltaY: input.deltaY },
    };
  }

  const button = input.button ?? "left";
  return {
    method: "Input.dispatchMouseEvent",
    params: {
      type: input.action === "down"
        ? "mousePressed"
        : input.action === "up"
          ? "mouseReleased"
          : "mouseMoved",
      x,
      y,
      button: input.action === "move" && pressedButtons === 0 ? "none" : button,
      buttons: pressedButtons,
      clickCount: input.clickCount ?? 1,
      pointerType: "mouse",
    },
  };
}

export function pointerButtonMask(input: Extract<ExternalInput, { type: "pointer" }>): number {
  if (input.action === "up") return 0;
  if (input.action !== "down") return -1;
  if (input.button === "middle") return 4;
  if (input.button === "right") return 2;
  return 1;
}

/** Tab capture has a fixed frame size: Chrome centres the tab in it and fills the rest with bars. */
function visibleFraction(viewport: TrustedViewport, frameAspect?: number): TrustedViewport {
  if (!frameAspect) return { height: 1, width: 1 };
  const viewportAspect = viewport.width / viewport.height;
  return viewportAspect < frameAspect
    ? { height: 1, width: viewportAspect / frameAspect }
    : { height: frameAspect / viewportAspect, width: 1 };
}

function withoutBars(normalized: number | undefined, fraction: number): number | undefined {
  return normalized === undefined ? undefined : (normalized - (1 - fraction) / 2) / fraction;
}

function coordinate(normalized: number | undefined, fallback: number, extent: number): number {
  const value = normalized === undefined ? fallback : normalized * extent;
  return Math.min(Math.max(0, extent - 1), Math.max(0, value));
}
