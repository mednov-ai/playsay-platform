// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render as renderBare, screen, waitFor } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VocabularyPracticeSession } from "../../../shared/api/playsay";
import { VocabularyPracticePlayer } from "./VocabularyPracticePlayer";

const revealVocabularyPracticeItem = vi.fn();
const recordVocabularyAttempt = vi.fn();
const fetchVocabularyPracticeSession = vi.fn();
const fetchVocabularyPracticeSummary = vi.fn();
const fetchVocabularyMediaBlob = vi.fn();

function render(ui: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return renderBare(ui, { wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
}

vi.mock("../../../shared/api/playsay", () => ({
  isApiStatus: () => false,
  fetchVocabularyMediaBlob: (...args: unknown[]) => fetchVocabularyMediaBlob(...args),
  fetchVocabularyPracticeSummary: (...args: unknown[]) => fetchVocabularyPracticeSummary(...args),
  fetchVocabularyPracticeSession: (...args: unknown[]) => fetchVocabularyPracticeSession(...args),
  recordVocabularyAttempt: (...args: unknown[]) => recordVocabularyAttempt(...args),
  revealVocabularyPracticeItem: (...args: unknown[]) => revealVocabularyPracticeItem(...args),
}));

vi.mock("../../../shared/i18n", () => ({
  useAppTranslation: () => ({ t: (key: string) => key, i18n: { resolvedLanguage: "en" } }),
}));

afterEach(cleanup);

beforeEach(() => {
  revealVocabularyPracticeItem.mockReset();
  revealVocabularyPracticeItem.mockResolvedValue({ itemId: "item-1", expectedAnswer: "устойчивый" });
  recordVocabularyAttempt.mockReset();
  fetchVocabularyPracticeSession.mockReset();
  fetchVocabularyMediaBlob.mockReset();
  fetchVocabularyPracticeSummary.mockReset();
  fetchVocabularyPracticeSummary.mockResolvedValue({ sessionId: "session-1", correctCount: 0, attemptCount: 0, words: [] });
});

describe("VocabularyPracticePlayer", () => {
  it("retains corrective feedback through parent updates including the final answer", async () => {
    const initial = { ...session({ exerciseType: "FORM_INPUT", prompt: "Write steady" }), totalItems: 2 };
    function Parent() {
      const [value, setValue] = useState(initial);
      return <VocabularyPracticePlayer initialSession={value} onSessionChange={setValue} />;
    }
    recordVocabularyAttempt.mockResolvedValueOnce({ correct: false, expectedAnswer: "steady", session: {
      ...initial, revision: 1, completedItems: 1, currentItem: { ...initial.currentItem!, id: "item-2", prompt: "Next" },
    }}).mockResolvedValueOnce({ correct: true, expectedAnswer: "done", session: {
      ...initial, revision: 2, completedItems: 2, currentItem: null, status: "COMPLETED",
    }});
    render(<Parent />);
    fireEvent.change(screen.getByLabelText("vocabulary.practice.answerLabel"), { target: { value: "wrong" } });
    fireEvent.click(screen.getByText("vocabulary.practice.actions.check"));
    await waitFor(() => expect(screen.getByText("steady")).toBeInTheDocument());
    expect(screen.queryByText("Next")).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("vocabulary.practice.actions.continue"));
    fireEvent.change(screen.getByLabelText("vocabulary.practice.answerLabel"), { target: { value: "done" } });
    fireEvent.click(screen.getByText("vocabulary.practice.actions.check"));
    await waitFor(() => expect(screen.getByText("vocabulary.practice.actions.continue")).toBeInTheDocument());
    expect(screen.queryByText("vocabulary.practice.complete.title")).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("vocabulary.practice.actions.continue"));
    expect(screen.getByText("vocabulary.practice.complete.title")).toBeInTheDocument();
  });

  it("blocks repeated form submissions while pending", () => {
    recordVocabularyAttempt.mockImplementation(() => new Promise(() => {}));
    render(<VocabularyPracticePlayer initialSession={session({ exerciseType: "FORM_INPUT" })} />);
    const input = screen.getByLabelText("vocabulary.practice.answerLabel");
    fireEvent.change(input, { target: { value: "steady" } });
    fireEvent.submit(input.closest("form")!);
    fireEvent.submit(input.closest("form")!);
    expect(recordVocabularyAttempt).toHaveBeenCalledTimes(1);
  });

  it("keeps a draft on same-item hints and ignores old revisions", () => {
    const initial = session({ exerciseType: "FORM_INPUT" });
    const { rerender } = render(<VocabularyPracticePlayer initialSession={initial} />);
    fireEvent.change(screen.getByLabelText("vocabulary.practice.answerLabel"), { target: { value: "draft" } });
    rerender(<VocabularyPracticePlayer initialSession={{ ...initial, revision: 2, teacherHint: "hint" }} />);
    expect(screen.getByLabelText("vocabulary.practice.answerLabel")).toHaveValue("draft");
    rerender(<VocabularyPracticePlayer initialSession={{ ...initial, revision: 1 }} />);
    expect(screen.getByText("vocabulary.practice.teacherHint")).toBeInTheDocument();
  });

  it("reveals a flashcard answer only through the authorized reveal request", async () => {
    render(<VocabularyPracticePlayer initialSession={session({
      exerciseType: "FLASHCARD",
      prompt: "steady",
      content: { type: "FLASHCARD" },
    })} />);

    expect(screen.queryByText("устойчивый")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "vocabulary.practice.actions.reveal" }));

    await waitFor(() => expect(revealVocabularyPracticeItem).toHaveBeenCalledWith("session-1", "item-1"));
    expect(screen.getByText("устойчивый")).toBeInTheDocument();
  });

  it("builds and removes matching pairs with ordinary accessible buttons", () => {
    render(<VocabularyPracticePlayer initialSession={session({
      entryId: null,
      exerciseType: "MATCHING",
      prompt: "",
      content: {
        type: "MATCHING",
        left: [{ id: "l0", label: "cat" }, { id: "l1", label: "dog" }],
        right: [{ id: "r1", label: "собака" }, { id: "r0", label: "кот" }],
      },
    })} />);

    fireEvent.click(screen.getByRole("button", { name: "cat" }));
    fireEvent.click(screen.getByRole("button", { name: "кот" }));

    expect(screen.getAllByRole("button", { name: "vocabulary.practice.matching.remove" })).toHaveLength(2);
    fireEvent.click(screen.getAllByRole("button", { name: "vocabulary.practice.matching.remove" })[0]);
    expect(screen.getByRole("button", { name: "cat" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "кот" }));
    fireEvent.click(screen.getByRole("button", { name: "dog" }));
    fireEvent.click(screen.getByRole("button", { name: "cat" }));
    fireEvent.click(screen.getByRole("button", { name: "собака" }));
    recordVocabularyAttempt.mockImplementation(() => new Promise(() => {}));
    fireEvent.click(screen.getByRole("button", { name: "vocabulary.practice.actions.check" }));
    expect(recordVocabularyAttempt.mock.calls[0][1].answer).toBe("l0:r1|l1:r0");
  });

  it("shows matching labels after a lost final response instead of internal pair IDs", async () => {
    const initial = session({ exerciseType: "MATCHING", content: {
      type: "MATCHING", left: [{ id: "left-id", label: "cat" }], right: [{ id: "right-id", label: "кот" }],
    } });
    const completed = { ...initial, revision: 1, currentItem: null, status: "COMPLETED" as const, completedItems: 1 };
    recordVocabularyAttempt.mockRejectedValueOnce(new Error("response lost"))
      .mockResolvedValueOnce({ correct: true, expectedAnswer: "left-id:right-id", session: completed });
    fetchVocabularyPracticeSession.mockResolvedValue(completed);
    render(<VocabularyPracticePlayer initialSession={initial} />);
    fireEvent.click(screen.getByRole("button", { name: "cat" }));
    fireEvent.click(screen.getByRole("button", { name: "кот" }));
    fireEvent.click(screen.getByText("vocabulary.practice.actions.check"));
    await waitFor(() => expect(screen.getByText("vocabulary.practice.actions.retry")).toBeInTheDocument());
    fireEvent.click(screen.getByText("vocabulary.practice.actions.retry"));
    await waitFor(() => expect(screen.getByText("cat ↔ кот")).toBeInTheDocument());
    expect(screen.queryByText("left-id:right-id")).not.toBeInTheDocument();
    expect(screen.getByText("vocabulary.practice.actions.continue")).toBeInTheDocument();
  });

  it("uses phrase chips once and lets the learner remove one chip", () => {
    render(<VocabularyPracticePlayer initialSession={session({
      exerciseType: "PHRASE_BUILDER",
      prompt: "береги себя",
      content: {
        type: "PHRASE_BUILDER",
        tokens: [{ id: "p1", label: "care" }, { id: "p0", label: "take" }],
      },
    })} />);

    const take = screen.getByRole("button", { name: "take" });
    fireEvent.click(take);
    expect(take).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "vocabulary.practice.phrase.remove" }));
    expect(take).toBeEnabled();
  });

  it("reuses the attempt id after a reconnect so the backend can deduplicate", async () => {
    const initial = session({ exerciseType: "FORM_INPUT", prompt: "Write steady", skill: "FORM" });
    recordVocabularyAttempt.mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ correct: true, expectedAnswer: "steady", session: { ...initial, revision: 1 } });
    fetchVocabularyPracticeSession.mockResolvedValue(initial);
    render(<VocabularyPracticePlayer initialSession={initial} />);

    fireEvent.change(screen.getByLabelText("vocabulary.practice.answerLabel"), { target: { value: "steady" } });
    fireEvent.click(screen.getByRole("button", { name: "vocabulary.practice.actions.check" }));
    await waitFor(() => expect(fetchVocabularyPracticeSession).toHaveBeenCalledWith("session-1"));
    fireEvent.click(screen.getByRole("button", { name: "vocabulary.practice.actions.retry" }));
    await waitFor(() => expect(recordVocabularyAttempt).toHaveBeenCalledTimes(2));

    expect(recordVocabularyAttempt.mock.calls[0][1].clientAttemptId)
      .toBe(recordVocabularyAttempt.mock.calls[1][1].clientAttemptId);
  });

  it("prevents a duplicate submit while the first answer is pending and announces progress", async () => {
    let resolveAttempt: ((value: unknown) => void) | undefined;
    recordVocabularyAttempt.mockImplementation(() => new Promise((resolve) => { resolveAttempt = resolve; }));
    render(<VocabularyPracticePlayer initialSession={session({ exerciseType: "FORM_INPUT", prompt: "Write steady", skill: "FORM" })} />);

    expect(screen.getByText("vocabulary.practice.progress").parentElement).toHaveAttribute("aria-live", "polite");
    fireEvent.change(screen.getByLabelText("vocabulary.practice.answerLabel"), { target: { value: "steady" } });
    const submit = screen.getByRole("button", { name: "vocabulary.practice.actions.check" });
    fireEvent.click(submit);
    fireEvent.click(submit);

    expect(recordVocabularyAttempt).toHaveBeenCalledTimes(1);
    resolveAttempt?.({
      attemptId: "attempt-1",
      correct: true,
      expectedAnswer: "steady",
      rating: "GOOD",
      session: { ...session({}), attemptCount: 1, completedItems: 1, correctCount: 1, currentItem: null, status: "COMPLETED" },
    });
    await waitFor(() => expect(screen.getByText("vocabulary.practice.actions.continue")).toBeInTheDocument());
    fireEvent.click(screen.getByText("vocabulary.practice.actions.continue"));
    expect(screen.getByText("vocabulary.practice.complete.title")).toBeInTheDocument();
  });

  const garden = { entryId: "entry-1", sourceText: "garden", translation: "сад", example: "A big garden.", exampleTranslation: "Большой сад." };

  it("introduces a new word without grading it and moves straight on", async () => {
    const initial = { ...session({ word: garden }), totalItems: 2 };
    recordVocabularyAttempt.mockResolvedValue({ correct: true, verdict: "CORRECT", expectedAnswer: "сад", session: {
      ...initial, revision: 1, completedItems: 1, currentItem: { ...session({ exerciseType: "FORM_INPUT", prompt: "мост" }).currentItem!, id: "item-2" },
    } });
    render(<VocabularyPracticePlayer initialSession={initial} />);

    expect(screen.getByText("garden")).toBeInTheDocument();
    expect(screen.getByText("Большой сад.")).toBeInTheDocument();
    expect(screen.queryByText("vocabulary.practice.actions.reveal")).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("vocabulary.practice.introduction.next"));

    expect(await screen.findByText("мост")).toBeInTheDocument();
    expect(screen.queryByText("vocabulary.practice.actions.continue")).not.toBeInTheDocument();
  });

  it.each([
    ["ALMOST", "gardn", "vocabulary.practice.feedback.almost", "gardn"],
    ["INCORRECT", "", "vocabulary.practice.feedback.again", "vocabulary.practice.feedback.noAnswer"],
  ])("explains a %s answer with the learner's own text and keeps the picture optional", async (verdict, submittedAnswer, title, shown) => {
    fetchVocabularyMediaBlob.mockRejectedValue(new Error("storage"));
    const initial = session({ exerciseType: "FORM_INPUT", prompt: "сад" });
    recordVocabularyAttempt.mockResolvedValue({ correct: verdict === "ALMOST", verdict, submittedAnswer, expectedAnswer: "garden",
      word: { ...garden, image: { contentUrl: "/image", altText: {} } }, session: { ...initial, revision: 1 } });
    render(<VocabularyPracticePlayer initialSession={initial} />);
    fireEvent.click(screen.getByText("vocabulary.practice.actions.dontKnow"));

    expect(await screen.findByText(title)).toBeInTheDocument();
    expect(recordVocabularyAttempt.mock.calls[0][1]).toMatchObject({ answer: "", rating: "AGAIN" });
    expect(screen.getByText(shown)).toBeInTheDocument();
    expect(screen.getByText("A big garden.")).toBeInTheDocument();
    await waitFor(() => expect(fetchVocabularyMediaBlob).toHaveBeenCalled());
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    const next = screen.getByText("vocabulary.practice.actions.continue");
    expect(next).toHaveFocus();
    expect(fireEvent.keyDown(next, { key: "Enter", repeat: true })).toBe(false);
    expect(fireEvent.keyDown(next, { key: "Enter" })).toBe(true);
  });

  it("names the wrong pairs in words", async () => {
    const initial = session({ exerciseType: "MATCHING", content: { type: "MATCHING",
      left: [{ id: "l0", label: "cat" }, { id: "l1", label: "dog" }], right: [{ id: "r0", label: "кот" }, { id: "r1", label: "собака" }] } });
    recordVocabularyAttempt.mockResolvedValue({ correct: false, verdict: "INCORRECT", expectedAnswer: "l0:r0|l1:r1",
      submittedAnswer: "l0:r1|l1:r0", incorrectPairIds: ["l0", "l1"], session: { ...initial, revision: 1 } });
    render(<VocabularyPracticePlayer initialSession={initial} />);
    for (const name of ["cat", "собака", "dog", "кот"]) fireEvent.click(screen.getByRole("button", { name }));
    fireEvent.click(screen.getByText("vocabulary.practice.actions.check"));

    expect((await screen.findByText("cat ↔ кот")).closest("li")).toHaveTextContent("vocabulary.practice.feedback.submitted собака");
  });

  it("measures only visible time and keeps the measurement when the request is retried", async () => {
    let now = 1_000;
    let visibility: DocumentVisibilityState = "visible";
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    const visible = vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
    const initial = session({ exerciseType: "FORM_INPUT" });
    fetchVocabularyPracticeSession.mockResolvedValue(initial);
    recordVocabularyAttempt.mockRejectedValue(new Error("offline"));
    render(<VocabularyPracticePlayer initialSession={initial} />);
    now += 3_000;
    visibility = "hidden";
    fireEvent(document, new Event("visibilitychange"));
    now += 600_000;
    visibility = "visible";
    fireEvent(document, new Event("visibilitychange"));
    now += 2_000;
    fireEvent.click(screen.getByText("vocabulary.practice.actions.dontKnow"));
    fireEvent.click(await screen.findByText("vocabulary.practice.actions.retry"));
    await waitFor(() => expect(recordVocabularyAttempt).toHaveBeenCalledTimes(2));

    expect(recordVocabularyAttempt.mock.calls.map((call) => call[1].durationMs)).toEqual([5_000, 5_000]);
    clock.mockRestore();
    visible.mockRestore();
  });

  it("shows difficult words after reopening a finished session and repeats only them", async () => {
    fetchVocabularyPracticeSummary.mockResolvedValue({ sessionId: "session-1", correctCount: 1, attemptCount: 2, nextReviewAt: "2026-12-29T10:00:00Z", words: [
      { entryId: "entry-1", sourceText: "garden", translation: "сад", difficult: true },
      { entryId: "entry-2", sourceText: "bridge", translation: "мост", difficult: false },
    ] });
    const onRepeat = vi.fn();
    render(<VocabularyPracticePlayer
      initialSession={{ ...session({}), currentItem: null, completedItems: 1, status: "COMPLETED" }}
      summaryActions={{ failed: false, onFinish: vi.fn(), onRepeat, pending: false }}
    />);

    fireEvent.click(await screen.findByText("vocabulary.practice.complete.repeat"));
    expect(onRepeat).toHaveBeenCalledWith(["entry-1"]);
    expect(screen.getByText("vocabulary.practice.complete.nextReview")).toBeInTheDocument();
    expect(screen.getByText("bridge")).toBeInTheDocument();
  });

  it.each([["MEANING_CHOICE", true], ["FORM_INPUT", false], ["CONTEXT_GAP", false]] as const)(
    "offers sound in %s before the answer only when the word is already visible", (exerciseType, audible) => {
      render(<VocabularyPracticePlayer initialSession={session({ exerciseType })} />);
      expect(screen.queryAllByRole("button", { name: "vocabulary.practice.word.listen" })).toHaveLength(audible ? 1 : 0);
    },
  );
});

function session(item: Partial<NonNullable<VocabularyPracticeSession["currentItem"]>>): VocabularyPracticeSession {
  return {
    attemptCount: 0,
    completedItems: 0,
    correctCount: 0,
    currentItem: {
      affectsSchedule: false,
      content: { type: "FLASHCARD" },
      entryId: "entry-1",
      exerciseType: "FLASHCARD",
      id: "item-1",
      options: [],
      position: 0,
      prompt: "steady",
      schemaVersion: 2,
      skill: "MEANING",
      ...item,
    },
    helpRequested: false,
    id: "session-1",
    ownerSubject: "student-1",
    revision: 0,
    status: "NOT_STARTED",
    totalItems: 1,
    updatedAt: "2026-07-29T10:00:00Z",
  };
}
