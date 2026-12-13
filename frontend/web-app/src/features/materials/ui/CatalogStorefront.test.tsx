// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { webcrypto } from "node:crypto";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../../../shared/i18n";
import {
  decideCatalogFiles,
  fetchCatalog,
  fetchCatalogAssetBlob,
  fetchCatalogThumbnail,
  restoreExcludedCatalogImage,
  setCatalogPurpose,
  type CatalogItem,
  type CatalogPage,
} from "../../../shared/api/materialCatalog";
import { TeacherMaterialCatalog } from "./TeacherMaterialCatalog";

vi.mock("../../../shared/api/materialCatalog", async (original) => ({
  ...(await original<typeof import("../../../shared/api/materialCatalog")>()),
  fetchCatalog: vi.fn(),
  fetchCatalogAssetBlob: vi.fn(),
  fetchCatalogThumbnail: vi.fn(),
  decideCatalogFiles: vi.fn(),
  restoreExcludedCatalogImage: vi.fn(async () => undefined),
  setCatalogPurpose: vi.fn(async () => undefined),
  sendCatalogSearchFeedback: vi.fn(async () => undefined),
}));
vi.mock("./CatalogPreview", () => ({
  CatalogPreview: ({ selection, onBack }: { selection: { id: string }; onBack: () => void }) => (
    <button type="button" onClick={onBack}>
      preview {selection.id}
    </button>
  ),
}));

const value = (field: string, concept: string, label = concept) => ({
  field,
  concept,
  labelEn: label,
  labelRu: label,
  source: "AI",
});
const item = (id: string, extra: Partial<CatalogItem> = {}): CatalogItem => ({
  id,
  title: id,
  readOnly: false,
  updatedAt: "2026-12-01",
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
  ...extra,
});
const page = (items: CatalogItem[], extra: Partial<CatalogPage> = {}): CatalogPage => ({
  items,
  facets: [],
  departments: [],
  total: items.length,
  offset: 0,
  limit: 24,
  ...extra,
});
function respond(responder: (params: Record<string, string>) => CatalogPage) {
  vi.mocked(fetchCatalog).mockImplementation(async (params) => responder(Object.fromEntries(new URLSearchParams(params))));
}
const calls = () => vi.mocked(fetchCatalog).mock.calls.map(([params]) => Object.fromEntries(new URLSearchParams(params)));
const waitingFor = (id: string) =>
  item(id, { unsortedReason: "AWAITING_CONFIRMATION", pictures: [{ assetId: `${id}-asset`, state: "AWAITING" }] });

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.stubGlobal("crypto", webcrypto);
  URL.createObjectURL = vi.fn(() => "blob:picture");
  URL.revokeObjectURL = vi.fn();
  vi.mocked(fetchCatalogThumbnail).mockRejectedValue(new Error("no cover"));
  vi.mocked(fetchCatalogAssetBlob).mockImplementation(
    async () => ({ arrayBuffer: async () => new TextEncoder().encode("abc").buffer }) as unknown as Blob,
  );
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("Material storefront", () => {
  const shelf = page(
    [
      item("Modal verbs", {
        excerpt: "She ___ swim.",
        thumbnailAssetId: "broken",
        cefrLevel: "A2",
        values: [value("PURPOSE", "grammar"), value("GRAMMAR", "modal-verbs", "can / can't"), value("TOPIC", "sport", "Sport")],
      } as Partial<CatalogItem>),
      item("Animals", { values: [value("PURPOSE", "vocabulary"), value("LEVEL", "A1"), value("TOPIC", "animals", "Wild animals")] }),
    ],
    {
      departments: [{ purpose: "vocabulary", count: 1 }, { purpose: "grammar", count: 1 }],
      facets: [{ ...value("GRAMMAR", "modal-verbs", "can / can't"), count: 1 }],
    },
  );

  it("opens on sorted study materials without history and hides empty departments", async () => {
    respond((p) => (p.mode === "SHELF" ? shelf : page([])));
    render(<TeacherMaterialCatalog />);
    const card = (await screen.findByRole("button", { name: "Modal verbs" })).closest("article")!;
    const departments = screen.getByRole("navigation", { name: "Departments" });
    expect(within(departments).getAllByRole("button").map((b) => b.textContent)).toEqual(["All", "Grammar 1", "Vocabulary 1"]);
    // A failed cover falls back to the task; one focus is shown and the stored default level is not.
    expect(within(card).getByText("She ___ swim.")).toBeInTheDocument();
    expect(within(card).getByText("can / can't")).toBeInTheDocument();
    expect(within(card).queryByText("Sport")).toBeNull();
    expect(within(card).queryByText("A2")).toBeNull();
    const animals = screen.getByRole("button", { name: "Animals" }).closest("article")!;
    expect(within(animals).getByText("A1")).toBeInTheDocument();
    expect(within(animals).getByText("Wild animals")).toBeInTheDocument();
  });

  it("combines department and grammar and keeps them after a preview", async () => {
    respond((p) => (p.mode === "SHELF" ? shelf : page([])));
    render(<TeacherMaterialCatalog />);
    fireEvent.click(await screen.findByRole("button", { name: "Grammar 1" }));
    fireEvent.change(await screen.findByLabelText("Grammar"), { target: { value: "modal-verbs" } });
    await waitFor(() =>
      expect(calls().some((c) => c.mode === "SHELF" && c.purpose === "grammar" && c.grammar === "modal-verbs")).toBe(true),
    );
    const open = await screen.findByRole("button", { name: "Modal verbs" });
    fireEvent.click(open);
    fireEvent.click(await screen.findByRole("button", { name: "preview Modal verbs" }));
    await waitFor(() => expect(open).toHaveFocus());
    expect(screen.getByRole("button", { name: "Grammar 1" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByLabelText("Grammar")).toHaveValue("modal-verbs");
  });

  it("searches everything, including unsorted materials, once a query is typed", async () => {
    respond((p) => (p.mode === "SHELF" ? shelf : p.mode === "SEARCH" && p.query && !p.images ? page([item("Unsorted sheet")]) : page([])));
    render(<TeacherMaterialCatalog />);
    await screen.findByRole("button", { name: "Animals" });
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "sheet" } });
    await screen.findByRole("button", { name: "Unsorted sheet" });
  });

  it("offers the grammar filter during a lesson too", async () => {
    respond(() => page([], { facets: shelf.facets }));
    render(<TeacherMaterialCatalog entryPoint="LESSON" lessonId="lesson" />);
    expect(await screen.findByLabelText("Grammar")).toBeInTheDocument();
    expect(calls().some((c) => c.mode === "SHELF" || c.mode === "UNSORTED")).toBe(false);
  });
});

describe("Sorting desk", () => {
  it("opens first when nothing is sorted and confirms only after every picture was displayed", async () => {
    let rest = [waitingFor("one"), waitingFor("two"), waitingFor("three")];
    respond((p) => (p.mode === "UNSORTED" ? page(rest) : page([])));
    vi.mocked(decideCatalogFiles).mockImplementation(async (files) => {
      rest = [rest[2]!];
      return files.map((file, index) => ({
        materialId: file.materialId,
        assetId: file.assetId,
        status: ["CONFIRMED", "EXCLUDED", "CHANGED"][index]!,
      }));
    });
    const { container } = render(<TeacherMaterialCatalog />);
    await screen.findByRole("heading", { name: "Sorting desk" });
    await waitFor(() => expect(container.querySelectorAll(".catalog-desk-picture img")).toHaveLength(3));
    const confirm = () => screen.getByRole("button", { name: /Allow analysis/ });
    const images = container.querySelectorAll(".catalog-desk-picture img");
    fireEvent.load(images[0]!);
    fireEvent.load(images[1]!);
    expect(confirm()).toBeDisabled();
    fireEvent.load(images[2]!);
    await waitFor(() => expect(confirm()).toBeEnabled());
    fireEvent.click(screen.getByRole("checkbox", { name: "Keep “two” from AI" }));
    fireEvent.click(screen.getByRole("button", { name: "Allow analysis (2)" }));
    await screen.findByText("Changed after you saw them, check again: 1");
    expect(screen.getByText("Allowed for analysis: 1")).toBeInTheDocument();
    expect(screen.getByText("Excluded: 1")).toBeInTheDocument();
    const sent = vi.mocked(decideCatalogFiles).mock.calls[0]![0];
    expect(sent.map((file) => file.decision)).toEqual(["CONFIRM", "EXCLUDE", "CONFIRM"]);
    expect(sent[0]!.expectedSha256).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    // The changed picture is loaded and shown again instead of reusing the old bytes.
    await waitFor(() => expect(screen.queryByRole("checkbox", { name: "Keep “one” from AI" })).toBeNull());
    expect(await screen.findByRole("checkbox", { name: "Keep “three” from AI" })).not.toBeChecked();
    expect(confirm()).toBeDisabled();
  });

  it("limits one screen to 12 pictures and skips a file that does not open", async () => {
    respond((p) => (p.mode === "UNSORTED" ? page(Array.from({ length: 14 }, (_, n) => waitingFor(`p${n}`))) : page([])));
    vi.mocked(fetchCatalogAssetBlob).mockImplementation(async (materialId) => {
      if (materialId === "p0") throw new Error("gone");
      return { arrayBuffer: async () => new ArrayBuffer(1) } as unknown as Blob;
    });
    const { container } = render(<TeacherMaterialCatalog />);
    await screen.findByText("This picture did not open. It will be skipped.");
    await waitFor(() => expect(container.querySelectorAll(".catalog-desk-picture img")).toHaveLength(11));
    container.querySelectorAll(".catalog-desk-picture img").forEach((image) => fireEvent.load(image));
    await waitFor(() => expect(screen.getByRole("button", { name: "Allow analysis (11)" })).toBeEnabled());
  });

  it("explains the reason, restores an excluded picture and places a material by hand", async () => {
    const excluded = item("Drawing", { unsortedReason: "EXCLUDED", pictures: [{ assetId: "x", state: "EXCLUDED" }] });
    respond((p) => (p.mode === "UNSORTED" ? page([excluded, item("Plain", { unsortedReason: "UNDETERMINED" })]) : page([])));
    render(<TeacherMaterialCatalog />);
    expect(await screen.findByText("AI could not determine the department")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Return to review" }));
    await waitFor(() => expect(restoreExcludedCatalogImage).toHaveBeenCalledWith("Drawing", "x"));
    fireEvent.click(within(screen.getByRole("group", { name: "Department for “Drawing”" })).getByRole("button", { name: "Speaking" }));
    await screen.findByText("“Drawing” is now in Speaking.");
    expect(setCatalogPurpose).toHaveBeenCalledWith("Drawing", "speaking");
  });
});
