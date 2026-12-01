// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LessonMaterial } from "../../../shared/api/playsay";
import type { LessonRoomSession } from "../model/session";
import { useLessonMaterial } from "./useLessonMaterial";
import { ApiError } from "../../../shared/api/errors";

const apiMocks = vi.hoisted(() => ({
  appendHtmlGame: vi.fn(),
  appendImage: vi.fn(),
  fetchMaterial: vi.fn(),
  saveMaterial: vi.fn(),
}));

vi.mock("../../../shared/api/playsay", () => ({
  appendScheduledLessonHtmlGamePage: apiMocks.appendHtmlGame,
  appendScheduledLessonImagePage: apiMocks.appendImage,
  fetchScheduledLessonMaterial: apiMocks.fetchMaterial,
  saveMaterial: apiMocks.saveMaterial,
}));

const documentUploadMocks = vi.hoisted(() => ({
  create: vi.fn(),
}));

vi.mock("../../materials/model/documentUpload", () => ({
  createReadyDocumentMaterial: documentUploadMocks.create,
  documentFileFingerprint: (file: File) => `${file.name}:${file.size}:${file.lastModified}`,
}));

vi.mock("../../../shared/i18n", () => ({
  i18n: {
    t: (key: string, options?: { max?: number }) => {
      if (key === "materials.htmlGameUpload.tooLarge") return `Maximum ${options?.max} MB. Try again.`;
      if (key === "materials.htmlGameUpload.networkError") return "Connection interrupted. Try again.";
      if (key === "materials.htmlGameUpload.imageInvalid") return "Embedded image invalid. Try again.";
      if (key === "materials.htmlGameUpload.optimizationUnavailable") return "Current material was kept. Try again later.";
      if (key === "materials.htmlGameUpload.failed") return "Upload failed. Try again.";
      return key;
    },
  },
  useAppTranslation: () => ({ t: (key: string) => key }),
}));

const session = {
  lessonId: "lesson-1",
  materialId: null,
} as LessonRoomSession;

function material(id: string, pageId: string): LessonMaterial {
  return {
    blockCount: 1,
    cefrLevel: "A2",
    createdAt: "2026-07-17T09:00:00Z",
    description: null,
    document: {
      pages: [{ blocks: [], id: pageId, layout: "FLOW", title: "Live page" }],
      schemaVersion: 1,
    },
    id,
    language: "en",
    scoringRubric: { maxScore: 10 },
    sourceMeta: {},
    status: "PUBLISHED",
    title: "Live material",
    updatedAt: "2026-07-17T09:00:00Z",
    visibility: "PRIVATE",
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("useLessonMaterial live uploads", () => {
  it("preserves the current material and provides recovery after a document upload error", async () => {
    apiMocks.fetchMaterial.mockResolvedValue(material("old-material", "page-1"));
    documentUploadMocks.create.mockRejectedValueOnce(new Error("Synthetic validation failure."));
    const { result } = renderHook(() => useLessonMaterial({
      onAssignMaterial: vi.fn(),
      session: { ...session, materialId: "old-material" },
    }));
    await waitFor(() => expect(result.current.material?.id).toBe("old-material"));
    await act(() => result.current.uploadDocumentPage(new File(["invalid"], "bad.pptx")));
    expect(result.current.assignmentMessage).toBe("Synthetic validation failure. materials.document.uploadRecovery");
    expect(result.current.material?.id).toBe("old-material");
  });

  it("refuses an ambiguous parallel assignment without changing either student", async () => {
    const onAssignMaterial = vi.fn();
    const { result } = renderHook(() => useLessonMaterial({ onAssignMaterial, session: { ...session, workMode: "PARALLEL" } }));
    act(() => result.current.setSelectedMaterialId("new-material"));
    await act(() => result.current.assignMaterial());
    expect(onAssignMaterial).not.toHaveBeenCalled();
    expect(result.current.assignmentMessage).toBe("classroom.messages.parallelMaterialUnsupported");
  });

  it("does not report removal when the server returns a different assignment", async () => {
    apiMocks.fetchMaterial.mockResolvedValue(material("old-material", "page-1"));
    const onAssignMaterial = vi.fn().mockResolvedValue({ materialId: null });
    const { result } = renderHook(() => useLessonMaterial({
      onAssignMaterial,
      session: { ...session, materialId: "old-material", workMode: "SHARED" },
    }));
    await waitFor(() => expect(result.current.material?.id).toBe("old-material"));
    act(() => result.current.setSelectedMaterialId("new-material"));
    await act(() => result.current.assignMaterial());
    expect(result.current.assignmentMessage).toBe("classroom.messages.materialAssignmentMismatch");
    expect(result.current.material?.id).toBe("old-material");
  });

  it("hides the previous material while a newly assigned material is loading", async () => {
    let resolveSecond: ((value: LessonMaterial) => void) | undefined;
    apiMocks.fetchMaterial
      .mockResolvedValueOnce(material("material-1", "page-1"))
      .mockImplementationOnce(() => new Promise<LessonMaterial>((resolve) => {
        resolveSecond = resolve;
      }));
    const { result, rerender } = renderHook(
      ({ materialId }) => useLessonMaterial({
        onAssignMaterial: vi.fn(),
        session: {
          ...session,
          lessonUpdatedAt: "2026-07-17T09:00:00Z",
          materialId,
        },
      }),
      { initialProps: { materialId: "material-1" } },
    );

    await waitFor(() => expect(result.current.material?.id).toBe("material-1"));
    rerender({ materialId: "material-2" });

    await waitFor(() => expect(result.current.material).toBeNull());
    await act(async () => resolveSecond?.(material("material-2", "page-2")));
    await waitFor(() => expect(result.current.material?.id).toBe("material-2"));
  });

  it("reloads the same lesson-only material after every realtime lesson revision", async () => {
    const firstRevision = material("copy-live", "page-image-1");
    const secondRevision = {
      ...material("copy-live", "page-image-2"),
      document: {
        pages: [
          { blocks: [], id: "page-image-1", layout: "STATIC_IMAGE", title: "Long image" },
          { blocks: [], id: "page-image-2", layout: "STATIC_IMAGE", title: "Wide image" },
        ],
        schemaVersion: 1,
      },
    } satisfies LessonMaterial;
    apiMocks.fetchMaterial
      .mockResolvedValueOnce(firstRevision)
      .mockResolvedValueOnce(secondRevision);
    const { result, rerender } = renderHook(
      ({ lessonUpdatedAt }) => useLessonMaterial({
        onAssignMaterial: vi.fn(),
        session: {
          ...session,
          lessonUpdatedAt,
          materialId: "copy-live",
        },
      }),
      { initialProps: { lessonUpdatedAt: "2026-07-17T09:00:00Z" } },
    );

    await waitFor(() => expect(result.current.material).toBe(firstRevision));
    rerender({ lessonUpdatedAt: "2026-07-17T09:01:00Z" });

    await waitFor(() => expect(result.current.material).toBe(secondRevision));
    expect(apiMocks.fetchMaterial).toHaveBeenCalledTimes(2);
  });

  it("refreshes the same material in the background without showing the loader", async () => {
    let resolveRefresh: ((value: LessonMaterial) => void) | undefined;
    const first = material("copy-live", "page-1");
    apiMocks.fetchMaterial
      .mockResolvedValueOnce(first)
      .mockImplementationOnce(() => new Promise<LessonMaterial>((resolve) => {
        resolveRefresh = resolve;
      }));
    const { result, rerender } = renderHook(
      ({ lessonUpdatedAt }) => useLessonMaterial({
        onAssignMaterial: vi.fn(),
        session: { ...session, lessonUpdatedAt, materialId: "copy-live" },
      }),
      { initialProps: { lessonUpdatedAt: "2026-07-17T09:00:00Z" } },
    );
    await waitFor(() => expect(result.current.material).toBe(first));

    // A participant joining updates the lesson; the sheet must stay mounted meanwhile.
    rerender({ lessonUpdatedAt: "2026-07-17T09:01:00Z" });
    await waitFor(() => expect(apiMocks.fetchMaterial).toHaveBeenCalledTimes(2));
    expect(result.current.materialLoading).toBe(false);
    expect(result.current.material).toBe(first);

    const refreshed = material("copy-live", "page-1");
    await act(async () => resolveRefresh?.(refreshed));
    await waitFor(() => expect(result.current.material).toBe(refreshed));
    expect(result.current.materialLoading).toBe(false);
  });

  it("keeps the material when a background refresh fails", async () => {
    const first = material("copy-live", "page-1");
    apiMocks.fetchMaterial
      .mockResolvedValueOnce(first)
      .mockRejectedValueOnce(new Error("offline"));
    const { result, rerender } = renderHook(
      ({ lessonUpdatedAt }) => useLessonMaterial({
        onAssignMaterial: vi.fn(),
        session: { ...session, lessonUpdatedAt, materialId: "copy-live" },
      }),
      { initialProps: { lessonUpdatedAt: "2026-07-17T09:00:00Z" } },
    );
    await waitFor(() => expect(result.current.material).toBe(first));
    rerender({ lessonUpdatedAt: "2026-07-17T09:01:00Z" });
    await waitFor(() => expect(apiMocks.fetchMaterial).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => window.setTimeout(resolve, 0));
    expect(result.current.material).toBe(first);
    expect(result.current.materialError).toBeNull();
  });

  it("applies an uploaded image and its active page as soon as the endpoint resolves", async () => {
    const uploadedMaterial = material("copy-1", "page-image");
    apiMocks.appendImage.mockResolvedValue({
      activePageId: "page-image",
      lesson: { materialId: "copy-1" },
      material: uploadedMaterial,
    });
    const { result } = renderHook(() => useLessonMaterial({ onAssignMaterial: vi.fn(), session }));
    const file = new File(["image"], "long.png", { type: "image/png" });

    await act(async () => {
      await result.current.uploadImagePage(file);
    });

    expect(apiMocks.appendImage).toHaveBeenCalledWith("lesson-1", file, "long.png");
    expect(result.current.material).toBe(uploadedMaterial);
    expect(result.current.liveActivePageId).toBe("page-image");
    expect(result.current.selectedMaterialId).toBe("copy-1");
    expect(result.current.uploadingImagePage).toBe(false);
  });

  it("applies an uploaded HTML game and activates its page without another action", async () => {
    const uploadedMaterial = material("copy-2", "page-game");
    apiMocks.appendHtmlGame.mockResolvedValue({
      activePageId: "page-game",
      lesson: { materialId: "copy-2" },
      material: uploadedMaterial,
    });
    const { result } = renderHook(() => useLessonMaterial({ onAssignMaterial: vi.fn(), session }));
    const file = new File(["<html></html>"], "game.html", { type: "text/html" });

    await act(async () => {
      await result.current.uploadHtmlGamePage(file);
    });

    expect(apiMocks.appendHtmlGame).toHaveBeenCalledWith("lesson-1", file);
    expect(result.current.material).toBe(uploadedMaterial);
    expect(result.current.liveActivePageId).toBe("page-game");
    expect(result.current.selectedMaterialId).toBe("copy-2");
    expect(result.current.uploadingHtmlGamePage).toBe(false);
  });

  it("settles an oversized upload before calling the API and permits retry", async () => {
    const { result } = renderHook(() => useLessonMaterial({ onAssignMaterial: vi.fn(), session }));
    const oversized = { name: "large.html", size: 20 * 1024 * 1024 + 1, type: "text/html" } as File;

    await act(async () => {
      await result.current.uploadHtmlGamePage(oversized);
    });

    expect(apiMocks.appendHtmlGame).not.toHaveBeenCalled();
    expect(result.current.uploadingHtmlGamePage).toBe(false);
    expect(result.current.assignmentMessage).toContain("20");

    apiMocks.appendHtmlGame.mockResolvedValue({
      activePageId: "page-game",
      lesson: { materialId: "copy-2" },
      material: material("copy-2", "page-game"),
    });
    await act(async () => {
      await result.current.uploadHtmlGamePage(new File(["<html></html>"], "retry.html", { type: "text/html" }));
    });
    expect(apiMocks.appendHtmlGame).toHaveBeenCalledTimes(1);
  });

  it("settles upload and optimizer failures without replacing the active material", async () => {
    apiMocks.fetchMaterial.mockResolvedValue(material("current", "page-current"));
    apiMocks.appendHtmlGame
      .mockRejectedValueOnce(new ApiError(413, "HTTP_ERROR", "HTTP 413"))
      .mockRejectedValueOnce(new ApiError(0, "NETWORK_ERROR", "raw network error"))
      .mockRejectedValueOnce(new ApiError(422, "MATERIAL_HTML_GAME_IMAGE_INVALID", "internal response"))
      .mockRejectedValueOnce(new ApiError(503, "MATERIAL_HTML_GAME_OPTIMIZATION_UNAVAILABLE", "internal response"));
    const { result } = renderHook(() => useLessonMaterial({
      onAssignMaterial: vi.fn(),
      session: { ...session, materialId: "current" },
    }));
    await waitFor(() => expect(result.current.material?.id).toBe("current"));
    const file = new File(["<html></html>"], "game.html", { type: "text/html" });

    await act(async () => { await result.current.uploadHtmlGamePage(file); });
    expect(result.current.assignmentMessage).toContain("20");
    expect(result.current.material?.id).toBe("current");
    expect(result.current.uploadingHtmlGamePage).toBe(false);

    await act(async () => { await result.current.uploadHtmlGamePage(file); });
    expect(result.current.assignmentMessage).not.toContain("raw network error");
    expect(result.current.material?.id).toBe("current");
    expect(result.current.uploadingHtmlGamePage).toBe(false);

    await act(async () => { await result.current.uploadHtmlGamePage(file); });
    expect(result.current.assignmentMessage).toContain("Embedded image invalid");
    expect(result.current.material?.id).toBe("current");
    expect(result.current.uploadingHtmlGamePage).toBe(false);

    await act(async () => { await result.current.uploadHtmlGamePage(file); });
    expect(result.current.assignmentMessage).toContain("Current material was kept");
    expect(result.current.material?.id).toBe("current");
    expect(result.current.uploadingHtmlGamePage).toBe(false);
  });

  it("ignores completion from an upload attempt after unmount", async () => {
    let resolveUpload: ((value: { activePageId: string; lesson: { materialId: string }; material: LessonMaterial }) => void) | undefined;
    apiMocks.appendHtmlGame.mockImplementation(() => new Promise((resolve) => {
      resolveUpload = resolve;
    }));
    const { result, unmount } = renderHook(() => useLessonMaterial({ onAssignMaterial: vi.fn(), session }));
    const pending = result.current.uploadHtmlGamePage(new File(["<html></html>"], "game.html", { type: "text/html" }));

    unmount();
    await act(async () => {
      resolveUpload?.({ activePageId: "late", lesson: { materialId: "late" }, material: material("late", "late") });
      await pending;
    });

    expect(await pending).toBeNull();
  });

  it("keeps the active lesson material until the ready library material is explicitly assigned", async () => {
    const currentMaterial = material("current-material", "page-current");
    const readyMaterial = { ...material("ready-document", "page-document"), status: "DRAFT" } as LessonMaterial;
    apiMocks.fetchMaterial.mockResolvedValue(currentMaterial);
    documentUploadMocks.create.mockResolvedValue(readyMaterial);
    const onAssignMaterial = vi.fn();
    const { result } = renderHook(() => useLessonMaterial({
      onAssignMaterial,
      session: {
        lessonId: "lesson-1",
        lessonUpdatedAt: "2026-09-21T12:00:00Z",
        materialId: currentMaterial.id,
      } as LessonRoomSession,
    }));
    await waitFor(() => expect(result.current.material?.id).toBe(currentMaterial.id));

    await act(async () => {
      await result.current.uploadDocumentPage(new File(["pptx"], "slides.pptx", { lastModified: 42 }));
    });

    expect(result.current.material?.id).toBe(currentMaterial.id);
    expect(result.current.liveActivePageId).toBeNull();
    expect(result.current.selectedMaterialId).toBe(readyMaterial.id);
    expect(result.current.readyDocumentMaterials.map((item) => item.id)).toEqual([readyMaterial.id]);
    expect(onAssignMaterial).not.toHaveBeenCalled();
  });

  it("marks both saves of a new lesson document while keeping its prepared source untouched", async () => {
    const ready = material("new-document", "page-document");
    const input = { title: "Slides", sourceMeta: {} };
    documentUploadMocks.create.mockImplementationOnce(async ({save}) => { await save(input); await save(input, ready.id); return ready; });
    apiMocks.saveMaterial.mockResolvedValue(ready);
    const {result} = renderHook(() => useLessonMaterial({session,onAssignMaterial:vi.fn()}));
    await act(async () => { await result.current.uploadDocumentPage(new File(["pdf"], "slides.pdf")); });
    expect(apiMocks.saveMaterial).toHaveBeenNthCalledWith(1, expect.objectContaining({isLessonMaterial:true, sourceMeta:{kind:"LIVE_LESSON_CREATE",sourceLessonId:session.lessonId}}), undefined);
    expect(apiMocks.saveMaterial).toHaveBeenNthCalledWith(2, expect.objectContaining({isLessonMaterial:true}), ready.id);
    expect(input.sourceMeta).toEqual({});
  });

});
