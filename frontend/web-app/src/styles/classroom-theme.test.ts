import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const classroomCss = readFileSync(resolve(process.cwd(), "src/styles/classroom.css"), "utf8");
const materialsCss = readFileSync(resolve(process.cwd(), "src/styles/materials.css"), "utf8");
const responsiveCss = readFileSync(resolve(process.cwd(), "src/styles/responsive.css"), "utf8");
const appCss = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");

function cssRule(selector: string): string {
  const start = classroomCss.indexOf(`${selector} {`);
  expect(start, `Missing CSS rule: ${selector}`).toBeGreaterThanOrEqual(0);
  const bodyStart = classroomCss.indexOf("{", start) + 1;
  const bodyEnd = classroomCss.indexOf("}", bodyStart);
  return classroomCss.slice(bodyStart, bodyEnd);
}

describe("classroom video theme", () => {
  it("uses light product surfaces for video chrome by default", () => {
    expect(cssRule(".playsay-video-rail")).toContain("--playsay-video-chrome: hsl(var(--surface));");
    expect(cssRule(".playsay-video-rail")).toContain("--playsay-video-text: hsl(var(--foreground));");
    expect(cssRule('.playsay-livekit-context[data-lk-theme="default"]')).toContain("color-scheme: light;");
    expect(cssRule(".playsay-classroom-conference")).toContain("background: var(--playsay-video-chrome-muted);");
    expect(cssRule(".playsay-classroom-conference .lk-control-bar")).toContain("background: var(--playsay-video-chrome);");
  });

  it("preserves the established dark video palette in dark mode", () => {
    expect(cssRule(".dark .playsay-video-rail")).toContain("--playsay-video-chrome: #111111;");
    expect(cssRule(".dark .playsay-video-rail")).toContain("--playsay-video-tile: #202020;");
    expect(cssRule('.dark .playsay-livekit-context[data-lk-theme="default"]')).toContain("color-scheme: dark;");
  });

  it("keeps media letterboxing dark in either theme", () => {
    expect(cssRule('.playsay-video-focus > .lk-participant-tile .lk-participant-media-video[data-lk-source="camera"]')).toContain("background: #111111;");
    expect(cssRule('.playsay-video-focus > .lk-participant-tile .lk-participant-media-video[data-lk-source="screen_share"]')).toContain("background: #111111;");
  });

  it("keeps the portrait connection popup outside the clipped video rail", () => {
    expect(responsiveCss).toContain('.playsay-classroom-shell[data-viewport-mode="mobilePortrait"] .playsay-video-header {');
    expect(responsiveCss).toContain("z-index: 31;");
    expect(responsiveCss).toContain('.playsay-classroom-shell[data-viewport-mode="mobilePortrait"] .playsay-connection-popover {');
    expect(responsiveCss).toContain("position: fixed;");
    expect(responsiveCss).toContain("top: calc(clamp(9.75rem, 25dvh, 12rem) + 0.45rem);");
  });
});

describe("lesson panel page list", () => {
  it("lists the pages one per row at the panel width and keeps nothing under the cameras", () => {
    const rule = responsiveCss.match(/\.playsay-lesson-panel-pages \.playsay-page-picker \{[^}]*\}/)?.[0] ?? "";
    expect(rule).toContain("flex-direction: column;");
    expect(rule).toContain("overflow-x: visible;");
    const button = responsiveCss.match(/\.playsay-lesson-panel-pages \.playsay-page-picker-button \{[^}]*\}/)?.[0] ?? "";
    expect(button).toContain("width: 100%;");
    expect(button).toContain("max-width: none;");
    expect(responsiveCss).not.toContain(".playsay-camera-pages");
  });

  it("keeps the current page readable on the panel's pale active surface", () => {
    const active = responsiveCss.match(/\.playsay-activity-rail \.playsay-lesson-panel-pages \.playsay-page-picker-button\[data-active="true"\] \{[^}]*\}/)?.[0] ?? "";
    expect(active).toContain("color: hsl(var(--foreground));");
    expect(active).toContain("background: hsl(var(--primary) / 0.08);");
    const badge = responsiveCss.match(/\.playsay-activity-rail \.playsay-lesson-panel-pages \.playsay-page-picker-button\[data-active="true"\] span \{[^}]*\}/)?.[0] ?? "";
    expect(badge).toContain("color: hsl(var(--primary-foreground));");
  });
});

describe("inline lesson vocabulary under the cameras", () => {
  it("fills the rest of the camera column and scrolls only the word list", () => {
    const host = responsiveCss.match(/\.playsay-camera-vocabulary:has\(\.playsay-inline-vocabulary\) \{[^}]*\}/)?.[0] ?? "";
    // A zero basis keeps the growing word list from shrinking the cameras above it.
    expect(host).toContain("flex: 1 1 0;");
    expect(host).toContain("min-height: 12rem;");
    const list = responsiveCss.match(/\.playsay-inline-vocabulary-list \{[^}]*\}/)?.[0] ?? "";
    expect(list).toContain("overflow-y: auto;");
    expect(list).toContain("min-height: 0;");
    const row = responsiveCss.match(/\.playsay-inline-vocabulary-translation \{[^}]*\}/)?.[0] ?? "";
    expect(row).toContain("min-height: 2.75rem;");
    expect(responsiveCss).not.toContain(".playsay-camera-words");
    expect(responsiveCss).toContain(".dark .playsay-inline-vocabulary");
  });
});

describe("desktop camera column arrangements", () => {
  it("keeps individual cameras stacked and lets group cards span the width before sharing a row", () => {
    const stack = responsiveCss.match(/\.playsay-group-learner-grid\[data-arrangement="stack"\] \{[^}]*\}/)?.[0] ?? "";
    expect(stack).toContain("flex-direction: column;");
    expect(stack).toContain("container-type: size;");
    const stackCard = responsiveCss.match(/\.playsay-group-learner-grid\[data-arrangement="stack"\] > \.playsay-video-grid-card \{[^}]*\}/)?.[0] ?? "";
    expect(stackCard).toContain("width: min(100%, (100cqh - (var(--arrangement-slots) - 1) * .25rem) / var(--arrangement-slots) * 1.6);");
    const mixedCard = responsiveCss.match(/\.playsay-group-learner-grid\[data-arrangement="mixed"\] > \.playsay-video-grid-card \{[^}]*\}/)?.[0] ?? "";
    expect(mixedCard).toContain("var(--arrangement-columns)");
    expect(responsiveCss).toContain('.playsay-group-learner-grid[data-arrangement="mixed"] > .playsay-video-grid-card[data-full-row="true"] { width: 100%; }');
  });
});

describe("classroom workspace dark theme", () => {
  it("defines semantic dark status surfaces", () => {
    expect(appCss).toContain("--status-success-surface: 150 38% 16%;");
    expect(appCss).toContain("--status-warning-surface: 27 45% 17%;");
    expect(appCss).toContain("--status-danger-surface: 3 42% 17%;");
  });

  it("covers classroom chrome and collaboration surfaces", () => {
    expect(classroomCss).toContain(".dark .playsay-activity-rail,");
    expect(classroomCss).toContain(".dark .playsay-controlled-annotation-canvas,");
    expect(classroomCss).toContain(".dark .playsay-collaboration-student-row,");
    expect(cssRule(".dark .playsay-task-page")).toContain("hsl(var(--surface-muted))");
  });

  it("covers lesson materials, dialogs and answer states", () => {
    expect(materialsCss).toContain(".dark .playsay-material-focus-stack,");
    expect(materialsCss).toContain(".dark .playsay-video-embed-placeholder,");
    expect(materialsCss).toContain(".dark .playsay-word-bank-chip,");
    expect(materialsCss).toContain(".dark .playsay-speaking-prompt,");
    expect(materialsCss).toContain(".dark .playsay-word-bank-drop[data-status=\"wrong\"],");
    expect(materialsCss).toContain(".dark .playsay-mind-map-limit {");
  });
});
