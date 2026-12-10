import { describe, expect, it } from "vitest";
import { pointerButtonMask, trustedInputCommand } from "./trusted-input";

const viewport = { height: 800, width: 1200 };

describe("trusted input commands", () => {
  it("maps points on the shown tab, not on the bars Chrome adds around it", () => {
    const at = (normalizedX: number, normalizedY: number, size: { height: number; width: number }) => {
      const { x, y } = trustedInputCommand(
        { type: "pointer", action: "down", x: 0, y: 0, normalizedX, normalizedY }, size, 1, 16 / 9,
      ).params as { x: number; y: number };
      return [Math.round(x), Math.round(y)];
    };
    const narrow = { height: 900, width: 1200 }; // shown as 1440 of 1920 columns
    expect(at(240 / 1920, 0.5, narrow)).toEqual([0, 450]);
    expect(at(600 / 1920, 0.25, narrow)).toEqual([300, 225]);
    expect(at(0, 0.5, narrow)).toEqual([0, 450]);
    const wide = { height: 600, width: 1600 }; // shown as 720 of 1080 rows
    expect(at(0.5, 180 / 1080, wide)).toEqual([800, 0]);
    expect(at(0.75, 720 / 1080, wide)).toEqual([1200, 450]);
  });

  it("maps normalized clicks to native CDP mouse events", () => {
    const down = { type: "pointer", action: "down", x: 0, y: 0, normalizedX: 0.25, normalizedY: 0.5, button: "left", clickCount: 1 } as const;
    expect(pointerButtonMask(down)).toBe(1);
    expect(trustedInputCommand(down, viewport, 1)).toEqual({
      method: "Input.dispatchMouseEvent",
      params: {
        type: "mousePressed",
        x: 300,
        y: 400,
        button: "left",
        buttons: 1,
        clickCount: 1,
        pointerType: "mouse",
      },
    });

    const up = { ...down, action: "up" } as const;
    expect(pointerButtonMask(up)).toBe(0);
    expect(trustedInputCommand(up, viewport, 0).params).toMatchObject({
      type: "mouseReleased",
      button: "left",
      buttons: 0,
      x: 300,
      y: 400,
    });
  });

  it("uses the native wheel command without script injection", () => {
    expect(trustedInputCommand({
      type: "scroll",
      x: 20,
      y: 40,
      normalizedX: 0.5,
      normalizedY: 0.25,
      deltaX: 4,
      deltaY: 120,
    }, viewport)).toEqual({
      method: "Input.dispatchMouseEvent",
      params: { type: "mouseWheel", x: 600, y: 200, deltaX: 4, deltaY: 120 },
    });
  });

  it("maps text and modifiers to native key events", () => {
    expect(trustedInputCommand({
      type: "key",
      action: "down",
      key: "A",
      code: "KeyA",
      text: "A",
      modifiers: 8,
    }, viewport)).toEqual({
      method: "Input.dispatchKeyEvent",
      params: {
        type: "keyDown",
        key: "A",
        code: "KeyA",
        text: "A",
        unmodifiedText: "A",
        modifiers: 8,
      },
    });
  });

  it.each([
    ["Backspace", 8],
    ["Enter", 13],
    ["ArrowLeft", 37],
    ["Delete", 46],
  ])("gives %s the key code that makes Chrome perform its action", (key, code) => {
    const down = trustedInputCommand({ type: "key", action: "down", key, code: key, text: "" }, viewport);
    expect(down.params).toMatchObject({ type: "keyDown", windowsVirtualKeyCode: code });
    expect(down.params.text).toBe(key === "Enter" ? "\r" : undefined);
    const up = trustedInputCommand({ type: "key", action: "up", key, code: key, text: "" }, viewport);
    expect(up.params).toMatchObject({ type: "keyUp", windowsVirtualKeyCode: code });
    expect(up.params).not.toHaveProperty("text");
  });
});
