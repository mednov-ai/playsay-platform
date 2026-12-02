// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { LessonMaterial } from "../../../shared/api/playsay";
import { LessonChrome, LessonPagePickerHost, LessonPageSelectHost } from "../../classroom/model/lessonPagePickerHost";
import { LessonMaterialDocumentView } from "./LessonMaterialDocumentView";

const material = {
  id: "material-1",
  title: "Live material",
  description: "Shown in the library only",
  language: "en",
  cefrLevel: "A2",
  visibility: "PRIVATE",
  status: "PUBLISHED",
  document: {
    schemaVersion: 1,
    pages: [
      { id: "page-1", title: "Mixed page", layout: "FLOW", blocks: [{ id: "text-1", type: "text", title: "Mixed", body: "Body" }] },
      { id: "page-2", title: "A4", layout: "FLOW", blocks: [{ id: "text-2", type: "text", title: "Second", body: "Body" }] },
    ],
  },
  sourceMeta: {},
  scoringRubric: { maxScore: 10 },
  topicTags: [],
  skillTags: [],
  blockCount: 2,
  createdAt: "2026-06-03T00:00:00.000Z",
  updatedAt: "2026-06-03T00:00:00.000Z",
} satisfies LessonMaterial;

afterEach(cleanup);

function view(hosts: { picker?: HTMLElement | null; select?: HTMLElement | null }) {
  return render(
    <LessonChrome.Provider value>
      <LessonPagePickerHost.Provider value={hosts.picker ?? null}>
        <LessonPageSelectHost.Provider value={hosts.select ?? null}>
          <LessonMaterialDocumentView activePageId="page-1" canControlPages material={material} onActivePageIdChange={() => undefined} />
        </LessonPageSelectHost.Provider>
      </LessonPagePickerHost.Provider>
    </LessonChrome.Provider>,
  );
}

describe("LessonMaterialDocumentView in a lesson", () => {
  it("moves the page list of any page into the lesson panel and drops the in-sheet headings", () => {
    const column = document.createElement("div");
    document.body.append(column);
    const { container } = view({ picker: column });

    expect(column.querySelectorAll(".playsay-page-picker-button")).toHaveLength(2);
    expect(container.querySelector(".playsay-page-picker")).toBeNull();
    expect(container.querySelector(".playsay-task-kicker")).toBeNull();
    expect(container.querySelector(".playsay-task-subtitle")).toBeNull();
    expect(container.querySelector("h3")).toBeNull();
    column.remove();
  });

  it("shows the compact select in the lesson row and the full list in the open lesson panel together", () => {
    const row = document.createElement("div");
    const panel = document.createElement("div");
    document.body.append(row, panel);
    const { container } = view({ picker: panel, select: row });

    expect(row.querySelector("[data-testid='mobile-page-picker']")).toHaveTextContent("1 / 2");
    expect(panel.querySelectorAll(".playsay-page-picker-button")).toHaveLength(2);
    expect(container.querySelector(".playsay-page-picker")).toBeNull();
    row.remove();
    panel.remove();
  });

  it("puts a compact page select into the lesson row when the lesson panel is closed", () => {
    const row = document.createElement("div");
    document.body.append(row);
    const { container } = view({ select: row });

    expect(row.querySelector("[data-testid='mobile-page-picker']")).toHaveTextContent("1 / 2");
    expect(container.querySelector(".playsay-page-picker")).toBeNull();
    row.remove();
  });

  it("keeps the headings outside a lesson", () => {
    const { container } = render(
      <LessonMaterialDocumentView activePageId="page-1" canControlPages material={material} onActivePageIdChange={() => undefined} />,
    );
    expect(container.querySelector(".playsay-task-kicker")).toHaveTextContent("Live material");
    expect(container.querySelector(".playsay-page-picker")).not.toBeNull();
  });
});
