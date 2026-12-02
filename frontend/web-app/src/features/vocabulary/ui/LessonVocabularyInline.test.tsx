// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LessonVocabularyInline } from "./LessonVocabularyInline";

const fetchVocabularyOverview = vi.fn();
const createVocabularyEntry = vi.fn();
const updateVocabularyEntry = vi.fn();
const suggestVocabularyTranslation = vi.fn();

vi.mock("../../../shared/api/playsay", () => ({
  createVocabularyEntry: (...args: unknown[]) => createVocabularyEntry(...args),
  fetchVocabularyOverview: (...args: unknown[]) => fetchVocabularyOverview(...args),
  openVocabularySocket: vi.fn().mockResolvedValue(null),
  suggestVocabularyTranslation: (...args: unknown[]) => suggestVocabularyTranslation(...args),
  updateVocabularyEntry: (...args: unknown[]) => updateVocabularyEntry(...args),
}));

vi.mock("../../../shared/i18n", () => ({
  useAppTranslation: () => ({ t: (key: string, values?: Record<string, unknown>) => (values ? `${key} ${JSON.stringify(values)}` : key) }),
}));

const entry = (id: string, sourceText: string, translation: string | null) =>
  ({ id, sourceText, translation, translationState: translation ? "CONFIRMED" : "MISSING" }) as never;

function renderInline() {
  return render(
    <LessonVocabularyInline
      ownerSubject="student-1"
      source={{ lessonId: "lesson-1", ownerSubject: "student-1", sourceType: "LESSON" }}
    />,
  );
}

describe("LessonVocabularyInline", () => {
  beforeEach(() => {
    fetchVocabularyOverview.mockReset();
    createVocabularyEntry.mockReset();
    updateVocabularyEntry.mockReset();
    suggestVocabularyTranslation.mockReset();
    suggestVocabularyTranslation.mockReturnValue(new Promise(() => undefined));
    fetchVocabularyOverview.mockResolvedValue({ lessonEntries: [entry("e1", "arrive", "прибывать")], recentEntries: [], lessonTotal: 1 });
  });
  afterEach(cleanup);

  it("asks for every lesson word and shows them", async () => {
    const view = renderInline();

    await waitFor(() => expect(view.getByText("arrive")).toBeTruthy());
    expect(fetchVocabularyOverview).toHaveBeenCalledWith("student-1", "lesson-1", 1, 200);
    expect(view.getByRole("button", { name: /vocabulary.inline.editTranslation/ }).textContent).toContain("прибывать");
  });

  it("adds five words in a row and keeps the focus in the word field", async () => {
    let created = 0;
    createVocabularyEntry.mockImplementation(async (input: { sourceText: string; translation: string }) =>
      entry(`n${++created}`, input.sourceText, input.translation));
    const view = renderInline();
    const word = view.getByLabelText("vocabulary.fields.word") as HTMLInputElement;
    const translation = view.getByLabelText("vocabulary.inline.translation") as HTMLInputElement;

    for (const [index, text] of ["one", "two", "three", "four", "five"].entries()) {
      word.focus();
      fireEvent.change(word, { target: { value: text } });
      fireEvent.keyDown(word, { key: "Enter" });
      expect(document.activeElement).toBe(translation);
      fireEvent.change(translation, { target: { value: `t-${text}` } });
      fireEvent.keyDown(translation, { key: "Enter" });
      await waitFor(() => expect(createVocabularyEntry).toHaveBeenCalledTimes(index + 1));
      await waitFor(() => expect(word.value).toBe(""));
      expect(document.activeElement).toBe(word);
    }
    expect(createVocabularyEntry.mock.calls.map(([input]) => input.sourceText)).toEqual(["one", "two", "three", "four", "five"]);
    expect(createVocabularyEntry.mock.calls[0][0]).toMatchObject({ lessonId: "lesson-1", ownerSubject: "student-1", translation: "t-one", translationState: "CONFIRMED" });
  });

  it("keeps the input after a failed add and adds the word once on retry", async () => {
    createVocabularyEntry.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(entry("n1", "late", "поздно"));
    const view = renderInline();
    const word = view.getByLabelText("vocabulary.fields.word") as HTMLInputElement;
    const translation = view.getByLabelText("vocabulary.inline.translation") as HTMLInputElement;
    fireEvent.change(word, { target: { value: "late" } });
    fireEvent.change(translation, { target: { value: "поздно" } });

    fireEvent.keyDown(translation, { key: "Enter" });
    await waitFor(() => expect(view.getByText("vocabulary.messages.saveFailed")).toBeTruthy());
    expect(word.value).toBe("late");
    expect(translation.value).toBe("поздно");

    fireEvent.keyDown(translation, { key: "Enter" });
    await waitFor(() => expect(createVocabularyEntry).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(word.value).toBe(""));
  });

  it("does not send an empty word", async () => {
    const view = renderInline();
    fireEvent.keyDown(view.getByLabelText("vocabulary.inline.translation"), { key: "Enter" });
    await act(async () => { await Promise.resolve(); });
    expect(createVocabularyEntry).not.toHaveBeenCalled();
  });

  it("saves a corrected translation in place through the lesson right", async () => {
    updateVocabularyEntry.mockResolvedValue(entry("e1", "arrive", "приезжать"));
    const view = renderInline();
    await waitFor(() => expect(view.getByText("arrive")).toBeTruthy());

    fireEvent.click(view.getByRole("button", { name: /vocabulary.inline.editTranslation/ }));
    const field = view.getByLabelText(/vocabulary.inline.translationOf/) as HTMLInputElement;
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: " приезжать " } });
    fireEvent.keyDown(field, { key: "Enter" });

    await waitFor(() => expect(updateVocabularyEntry).toHaveBeenCalledWith("e1", { translation: "приезжать", translationState: "CONFIRMED" }, "lesson-1"));
    await waitFor(() => expect(view.getByRole("button", { name: /vocabulary.inline.editTranslation/ }).textContent).toContain("приезжать"));
  });

  it("saves on blur, stores an empty translation as missing and cancels with Escape", async () => {
    updateVocabularyEntry.mockResolvedValue(entry("e1", "arrive", null));
    const view = renderInline();
    await waitFor(() => expect(view.getByText("arrive")).toBeTruthy());

    fireEvent.click(view.getByRole("button", { name: /vocabulary.inline.editTranslation/ }));
    let field = view.getByLabelText(/vocabulary.inline.translationOf/);
    fireEvent.change(field, { target: { value: "другое" } });
    fireEvent.keyDown(field, { key: "Escape" });
    fireEvent.blur(field);
    expect(updateVocabularyEntry).not.toHaveBeenCalled();
    expect(view.getByRole("button", { name: /vocabulary.inline.editTranslation/ }).textContent).toContain("прибывать");

    fireEvent.click(view.getByRole("button", { name: /vocabulary.inline.editTranslation/ }));
    field = view.getByLabelText(/vocabulary.inline.translationOf/);
    fireEvent.change(field, { target: { value: "" } });
    fireEvent.blur(field);
    await waitFor(() => expect(updateVocabularyEntry).toHaveBeenCalledWith("e1", { translation: "", translationState: "MISSING" }, "lesson-1"));
  });

  it("keeps the edited text and shows an error when saving fails", async () => {
    updateVocabularyEntry.mockRejectedValue(new Error("forbidden"));
    const view = renderInline();
    await waitFor(() => expect(view.getByText("arrive")).toBeTruthy());

    fireEvent.click(view.getByRole("button", { name: /vocabulary.inline.editTranslation/ }));
    const field = view.getByLabelText(/vocabulary.inline.translationOf/) as HTMLInputElement;
    fireEvent.change(field, { target: { value: "приезжать" } });
    fireEvent.keyDown(field, { key: "Enter" });

    await waitFor(() => expect(view.getByText("vocabulary.inline.translationSaveFailed")).toBeTruthy());
    expect((view.getByLabelText(/vocabulary.inline.translationOf/) as HTMLInputElement).value).toBe("приезжать");
  });

  it("shows the empty hint, a retryable load error and the count of words beyond the list", async () => {
    fetchVocabularyOverview.mockResolvedValueOnce({ lessonEntries: [], recentEntries: [], lessonTotal: 0 });
    let view = renderInline();
    await waitFor(() => expect(view.getByText("vocabulary.inline.empty")).toBeTruthy());
    cleanup();

    fetchVocabularyOverview.mockRejectedValueOnce(new Error("offline"));
    view = renderInline();
    await waitFor(() => expect(view.getByText("vocabulary.inline.loadFailed")).toBeTruthy());
    fireEvent.click(view.getByRole("button", { name: "vocabulary.actions.retry" }));
    await waitFor(() => expect(view.getByText("arrive")).toBeTruthy());
    cleanup();

    fetchVocabularyOverview.mockResolvedValueOnce({ lessonEntries: [entry("e1", "arrive", "прибывать")], recentEntries: [], lessonTotal: 205 });
    view = renderInline();
    await waitFor(() => expect(view.getByText(/vocabulary.inline.more/).textContent).toContain("204"));
  });

  it("opens the full lesson vocabulary dialog", async () => {
    const view = renderInline();
    fireEvent.click(view.getByRole("button", { name: "vocabulary.inline.openAll" }));
    expect(view.getByRole("dialog", { name: "vocabulary.lessonMenu.dialogTitle" })).toBeTruthy();
  });
});
