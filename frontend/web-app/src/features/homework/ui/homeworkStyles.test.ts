import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const styles = readFileSync(fileURLToPath(new URL("../../../styles/classroom.css", import.meta.url)), "utf8");

describe("homework worksheet styles", () => {
  it("keeps the drawing layer above an expanded picture so marks on it are not lost", () => {
    expect(styles).toMatch(
      /\.playsay-controlled-annotation-canvas\[data-presentation-mode="image-focus"\] \.playsay-material-focus-stack \{\s*z-index: auto;\s*\}/,
    );
  });
});
