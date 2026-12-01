// @vitest-environment jsdom
import { useState } from "react";
import { createPortal } from "react-dom";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AnnotationTool } from "../model/annotation";
import type { MobileLessonBarHosts } from "../model/mobileLessonBar";
import { CompactAnnotationToolbar } from "./AnnotationToolbar";
import { MobileLessonBar, MobilePagePicker } from "./MobileLessonBar";
import { resources } from "../../../shared/i18n/resources";

vi.mock("../../../shared/i18n", () => ({
  i18n: { t: (key: string) => key },
  useAppTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => options ? `${key} ${JSON.stringify(options)}` : key,
  }),
}));
afterEach(cleanup);

function Palette({ onDraw = vi.fn() }: { onDraw?: () => void }) {
  const [tool, setTool] = useState<AnnotationTool>("pointer");
  const [width, setWidth] = useState<4 | 8 | 16>(4);
  return (
    <>
      <CompactAnnotationToolbar
        annotationColor="#ff5c00"
        annotationFontSize={18}
        annotationStrokeWidth={width}
        annotationTool={tool}
        canRedo={false}
        canUndo={false}
        onClearSelection={() => undefined}
        onRedo={() => undefined}
        onSelectColor={() => undefined}
        onSelectFontSize={() => undefined}
        onSelectStrokeWidth={setWidth}
        onSelectTool={setTool}
        onUndo={() => undefined}
        selectedElement={null}
      />
      <div data-testid="sheet" onPointerDown={onDraw} onClick={onDraw} />
    </>
  );
}

describe("compact phone lesson bar", () => {
  it("opens the tool palette, keeps it for line width and closes it after a tool", () => {
    render(<Palette />);
    const trigger = screen.getByTestId("mobile-tool-picker");
    expect(trigger.getAttribute("aria-haspopup")).toBe("dialog");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(trigger.getAttribute("aria-label")).toContain("classroom.annotation.pointer");

    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: /lineWidthValue.*16/ }));
    expect(trigger.getAttribute("aria-expanded")).toBe("true");

    fireEvent.click(screen.getByTestId("annotation-tool-pen"));
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(trigger.getAttribute("aria-label")).toContain("classroom.annotation.pen");
    expect(document.activeElement).toBe(trigger);
  });

  it("closes the palette on Escape and on rotation", () => {
    render(<Palette />);
    const trigger = screen.getByTestId("mobile-tool-picker");
    fireEvent.click(trigger);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);

    fireEvent.click(trigger);
    fireEvent(window, new Event("orientationchange"));
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });

  it("turns a tap outside the open palette into a close without drawing", () => {
    const draw = vi.fn();
    render(<Palette onDraw={draw} />);
    const trigger = screen.getByTestId("mobile-tool-picker");
    fireEvent.click(trigger);
    const backdrop = screen.getByTestId("mobile-lesson-bar-backdrop");
    const pointerDown = fireEvent.pointerDown(backdrop);
    fireEvent.click(backdrop);
    expect(pointerDown).toBe(false);
    expect(draw).not.toHaveBeenCalled();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("mobile-lesson-bar-backdrop")).toBeNull();
  });

  it("lists pages and selects one through the shared page handler", () => {
    const select = vi.fn();
    const pages = [
      { id: "a", title: "Mixed page" },
      { id: "b", title: "A4" },
      { id: "c", title: "A very long worksheet title that must be shortened" },
    ];
    function Picker() {
      const [active, setActive] = useState("b");
      return <MobilePagePicker activePageId={active} disabled={false} onSelectPage={(id) => { select(id); setActive(id); }} pages={pages} />;
    }
    render(<Picker />);
    const trigger = screen.getByTestId("mobile-page-picker");
    expect(trigger.textContent).toContain("2 / 3");
    fireEvent.click(trigger);
    expect(document.activeElement?.getAttribute("aria-current")).toBe("page");
    fireEvent.click(screen.getAllByRole("button", { name: /selectPage/ })[2]);
    expect(select).toHaveBeenCalledWith("c");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(trigger.textContent).toContain("3 / 3");
    expect(trigger.textContent).toContain("A very long worksheet title");
  });

  it("keeps page options disabled for a participant who cannot control pages", () => {
    render(<MobilePagePicker activePageId="a" disabled onSelectPage={vi.fn()} pages={[{ id: "a", title: "A" }, { id: "b", title: "B" }]} />);
    fireEvent.click(screen.getByTestId("mobile-page-picker"));
    for (const option of screen.getAllByRole("button", { name: /selectPage/ })) expect((option as HTMLButtonElement).disabled).toBe(true);
  });

  it("hosts portaled menu actions, closes after an action and shows the whiteboard marker", () => {
    const action = vi.fn();
    function Bar({ whiteboard }: { whiteboard: boolean }) {
      const [hosts, setHosts] = useState<MobileLessonBarHosts | null>(null);
      return (
        <>
          <MobileLessonBar onHostsChange={setHosts} showTools whiteboardActive={whiteboard} />
          {hosts?.menuHost ? createPortal(
            <>
              <select aria-label="student"><option>One</option><option>Two</option></select>
              <button type="button" aria-expanded={false}>nested</button>
              <button type="button" onClick={action}>answers</button>
            </>,
            hosts.menuHost,
          ) : null}
          <span data-testid="tool-host">{hosts?.toolHost ? "tool" : "none"}</span>
        </>
      );
    }
    const { rerender } = render(<Bar whiteboard={false} />);
    expect(screen.getByTestId("tool-host").textContent).toBe("tool");
    expect(screen.queryByTestId("mobile-lesson-bar-whiteboard")).toBeNull();
    const more = screen.getByTestId("mobile-lesson-bar-more");
    fireEvent.click(more);
    fireEvent.change(screen.getByRole("combobox", { name: "student" }), { target: { value: "Two" } });
    fireEvent.click(screen.getByRole("button", { name: "nested" }));
    expect(more.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "answers" }));
    expect(action).toHaveBeenCalledTimes(1);
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(more);

    rerender(<Bar whiteboard />);
    expect(screen.getByTestId("mobile-lesson-bar-whiteboard").textContent).toContain("classroom.mobileBar.whiteboardOpen");
    expect(screen.getByTestId("mobile-lesson-bar").getAttribute("data-whiteboard")).toBe("true");
  });

  it("defines the bar texts in every interface language", () => {
    const keys = ["aria", "tool", "page", "more", "menu", "whiteboardOpen"];
    for (const language of ["ru", "en", "de", "fr"] as const) {
      const bar = resources[language].translation.classroom.mobileBar as Record<string, string>;
      for (const key of keys) expect(bar[key], `${language}.${key}`).toBeTruthy();
      expect(bar.tool).toContain("{{tool}}");
      expect(bar.page).toMatch(/\{\{number\}\}.*\{\{total\}\}.*\{\{title\}\}/);
    }
    expect(new Set(["ru", "de", "fr"].map((language) => resources[language as "ru"].translation.classroom.mobileBar.more)).size).toBe(3);
  });
});
