// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { presentCatalogMaterial, restoreCatalogPresentation } from "../../../shared/api/materialCatalog";
import { isApiStatus } from "../../../shared/api/errors";
import { LiveMaterialPicker } from "./LiveMaterialPicker";

vi.mock("../../../shared/api/errors", () => ({ isApiStatus: vi.fn(() => false) }));

vi.mock("../../../shared/api/materialCatalog", () => ({
  presentCatalogMaterial: vi.fn(),
  restoreCatalogPresentation: vi.fn(),
}));
vi.mock("../../../shared/api/schedule", () => ({ fetchScheduledLesson: vi.fn() }));
vi.mock("../../../shared/i18n", () => ({
  useAppTranslation: () => ({ t: (key: string, values?: Record<string, string>) => (values?.name ? `${key}:${values.name}` : key) }),
}));
vi.mock("../../materials/ui/TeacherMaterialCatalog", () => ({
  TeacherMaterialCatalog: ({ onChoose }: { onChoose: (id: string) => Promise<boolean> }) => (
    <button
      type="button"
      onClick={() => {
        void onChoose("animal").catch(() => undefined);
      }}
    >
      present
    </button>
  ),
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe("Live catalog presentation", () => {
  it("reuses a command for an unconfirmed retry only within the same target", async () => {
    vi.mocked(presentCatalogMaterial)
      .mockRejectedValueOnce(new Error("connection lost"))
      .mockResolvedValue({
        id: "lesson",
        participants: [{ subject: "learner", materialId: "animal" }],
      } as Awaited<ReturnType<typeof presentCatalogMaterial>>);
    const applied = vi.fn();
    render(
      <LiveMaterialPicker
        lessonId="lesson"
        disabled={false}
        participant={{ subject: "learner" }}
        expectedMaterialId="previous"
        onPresented={applied}
      />,
    );
    const button = screen.getByRole("button", { name: "present" });
    fireEvent.click(button);
    await waitFor(() => expect(presentCatalogMaterial).toHaveBeenCalledTimes(1));
    expect(applied).not.toHaveBeenCalled();
    fireEvent.click(button);
    await waitFor(() => expect(applied).toHaveBeenCalledOnce());
    const first = vi.mocked(presentCatalogMaterial).mock.calls[0][1];
    expect(first).toMatchObject({
      materialId: "animal",
      expectedMaterialId: "previous",
      participantSubject: "learner",
    });
    expect(first.commandId).toBeTruthy();
    expect(vi.mocked(presentCatalogMaterial).mock.calls[1][1]).toEqual(first);
  });

  it("requires the confirmed selected participant assignment even when the lesson material matches", async () => {
    vi.mocked(presentCatalogMaterial).mockResolvedValue({
      id: "lesson",
      materialId: "animal",
      participants: [{ subject: "other", materialId: "animal" }],
    } as Awaited<ReturnType<typeof presentCatalogMaterial>>);
    const applied = vi.fn();
    render(
      <LiveMaterialPicker
        lessonId="lesson"
        disabled={false}
        participant={{ subject: "learner" }}
        expectedMaterialId={null}
        onPresented={applied}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "present" }));
    await waitFor(() => expect(presentCatalogMaterial).toHaveBeenCalledOnce());
    expect(applied).not.toHaveBeenCalled();
  });

  it("offers to restore the previous material for the same target after a confirmed presentation", async () => {
    vi.mocked(presentCatalogMaterial).mockResolvedValue({
      id: "restore-lesson",
      participants: [{ subject: "anna", materialId: "animal" }],
    } as Awaited<ReturnType<typeof presentCatalogMaterial>>);
    const restored = { id: "restore-lesson", participants: [{ subject: "anna", materialId: "previous" }] };
    vi.mocked(restoreCatalogPresentation).mockResolvedValue(restored as Awaited<ReturnType<typeof restoreCatalogPresentation>>);
    const applied = vi.fn();
    render(
      <LiveMaterialPicker
        lessonId="restore-lesson"
        disabled={false}
        participant={{ subject: "anna", displayName: "Anna" }}
        expectedMaterialId="previous"
        onPresented={applied}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "present" }));
    expect(await screen.findByText("catalog.presentedTo:Anna")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "catalog.restoreDismiss" })).toBeNull();
    const command = vi.mocked(presentCatalogMaterial).mock.calls[0][1].commandId;
    fireEvent.click(screen.getByRole("button", { name: "catalog.restore" }));
    await waitFor(() => expect(applied).toHaveBeenLastCalledWith(restored));
    expect(restoreCatalogPresentation).toHaveBeenCalledExactlyOnceWith("restore-lesson", command, { participantSubject: "anna" });
    expect(screen.queryByText("catalog.presentedTo:Anna")).toBeNull();
  });

  it("reports a changed target instead of restoring over it", async () => {
    vi.mocked(presentCatalogMaterial).mockResolvedValue({
      id: "conflict-lesson",
      materialId: "animal",
      participants: [],
    } as unknown as Awaited<ReturnType<typeof presentCatalogMaterial>>);
    const conflict = Object.assign(new Error("conflict"), { status: 409 });
    vi.mocked(restoreCatalogPresentation).mockRejectedValue(conflict);
    vi.mocked(isApiStatus).mockImplementation((error, status) => (error as { status?: number }).status === status);
    const stale = vi.fn();
    render(<LiveMaterialPicker lessonId="conflict-lesson" disabled={false} expectedMaterialId="previous" onStale={stale} />);
    fireEvent.click(screen.getByRole("button", { name: "present" }));
    fireEvent.click(await screen.findByRole("button", { name: "catalog.restore" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("catalog.restoreFailed");
    await waitFor(() => expect(stale).toHaveBeenCalledOnce());
  });
});
