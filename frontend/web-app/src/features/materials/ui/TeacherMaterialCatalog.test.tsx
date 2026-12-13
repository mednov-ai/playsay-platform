// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../../../shared/i18n";
import {
  bulkEditCatalog,
  decideCatalogTitle,
  fetchCatalog,
  getCatalogVocabulary,
  sendCatalogSearchFeedback,
  type CatalogItem,
  type CatalogPage,
} from "../../../shared/api/materialCatalog";
import { TeacherMaterialCatalog } from "./TeacherMaterialCatalog";

vi.mock("../../../shared/api/materialCatalog", async (original) => ({
  ...(await original<typeof import("../../../shared/api/materialCatalog")>()),
  fetchCatalog: vi.fn(),
  decideCatalogTitle: vi.fn(async () => ({ title: "Animals: asks questions" })),
  bulkEditCatalog: vi.fn(async () => ({ changed: ["a"], unchanged: [], skipped: ["b"] })),
  getCatalogVocabulary: vi.fn(async () => [
    { field: "TOPIC", concept: "food", labelEn: "Food", labelRu: "Еда", synonyms: [] },
    { field: "TOPIC", concept: "animals", labelEn: "Animals", labelRu: "Животные", synonyms: [] },
  ]),
  sendCatalogSearchFeedback: vi.fn(async () => undefined),
}));
vi.mock("./CatalogPreview", () => ({
  CatalogPreview: ({ selection, onBack }: { selection: { id: string; pageId?: string }; onBack: () => void }) => (
    <button type="button" onClick={onBack}>
      {selection.id}/{selection.pageId ?? ""}
    </button>
  ),
}));

const item: CatalogItem = {
  id: "source",
  readOnly: false,
  title: "Animals",
  updatedAt: "2026-11-23",
  owned: true,
  favourite: false,
  isLessonMaterial: false,
  useCount: 0,
  reasonCodes: [],
  values: [],
  lessonCount: 0,
  occurrences: [],
  unconfirmed: false,
  copies: [],
  editable: true,
  pictures: [],
};
const page = (items: CatalogItem[], extra: Partial<CatalogPage> = {}): CatalogPage => ({
  items,
  facets: [],
  departments: [],
  total: items.length,
  offset: 0,
  limit: 12,
  ...extra,
});
const empty = page([]);
type Responder = (params: Record<string, string>) => CatalogPage;
function respond(responder: Responder) {
  vi.mocked(fetchCatalog).mockImplementation(async (params) =>
    responder(Object.fromEntries(new URLSearchParams(params))),
  );
}
const calls = () => vi.mocked(fetchCatalog).mock.calls.map(([params]) => Object.fromEntries(new URLSearchParams(params)));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
beforeEach(async () => {
  await i18n.changeLanguage("en");
  respond(() => empty);
});

describe("Teacher material catalog", () => {
  it("opens without history or tags with only search and origin filters, then finds a title", async () => {
    respond((p) => (p.mode === "SEARCH" && !p.images && p.query === "Animals" ? page([item]) : empty));
    render(<TeacherMaterialCatalog entryPoint="LESSON" lessonId="lesson" actionLabel="Present" onChoose={vi.fn()} />);
    await screen.findByText("Find a material by title, topic or task text.");
    expect(screen.getByLabelText("Material category")).toHaveValue("ALL");
    expect(screen.getByLabelText("Ownership")).toBeInTheDocument();
    for (const label of ["CEFR level", "Topic", "Skill", "Activity type"]) expect(screen.queryByLabelText(label)).toBeNull();
    expect(screen.queryByRole("heading", { name: "Recent" })).toBeNull();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Animals" } });
    await screen.findByRole("button", { name: "Animals" });
    expect(screen.getByText("Found: 1")).toBeInTheDocument();
  });

  it("orders lesson start sections by entry point, hides empty ones and shows all of one section", async () => {
    respond((p) => {
      if (p.mode === "PLAN") return page([{ ...item, id: "current", title: "Current sheet" }]);
      if (p.mode === "RECENT") {
        const many = Array.from({ length: 5 }, (_, n) => ({ ...item, id: `r${n}`, title: `Recent ${n}`, useCount: 1 }));
        return page(many, { total: 7, limit: Number(p.limit) });
      }
      return empty;
    });
    render(<TeacherMaterialCatalog entryPoint="LESSON" lessonId="lesson" participantSubject="mila" />);
    await screen.findByRole("heading", { name: "Recent" });
    expect(screen.getAllByRole("heading").map((h) => h.textContent)).toEqual(["On screen now", "Recent"]);
    expect(calls().filter((c) => c.mode !== "SEARCH").map((c) => c.mode)).toEqual(
      expect.arrayContaining(["PLAN", "PREVIOUS", "RECENT", "RECOMMENDATIONS"]),
    );
    expect(calls().every((c) => c.lessonId === "lesson" && c.participantSubject === "mila")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Show all (7)" }));
    await waitFor(() => expect(calls().some((c) => c.mode === "RECENT" && c.limit === "12")).toBe(true));
    expect(screen.getByRole("heading", { name: "Recent" })).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: "Back to sections" })[0]);
    await screen.findByRole("heading", { name: "On screen now" });
  });

  it("keeps the query and level while moving between results and a section", async () => {
    respond((p) => {
      if (p.mode === "SEARCH") {
        return page(p.query === "animals" ? [item] : [], {
          facets: [{ field: "LEVEL", concept: "A1", labelEn: "A1", labelRu: "A1", count: 1 }],
        });
      }
      if (p.mode === "RECENT") return page([{ ...item, id: "recent", title: "Recent animals", useCount: 2 }]);
      return empty;
    });
    render(<TeacherMaterialCatalog />);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "animals" } });
    const level = await screen.findByLabelText("CEFR level");
    fireEvent.change(level, { target: { value: "A1" } });
    fireEvent.click(await screen.findByRole("button", { name: "Recent (1)" }));
    await screen.findByRole("button", { name: "Recent animals" });
    expect(calls().filter((c) => c.mode === "RECENT").at(-1)).toMatchObject({ query: "animals", level: "A1" });
    fireEvent.click(screen.getAllByRole("button", { name: "All results" })[0]);
    await screen.findByRole("button", { name: "Animals" });
    expect(screen.getByRole("searchbox")).toHaveValue("animals");
    expect(screen.getByLabelText("CEFR level")).toHaveValue("A1");
    expect(calls().filter((c) => c.mode === "SEARCH" && !c.images).at(-1)).toMatchObject({ query: "animals", level: "A1" });
  });

  it("explains each card once and keeps the primary action in the same place", async () => {
    const recommended: CatalogItem = {
      ...item,
      id: "rec",
      title: "Pets",
      primaryBlockType: "speakingPrompt",
      reasonCodes: ["LEVEL", "CATEGORY"],
      reasonLevel: "A1",
      reasonValue: { field: "TOPIC", concept: "animals", labelEn: "Animals", labelRu: "Животные", source: "AI" },
      values: [
        { field: "TOPIC", concept: "animals", labelEn: "Animals", labelRu: "Животные", source: "AI" },
        { field: "SKILL", concept: "speaking", labelEn: "Speaking", labelRu: "Говорение", source: "AI" },
        { field: "ACTION", concept: "ask", labelEn: "Asks questions about animals", labelRu: "Спрашивает", source: "AI" },
      ],
    };
    const assigned: CatalogItem = { ...item, id: "old", title: "Old sheet", recentKind: "ASSIGNED" };
    respond((p) => {
      if (p.mode === "RECOMMENDATIONS") return page([recommended]);
      if (p.mode === "RECENT") return page([assigned]);
      return empty;
    });
    const choose = vi.fn().mockResolvedValue(true);
    render(<TeacherMaterialCatalog lessonId="lesson" entryPoint="PREPARATION" actionLabel="Assign to lesson" onChoose={choose} />);
    const card = (await screen.findByRole("button", { name: "Pets" })).closest("article")!;
    expect(within(card).getByText("Asks questions about animals")).toBeInTheDocument();
    expect(within(card).getByText("Topic: Animals")).toBeInTheDocument();
    expect(within(card).getByText("Level A1, same as the lesson")).toBeInTheDocument();
    expect(within(card).getAllByText("AI")).toHaveLength(1);
    const recent = screen.getByRole("button", { name: "Old sheet" }).closest("article")!;
    expect(within(recent).getByText("Was assigned")).toBeInTheDocument();
    for (const article of [card, recent]) {
      expect(article.lastElementChild).toHaveClass("catalog-card-action");
      expect(within(article.lastElementChild as HTMLElement).getByRole("button", { name: "Assign to lesson" })).toBeInTheDocument();
    }
    fireEvent.click(within(card).getByRole("button", { name: "Assign to lesson" }));
    expect(choose).toHaveBeenCalledExactlyOnceWith("rec");
  });

  it("names the matched field and shows image pages as a separate block of the general results", async () => {
    const occurrences = [
      { materialId: "first", title: "Listen", owned: true, pageId: "one", pagePosition: 0, assetId: "a", values: [] },
      { materialId: "second", title: "Describe", owned: false, pageId: "five", pagePosition: 4, assetId: "b", values: [] },
    ];
    respond((p) => {
      if (p.mode !== "SEARCH" || !p.query) return empty;
      if (p.images) return page([{ ...item, id: "kitchen", title: "Kitchen", occurrences, lessonCount: 2 }]);
      return page([{ ...item, title: "Unit 4", matchField: "TEXT" }]);
    });
    const choose = vi.fn();
    render(<TeacherMaterialCatalog lessonId="lesson" onChoose={choose} actionLabel="Assign" />);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "kitchen" } });
    expect(await screen.findByText("Matched: task text")).toBeInTheDocument();
    const images = await screen.findByRole("region", { name: "Pictures on pages" });
    expect(calls().find((c) => c.images === "true")).toMatchObject({ category: "ALL", query: "kitchen" });
    fireEvent.click(within(images).getByRole("button", { name: "Open pages (2)" }));
    const occurrence = within(images).getByRole("button", { name: /Describe.*Page 5/ });
    fireEvent.click(occurrence);
    fireEvent.click(await screen.findByRole("button", { name: "second/five" }));
    expect(screen.getByRole("searchbox")).toHaveValue("kitchen");
    await waitFor(() => expect(occurrence).toHaveFocus());
    expect(choose).not.toHaveBeenCalled();
    expect(screen.queryByText(/groups/i)).toBeNull();
  });

  it("does not retain old results under a changed query or after a denied read", async () => {
    respond((p) => (p.mode === "SEARCH" && !p.images ? page([item]) : empty));
    render(<TeacherMaterialCatalog />);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "anim" } });
    await screen.findByRole("button", { name: "Animals" });
    vi.mocked(fetchCatalog).mockRejectedValue(new Error("denied"));
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "oral" } });
    expect(screen.queryByRole("button", { name: "Animals" })).toBeNull();
    const message = (await screen.findAllByRole("alert"))[0];
    respond((p) => (p.mode === "SEARCH" && !p.images ? page([item]) : empty));
    fireEvent.click(within(message).getByRole("button"));
    await screen.findByRole("button", { name: "Animals" });
  });

  it("offers a suggested title only to its editor and decides it against the shown title", async () => {
    const scanned = { ...item, id: "scan", title: "page_04", suggestedTitle: { labelEn: "Animals: asks questions", labelRu: "Животные: задаёт вопросы" } };
    respond((p) => (p.mode === "RECENT" ? page([scanned, { ...scanned, id: "shared", title: "IMG_1", readOnly: true, owned: false }]) : empty));
    render(<TeacherMaterialCatalog />);
    fireEvent.click(await screen.findByRole("button", { name: "Recent (2)" }));
    await screen.findByRole("button", { name: "page_04" });
    expect(screen.getAllByText("Suggested title:")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    await waitFor(() =>
      expect(decideCatalogTitle).toHaveBeenCalledWith("scan", {
        action: "ACCEPT",
        expectedTitle: "page_04",
        title: "Animals: asks questions",
      }),
    );
  });

  it("lists lesson copies under their source with the pages each lesson added", async () => {
    const source = {
      ...item,
      lessonCount: 2,
      copies: [
        { materialId: "c1", title: "Animals", lessonId: "l1", lessonStart: "2026-11-02T10:00:00Z", addedPages: 2, owned: true },
        { materialId: "c2", title: "Animals", lessonId: "l2", lessonStart: null, addedPages: 0, owned: true },
      ],
    };
    respond((p) => (p.mode === "SEARCH" && !p.images && p.query === "animals" ? page([source]) : empty));
    render(<TeacherMaterialCatalog />);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "animals" } });
    const toggle = await screen.findByRole("button", { name: "Lesson copies (2)" });
    fireEvent.click(toggle);
    const list = screen.getByRole("list", { name: "Lesson copies: Animals" });
    expect(within(list).getByText("+2 pages")).toBeInTheDocument();
    expect(within(list).getByText("No new pages")).toBeInTheDocument();
    fireEvent.click(within(list).getAllByRole("button")[0]);
    await screen.findByRole("button", { name: "c1/" });
  });

  it("shows the review section in the library and applies a bulk change to selected editable cards", async () => {
    respond((p) =>
      p.mode === "REVIEW"
        ? page([{ ...item, id: "a", title: "Mine", unconfirmed: true }, { ...item, id: "b", title: "Shared", readOnly: true, owned: false }])
        : empty,
    );
    render(<TeacherMaterialCatalog />);
    fireEvent.click(await screen.findByRole("button", { name: "Review labels (2)" }));
    await screen.findByRole("heading", { name: "Review labels" });
    expect(await screen.findByText("AI labels not reviewed yet")).toBeInTheDocument();
    expect(calls().every((c) => c.entryPoint === "LIBRARY")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Select several" }));
    expect(screen.queryByRole("checkbox", { name: "Select “Shared”" })).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "Select “Mine”" }));
    await waitFor(() => expect(getCatalogVocabulary).toHaveBeenCalled());
    fireEvent.change(await screen.findByLabelText("Value"), { target: { value: "food" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply to 1" }));
    await screen.findByText("Changed: 1, already set: 0, skipped without edit rights: 1.");
    expect(bulkEditCatalog).toHaveBeenCalledWith({
      materialIds: ["a"],
      field: "TOPIC",
      operation: "ADD",
      concept: "food",
      replacementConcept: null,
    });
  });

  it("reports a settled search whose results were left unopened", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      respond((p) => (p.mode === "SEARCH" && !p.images && p.query === "animals" ? page([item]) : empty));
      render(<TeacherMaterialCatalog />);
      fireEvent.change(screen.getByRole("searchbox"), { target: { value: "animals" } });
      await screen.findByRole("button", { name: "Animals" });
      await vi.advanceTimersByTimeAsync(3_000);
      fireEvent.change(screen.getByRole("searchbox"), { target: { value: "" } });
      expect(sendCatalogSearchFeedback).toHaveBeenCalledWith("animals", "LIBRARY");
    } finally {
      vi.useRealTimers();
    }
  });
});
