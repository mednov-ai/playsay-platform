import * as playsayApi from "../../../shared/api/playsay";
// @vitest-environment jsdom
// @vitest-environment-options { "url": "http://localhost/" }

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { AppProviders } from "../../../app/AppProviders";
import type { LessonMaterial, LessonMaterialInput, MeProfile } from "../../../shared/api/playsay";
import { i18n } from "../../../shared/i18n";
import { MaterialLibraryPanel } from "./MaterialLibraryPanel";

vi.hoisted(() => {
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      clear: () => values.clear(),
      getItem: (key: string) => values.get(key) ?? null,
      key: (index: number) => Array.from(values.keys())[index] ?? null,
      get length() { return values.size; },
      removeItem: (key: string) => values.delete(key),
      setItem: (key: string, value: string) => values.set(key, value),
    },
  });
});

const apiMocks = vi.hoisted(() => ({
  resolveExternalActivity: vi.fn(),
}));

vi.mock("../../../shared/api/playsay", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../shared/api/playsay")>()),
  fetchMaterialAssets: vi.fn().mockResolvedValue([]),
  resolveMaterialExternalActivity: apiMocks.resolveExternalActivity,
}));

describe("MaterialLibraryPanel focused editor", () => {
  afterEach(() => {
    cleanup();
    window.history.replaceState(null, "", "/");
    vi.restoreAllMocks();
  });
  beforeAll(async () => i18n.changeLanguage("ru"));

  it("opens an MCP worksheet directly when the legacy material list is empty", async () => {
    const id = "40e08dd6-4677-447f-80f3-56a124da4961";
    window.history.replaceState(null, "", `/?keep=1&mcpWorksheet=${id}`);
    const material = { ...savedMaterial({ title: "MCP shopping" } as LessonMaterialInput), id };
    vi.spyOn(playsayApi, "fetchMaterial").mockResolvedValue(material);
    renderPanel();
    expect(await screen.findByDisplayValue("MCP shopping")).toBeVisible();
    expect(playsayApi.fetchMaterial).toHaveBeenCalledWith(id);
    expect(window.location.search).toBe("?keep=1");
  });

  it("does not fetch an invalid worksheet path", async () => {
    window.history.replaceState(null, "", "/?mcpWorksheet=../profile");
    const fetch = vi.spyOn(playsayApi, "fetchMaterial");
    renderPanel();
    expect(await screen.findByText(i18n.t("mcp.worksheetFailed"))).toBeVisible();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("opens a blank focused editor and saves only after the first block is added", async () => {
    const onSave = vi.fn(async (input: LessonMaterialInput) => savedMaterial(input));

    renderPanel({ onSave });

    fireEvent.click(screen.getByRole("button", { name: "Новая" }));

    expect(screen.getByRole("heading", { name: "Начните с первого блока" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Сохранить" })).toBeDisabled();

    fireEvent.change(screen.getByRole("textbox", { name: "Название" }), { target: { value: "Travel warm-up" } });
    fireEvent.click(screen.getByRole("button", { name: "Текст" }));

    expect(screen.getByRole("button", { name: "Сохранить" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("button", { name: "Редактировать" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Текст" })).not.toBeInTheDocument();
  });

  it("inserts after the active block and exposes keyboard-accessible move controls", () => {
    const { container } = renderPanel();

    fireEvent.click(screen.getByRole("button", { name: "Новая" }));
    fireEvent.click(screen.getByRole("button", { name: "Текст" }));
    fireEvent.click(screen.getByRole("button", { name: "Видео" }));
    fireEvent.click(screen.getByRole("button", { name: "Картинка" }));

    let articles = Array.from(container.querySelectorAll("article.playsay-material-editor-block"));
    expect(articles).toHaveLength(3);
    expect(articles[1]).toHaveTextContent("Видео");
    expect(articles[2]).toHaveTextContent("Картинка");

    fireEvent.click(screen.getByRole("button", { name: "Поднять блок 3" }));

    articles = Array.from(container.querySelectorAll("article.playsay-material-editor-block"));
    expect(articles[1]).toHaveTextContent("Картинка");
    expect(articles[2]).toHaveTextContent("Видео");
  });

  it("warns before leaving a dirty card and saves with the keyboard shortcut", async () => {
    const onSave = vi.fn(async (input: LessonMaterialInput) => savedMaterial(input));
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    renderPanel({ onSave });

    fireEvent.click(screen.getByRole("button", { name: "Новая" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Название" }), { target: { value: "Speaking club" } });
    fireEvent.click(screen.getByRole("button", { name: "Говорение" }));
    fireEvent.click(screen.getByRole("button", { name: "Назад к карточкам" }));

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("Холст карточки")).toBeVisible();

    fireEvent.keyDown(document, { ctrlKey: true, key: "s" });
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("button", { name: "Редактировать" })).toBeVisible();
  });

  it("reports focused and dirty state and renders workspace navigation in the editor header", async () => {
    const onAuthoringStateChange = vi.fn();
    renderPanel({
      onAuthoringStateChange,
      workspaceNavigation: <button type="button">Разделы</button>,
    });

    fireEvent.click(screen.getByRole("button", { name: "Новая" }));
    expect(screen.getByRole("button", { name: "Разделы" })).toBeVisible();
    await waitFor(() => expect(onAuthoringStateChange).toHaveBeenCalledWith({ dirty: false, focused: true }));

    fireEvent.change(screen.getByRole("textbox", { name: "Название" }), { target: { value: "New card" } });
    await waitFor(() => expect(onAuthoringStateChange).toHaveBeenCalledWith({ dirty: true, focused: true }));
  });

  it("stores a teacher-confirmed YouTube duration and clears it when the URL changes", async () => {
    const onSave = vi.fn(async (input: LessonMaterialInput) => savedMaterial(input));
    renderPanel({ onSave });

    fireEvent.click(screen.getByRole("button", { name: "Новая" }));
    fireEvent.click(screen.getByRole("button", { name: "Видео" }));

    const duration = screen.getByLabelText("Полная длительность (м:сс)");
    fireEvent.change(duration, { target: { value: "3:42" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Аудио на английском" }));

    expect(screen.getByRole("status")).toBeVisible();

    fireEvent.change(screen.getByLabelText("Ссылка"), {
      target: { value: "https://www.youtube.com/watch?v=_TGPrAdUaTY" },
    });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();

    fireEvent.change(screen.getByRole("textbox", { name: "Название" }), { target: { value: "YouTube lesson" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));

    const savedDocument = onSave.mock.calls[0]?.[0].document as {
      pages: Array<{ blocks: Array<{ videoMeta?: unknown }> }>;
    };
    expect(savedDocument.pages[0]?.blocks[0]?.videoMeta).toBeUndefined();
  });
  it("recovers missing metadata through manual save, reopen and retry", async () => {
    let savedInput: LessonMaterialInput | undefined;
    const playback = vi.spyOn(playsayApi, "createMaterialVideoPlayback").mockImplementation(async () => {
      const block = (savedInput?.document as { pages: Array<{ blocks: Array<{ videoMeta?: { durationSeconds?: number; language?: string } }> }> }).pages[0].blocks[0];
      return { materialId: "material-1", blockId: "video-1", mode: "EMBED", embedUrl: "https://www.youtube-nocookie.com/embed/5l-fo-d0gt8?rel=0",
        reason: block.videoMeta?.durationSeconds === 222 && block.videoMeta.language === "en" ? undefined : "YOUTUBE_METADATA_MISSING" };
    });
    const onSave = vi.fn(async (input: LessonMaterialInput) => { savedInput = input; return savedMaterial(input); });
    renderPanel({ onSave });
    fireEvent.click(screen.getByRole("button", { name: "Новая" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Название" }), { target: { value: "Recovery video" } });
    fireEvent.click(screen.getByRole("button", { name: "Видео" }));
    fireEvent.change(screen.getByLabelText("Ссылка"), { target: { value: "https://youtu.be/5l-fo-d0gt8" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    fireEvent.click(await screen.findByRole("button", { name: "Указать длительность" }));
    const duration = screen.getByLabelText("Полная длительность (м:сс)");
    expect(duration).toBeVisible();
    fireEvent.change(duration, { target: { value: "3:42" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Аудио на английском" }));
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(playback.mock.calls.length).toBeGreaterThanOrEqual(2));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Указать длительность" })).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Редактировать" }));
    expect(screen.getByLabelText("Полная длительность (м:сс)")).toHaveValue("3:42");
    expect(screen.getByRole("checkbox", { name: "Аудио на английском" })).toBeChecked();
  });

  it("classifies and saves LiveWorksheets 710637 with retryable status", async () => {
    apiMocks.resolveExternalActivity.mockResolvedValue({
      host: "liveworksheets.com",
      normalizedUrl: "https://www.liveworksheets.com/worksheet/en/english-second-language-esl/710637",
      provider: "LIVEWORKSHEETS",
      supportLevel: "GUARANTEED",
      warningCode: null,
    });
    const onSave = vi.fn(async (input: LessonMaterialInput) => savedMaterial(input));
    renderPanel({ onSave });

    fireEvent.click(screen.getByRole("button", { name: "Новая" }));
    fireEvent.click(screen.getByRole("button", { name: "Внешнее задание" }));
    fireEvent.change(screen.getByRole("textbox", { name: /Ссылка на задание/ }), {
      target: { value: "https://www.liveworksheets.com/worksheet/en/english-second-language-esl/710637" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Проверить ссылку" }));

    await waitFor(() => expect(apiMocks.resolveExternalActivity).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(screen.getByText(/Поддерживаемый сайт: LIVEWORKSHEETS/)).toBeVisible();
  });

  it("guides guaranteed providers away from URL import without calling the importer", async () => {
    const onDraftFromUrl = vi.fn().mockResolvedValue(null);
    render(
      <AppProviders>
        <MaterialLibraryPanel
          courses={[]}
          disabled={false}
          lessons={{}}
          loading={false}
          materials={[]}
          message={null}
          onArchive={vi.fn()}
          onDraft={vi.fn().mockResolvedValue(null)}
          onDraftFromUrl={onDraftFromUrl}
          onGenerateImages={vi.fn().mockResolvedValue(null)}
          onLinkLesson={vi.fn()}
          onRefresh={vi.fn()}
          onSave={vi.fn().mockResolvedValue(null)}
          onSuggestAcceptedAnswers={vi.fn().mockResolvedValue(null)}
          onUpdateAsset={vi.fn().mockResolvedValue(null)}
          profile={{ roles: ["TEACHER"] } as MeProfile}
        />
      </AppProviders>,
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Внешняя страница" }), {
      target: { value: "https://www.liveworksheets.com/worksheet/en/english-second-language-esl/710637" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Черновик из ссылки" }));

    expect(onDraftFromUrl).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("Внешнее задание");
  });

  it("rejects an oversized HTML game before creating a material and leaves upload retry available", async () => {
    const onSave = vi.fn(async (input: LessonMaterialInput) => savedMaterial(input));
    const { container } = renderPanel({ onSave });
    fireEvent.click(screen.getByRole("button", { name: "Новая" }));
    fireEvent.click(screen.getByRole("button", { name: "HTML-игра" }));
    const input = container.querySelector<HTMLInputElement>('input[type="file"][accept="text/html,.html"]');
    expect(input).not.toBeNull();
    const oversized = new File(["x"], "large.html", { type: "text/html" });
    Object.defineProperty(oversized, "size", { value: 20 * 1024 * 1024 + 1 });

    fireEvent.change(input!, { target: { files: [oversized] } });

    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("20 МБ"));
    expect(onSave).not.toHaveBeenCalled();
    expect(input).toBeEnabled();
  });
});

function renderPanel({
  onSave = vi.fn(async (input: LessonMaterialInput) => savedMaterial(input)),
  onAuthoringStateChange,
  workspaceNavigation,
}: {
  onSave?: (input: LessonMaterialInput, materialId?: string) => Promise<LessonMaterial | null>;
  onAuthoringStateChange?: (state: { dirty: boolean; focused: boolean }) => void;
  workspaceNavigation?: ReactNode;
} = {}) {
  return render(
    <AppProviders>
      <MaterialLibraryPanel
        courses={[]}
        disabled={false}
        lessons={{}}
        loading={false}
        materials={[]}
        message={null}
        onArchive={vi.fn()}
        onDraft={vi.fn().mockResolvedValue(null)}
        onDraftFromUrl={vi.fn().mockResolvedValue(null)}
        onGenerateImages={vi.fn().mockResolvedValue(null)}
        onLinkLesson={vi.fn()}
        onRefresh={vi.fn()}
        onSave={onSave}
        onAuthoringStateChange={onAuthoringStateChange}
        onSuggestAcceptedAnswers={vi.fn().mockResolvedValue(null)}
        onUpdateAsset={vi.fn().mockResolvedValue(null)}
        profile={{
          email: "teacher@example.test",
          name: "Teacher",
          roles: ["TEACHER"],
          subject: "teacher-1",
          username: "teacher",
        } as MeProfile}
        workspaceNavigation={workspaceNavigation}
      />
    </AppProviders>,
  );
}

function savedMaterial(input: LessonMaterialInput): LessonMaterial {
  const now = "2026-07-18T12:00:00.000Z";
  return {
    ageBand: input.ageBand ?? null,
    blockCount: Array.isArray((input.document as { pages?: Array<{ blocks?: unknown[] }> } | null)?.pages)
      ? ((input.document as { pages: Array<{ blocks?: unknown[] }> }).pages[0]?.blocks?.length ?? 0)
      : 0,
    cefrLevel: input.cefrLevel ?? "A2",
    createdAt: now,
    description: input.description ?? null,
    document: input.document ?? {},
    estimatedDurationMin: input.estimatedDurationMin ?? null,
    id: "material-1",
    language: input.language ?? "en",
    ownerTeacherName: "Teacher",
    ownerTeacherSubject: "teacher-1",
    ownerTeacherUserId: null,
    scoringRubric: input.scoringRubric ?? {},
    skillTags: input.skillTags ?? [],
    sourceMeta: input.sourceMeta ?? {},
    status: input.status ?? "DRAFT",
    title: input.title,
    topicTags: input.topicTags ?? [],
    updatedAt: now,
    visibility: input.visibility ?? "PRIVATE",
  };
}
