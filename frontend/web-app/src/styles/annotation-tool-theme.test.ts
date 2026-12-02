// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import postcss, { type Rule } from "postcss";
import { describe, expect, it } from "vitest";

/*
 * jsdom does not resolve the cascade of the real stylesheets, so this test resolves it for the
 * annotation toolbar buttons itself: every top-level rule that matches the element competes by
 * specificity and then source order, exactly like the browser. Custom properties come from the
 * theme tokens in styles.css. The resulting icon/background pair must stay legible (WCAG 3:1 for
 * graphical objects) in both themes.
 */

type Theme = "light" | "dark";
type Rgb = [number, number, number];

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const appCss = read("src/styles.css");
// Load order matches main.tsx for the sheets that style the toolbar.
const sheets = [read("src/styles/classroom.css"), read("src/styles/responsive.css")];

function themeTokens(theme: Theme): Record<string, string> {
  const tokens: Record<string, string> = {};
  postcss.parse(appCss).walkRules((rule) => {
    const applies = rule.selector === ":root" || (theme === "dark" && rule.selector === "html.dark");
    if (rule.parent?.type !== "root" || !applies) return;
    rule.walkDecls(/^--/, (decl) => { tokens[decl.prop] = decl.value.trim(); });
  });
  return tokens;
}

function specificity(selector: string): number {
  const ids = selector.match(/#[\w-]+/g)?.length ?? 0;
  const classes = (selector.match(/\.[\w-]+/g)?.length ?? 0)
    + (selector.match(/\[[^\]]+\]/g)?.length ?? 0)
    + (selector.match(/(^|[^:]):(?!:)[\w-]+/g)?.length ?? 0);
  const types = selector.replace(/\[[^\]]+\]/g, "").match(/(^|[\s>+~])[a-z][\w-]*/gi)?.length ?? 0;
  return ids * 10_000 + classes * 100 + types;
}

/** Winning value of each property for `element`, resolving specificity and order across sheets. */
function cascade(element: Element, properties: string[]): Record<string, string> {
  const winners: Record<string, { specificity: number; order: number; value: string }> = {};
  let order = 0;
  for (const sheet of sheets) {
    postcss.parse(sheet).walkRules((rule: Rule) => {
      if (rule.parent?.type !== "root") return;
      order += 1;
      const matching = rule.selectors
        .map((selector) => selector.trim())
        .filter((selector) => {
          // Interaction states are modelled as attributes so jsdom can match them.
          const testable = selector.replace(/:hover/g, "[data-test-hover]").replace(/:focus-visible/g, "[data-test-focus]");
          try {
            return element.matches(testable);
          } catch {
            return false;
          }
        });
      if (matching.length === 0) return;
      const ruleSpecificity = Math.max(...matching.map(specificity));
      rule.walkDecls((decl) => {
        const prop = decl.prop === "background-color" ? "background" : decl.prop;
        if (!properties.includes(prop)) return;
        const current = winners[prop];
        if (!current || ruleSpecificity > current.specificity || (ruleSpecificity === current.specificity && order >= current.order)) {
          winners[prop] = { specificity: ruleSpecificity, order, value: decl.value.trim() };
        }
      });
    });
  }
  return Object.fromEntries(Object.entries(winners).map(([prop, winner]) => [prop, winner.value]));
}

function hslToRgb(h: number, s: number, l: number): Rgb {
  const sat = s / 100;
  const light = l / 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = sat * Math.min(light, 1 - light);
  const f = (n: number) => light - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return [f(0), f(8), f(4)].map((value) => Math.round(value * 255)) as Rgb;
}

function toRgb(value: string, tokens: Record<string, string>): Rgb {
  const token = value.match(/^hsl\(var\((--[\w-]+)\)\)$/);
  if (token) {
    const [h, s, l] = (tokens[token[1]] ?? "").replace(/%/g, "").split(/\s+/).map(Number);
    expect([h, s, l].every(Number.isFinite), `Unknown token ${token[1]}`).toBe(true);
    return hslToRgb(h, s, l);
  }
  const hex = value.match(/^#([0-9a-f]{6})$/i);
  if (hex) return [0, 2, 4].map((offset) => parseInt(hex[1].slice(offset, offset + 2), 16)) as Rgb;
  throw new Error(`Unsupported colour value in test: ${value}`);
}

function contrast(a: Rgb, b: Rgb): number {
  const luminance = (rgb: Rgb) => {
    const [r, g, bl] = rgb.map((channel) => {
      const value = channel / 255;
      return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

function mount(theme: Theme, markup: string): Element {
  document.documentElement.className = theme === "dark" ? "dark" : "";
  document.body.innerHTML = markup;
  return document.querySelector("[data-target]")!;
}

function iconContrast(theme: Theme, markup: string): number {
  const tokens = themeTokens(theme);
  const { background, color } = cascade(mount(theme, markup), ["background", "color"]);
  expect(background, "button background").toBeDefined();
  expect(color, "button icon colour").toBeDefined();
  return contrast(toRgb(background, tokens), toRgb(color, tokens));
}

const toolbar = (button: string) => `<aside class="playsay-annotation-toolbar">${button}</aside>`;
const activeTool = `<button class="playsay-annotation-button" data-active="true" data-target type="button"><svg></svg></button>`;
const inactiveTool = `<button class="playsay-annotation-button" data-active="false" data-target type="button"><svg></svg></button>`;

describe.each<Theme>(["light", "dark"])("annotation tool icons in the %s theme", (theme) => {
  it("keeps the selected tool's icon visible on its accent background", () => {
    expect(iconContrast(theme, toolbar(activeTool))).toBeGreaterThanOrEqual(3);
    expect(cascade(mount(theme, toolbar(activeTool)), ["background"]).background).toBe("hsl(var(--primary))");
  });

  it("keeps the selected tool's icon visible while hovered or focused", () => {
    const hovered = activeTool.replace("data-target", "data-target data-test-hover");
    const focused = activeTool.replace("data-target", "data-target data-test-focus");
    expect(iconContrast(theme, toolbar(hovered))).toBeGreaterThanOrEqual(3);
    expect(iconContrast(theme, toolbar(focused))).toBeGreaterThanOrEqual(3);
  });

  it("keeps the selected tool's icon visible in the phone tool palette", () => {
    const palette = `<div class="playsay-mobile-tool-palette">${toolbar(activeTool)}</div>`;
    expect(iconContrast(theme, palette)).toBeGreaterThanOrEqual(3);
  });

  it("keeps unselected tool icons visible", () => {
    expect(iconContrast(theme, toolbar(inactiveTool))).toBeGreaterThanOrEqual(3);
  });

  it("keeps the page button icon visible while hovered", () => {
    const pageButton = `<button class="playsay-page-button" data-target data-test-hover type="button">›</button>`;
    expect(iconContrast(theme, pageButton)).toBeGreaterThanOrEqual(3);
  });
});
