// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { VocabularyDashboard, VocabularyPracticeSession } from "../../../shared/api/playsay";
import { VocabularyTodayCard } from "./VocabularyTodayCard";

const { start, preview, openWords } = vi.hoisted(() => ({ start: vi.fn(), preview: vi.fn(), openWords: vi.fn() }));
vi.mock("../../../shared/api/playsay", () => ({ startSelfVocabularyPractice: start, previewRecommendedVocabularyPractice: preview }));
vi.mock("../../../shared/i18n", () => ({
  useAppTranslation: () => ({ t: (key: string, values?: object) => values ? `${key} ${JSON.stringify(values)}` : key, i18n: { resolvedLanguage: "en" } }),
}));
beforeEach(() => { start.mockReset(); preview.mockReset(); preview.mockRejectedValue(new Error("offline")); });
afterEach(cleanup);

function dashboard(values: Partial<VocabularyDashboard>, words = 1): VocabularyDashboard {
  const entries = Array.from({ length: words }, (_, index) => ({
    entry: { id: `entry-${index}`, practicePaused: false, translation: "сад" },
    skills: [{ available: true, dueAt: "2026-12-30T10:00:00Z", lastPracticedAt: "2026-12-28T10:00:00Z" }, { available: true, dueAt: "2020-01-01T10:00:00Z" }],
  }));
  return { dueCount: 0, newCount: 0, totalCount: words, entries, ...values } as unknown as VocabularyDashboard;
}
function mount(value: VocabularyDashboard, activeSession?: VocabularyPracticeSession) {
  const onStart = vi.fn();
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><VocabularyTodayCard activeSession={activeSession} dashboard={value} onOpenWords={openWords} onStart={onStart} /></QueryClientProvider>);
  return onStart;
}

it("starts the recommended practice with one press", async () => {
  start.mockResolvedValue({ sessions: [{ id: "session-1" }] });
  preview.mockResolvedValue({ estimatedMinutes: 6, owners: [{ selectedCount: 10 }] });
  const onStart = mount(dashboard({ dueCount: 7, newCount: 20 }));
  expect(screen.getByText('vocabulary.today.counts {"due":7,"fresh":20}')).toBeInTheDocument();
  expect(await screen.findByText('vocabulary.today.estimate {"words":10,"minutes":6}')).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "vocabulary.today.start" }));

  await waitFor(() => expect(onStart).toHaveBeenCalledWith({ id: "session-1" }));
  expect(start).toHaveBeenCalledWith({ mode: "BALANCED", selection: { maxNewItems: 3, sources: ["DUE", "NEW"] }, wordLimit: 10 });
});

it("continues an unfinished practice without creating another one", () => {
  const active = { id: "session-2", completedItems: 2, totalItems: 9 } as VocabularyPracticeSession;
  const onStart = mount(dashboard({ dueCount: 7 }), active);
  fireEvent.click(screen.getByRole("button", { name: "vocabulary.today.continue" }));
  expect(onStart).toHaveBeenCalledWith(active);
  expect(start).not.toHaveBeenCalled();
});

it("tells the learner the day is done, when to return, and still allows extra practice", async () => {
  start.mockRejectedValue(new Error("offline"));
  mount(dashboard({}));
  expect(screen.getByText("vocabulary.today.done")).toBeInTheDocument();
  expect(screen.getByText(/December 30, 2026/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "vocabulary.today.extra" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("vocabulary.practice.errors.start");
  expect(start.mock.calls[0][0].selection.sources).toEqual(["FULL_DICTIONARY"]);
});

it("invites the learner to add a word or a translation instead of offering an empty practice", () => {
  mount(dashboard({}, 0));
  expect(screen.getByText("vocabulary.today.noWords")).toBeInTheDocument();
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
  cleanup();
  mount(dashboard({ totalCount: 3 }, 0));
  expect(screen.getByText("vocabulary.today.needsTranslation")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "vocabulary.today.openWords" }));
  expect(openWords).toHaveBeenCalled();
});
