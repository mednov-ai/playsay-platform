// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../../../shared/i18n";
import {
  confirmCatalogAnnotations,
  fetchCatalogPreview,
  getCatalogAnnotations,
  saveCatalogStudyCopy,
  type CatalogAnnotation,
} from "../../../shared/api/materialCatalog";
import type { LessonMaterial } from "../../../shared/api/types";
import { CatalogMetadataEditor } from "./CatalogMetadataEditor";
import { CatalogPreview } from "./CatalogPreview";

vi.mock("../../../shared/api/materialCatalog", async (original) => ({
  ...(await original<typeof import("../../../shared/api/materialCatalog")>()),
  getCatalogAnnotations: vi.fn(),
  getCatalogConcepts: vi.fn(async () => ({ TOPIC: ["animals"] })),
  confirmCatalogAnnotations: vi.fn(),
  fetchCatalogPreview: vi.fn(),
  saveCatalogStudyCopy: vi.fn(),
  catalogAssetLoader: vi.fn(() => ({ list: vi.fn(), objectUrl: vi.fn(), text: vi.fn() })),
}));
vi.mock("./LessonMaterialDocumentView", () => ({ LessonMaterialDocumentView: () => <div>document</div> }));

const material = {
  id: "m1",
  title: "Farm",
  document: JSON.stringify({ schemaVersion: 1, pages: [{ id: "p1", blocks: [] }] }),
  isLessonMaterial: true,
} as unknown as LessonMaterial;
const value = (concept: string, source: string, revision: string): CatalogAnnotation =>
  ({ pageId: "", field: "TOPIC", concept, labelEn: concept, labelRu: concept, evidence: "", evidencePageId: "", source, revision }) as CatalogAnnotation;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
beforeEach(async () => {
  await i18n.changeLanguage("en");
});

describe("Catalog collection actions", () => {
  it("confirms exactly the automatic values that were shown", async () => {
    vi.mocked(getCatalogAnnotations).mockResolvedValue([value("animals", "AI", "r1"), value("food", "TEACHER", "r2")]);
    vi.mocked(confirmCatalogAnnotations).mockResolvedValue([value("animals", "TEACHER", "r3"), value("food", "TEACHER", "r2")]);
    const onChange = vi.fn();
    render(<CatalogMetadataEditor material={material} onChange={onChange} />);
    fireEvent.click(await screen.findByRole("button", { name: "Confirm all (1)" }));
    await waitFor(() => expect(confirmCatalogAnnotations).toHaveBeenCalledWith("m1", ["r1"]));
    await waitFor(() => expect(screen.queryByRole("button", { name: /Confirm all/ })).toBeNull());
    expect(onChange).toHaveBeenCalled();
  });

  it("saves a lesson material to study materials without leaving the preview", async () => {
    vi.mocked(fetchCatalogPreview).mockResolvedValue(material);
    vi.mocked(saveCatalogStudyCopy).mockResolvedValue({ ...material, id: "copy" });
    const onChange = vi.fn();
    render(
      <CatalogPreview
        selection={{ id: "m1", title: "Farm", owned: true, pageId: "p1" }}
        onBack={vi.fn()}
        onAuthor={vi.fn()}
        onChange={onChange}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Save page to study materials" }));
    await screen.findByText("Saved to study materials.");
    expect(saveCatalogStudyCopy).toHaveBeenCalledWith("m1", "p1");
    expect(onChange).toHaveBeenCalled();
  });

  it("does not offer a study copy for a study material", async () => {
    vi.mocked(fetchCatalogPreview).mockResolvedValue({ ...material, isLessonMaterial: false });
    render(<CatalogPreview selection={{ id: "m1", title: "Farm", owned: true }} onBack={vi.fn()} onAuthor={vi.fn()} onChange={vi.fn()} />);
    await screen.findByText("document");
    expect(screen.queryByRole("button", { name: /study materials/ })).toBeNull();
  });
});
