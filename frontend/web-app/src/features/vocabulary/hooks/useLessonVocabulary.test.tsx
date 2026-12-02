// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLessonVocabulary } from "./useLessonVocabulary";

const fetchVocabularyOverview = vi.fn();
const sockets: FakeSocket[] = [];

class FakeSocket {
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  sent: unknown[] = [];
  closed = false;
  send(data: string) { this.sent.push(JSON.parse(data)); }
  close() { if (this.closed) return; this.closed = true; this.onclose?.(); }
  emit(message: unknown) { this.onmessage?.({ data: JSON.stringify(message) }); }
}

vi.mock("../../../shared/api/playsay", () => ({
  fetchVocabularyOverview: (...args: unknown[]) => fetchVocabularyOverview(...args),
  openVocabularySocket: () => {
    const socket = new FakeSocket();
    sockets.push(socket);
    return Promise.resolve(socket);
  },
}));

const entry = (id: string, translation = "t") => ({ id, sourceText: id, translation }) as never;

describe("useLessonVocabulary", () => {
  beforeEach(() => {
    sockets.length = 0;
    fetchVocabularyOverview.mockReset();
    fetchVocabularyOverview.mockResolvedValue({ lessonEntries: [entry("a")], recentEntries: [], lessonTotal: 1 });
  });
  afterEach(() => vi.useRealTimers());

  const props = { enabled: true, lessonId: "lesson-1", lessonLimit: 200, limit: 1, ownerSubject: "student-1" };

  it("loads every lesson word and subscribes to the learner in this lesson", async () => {
    const { result } = renderHook(() => useLessonVocabulary(props));

    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(fetchVocabularyOverview).toHaveBeenCalledWith("student-1", "lesson-1", 1, 200);
    expect(result.current.lessonEntries.map((item) => item.id)).toEqual(["a"]);
    expect(result.current.lessonTotal).toBe(1);
    await waitFor(() => expect(sockets).toHaveLength(1));
    act(() => sockets[0].onopen?.());
    expect(sockets[0].sent).toEqual([{ type: "vocabulary.subscribe", ownerSubject: "student-1", lessonId: "lesson-1" }]);
  });

  it("reloads after a change of the learner's words and ignores another learner", async () => {
    const { result } = renderHook(() => useLessonVocabulary(props));
    await waitFor(() => expect(sockets).toHaveLength(1));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    fetchVocabularyOverview.mockResolvedValue({ lessonEntries: [entry("b"), entry("a")], recentEntries: [], lessonTotal: 2 });

    act(() => sockets[0].emit({ type: "vocabulary.entry.created", ownerSubject: "student-2", entry: entry("x") }));
    expect(fetchVocabularyOverview).toHaveBeenCalledTimes(1);

    act(() => sockets[0].emit({ type: "vocabulary.entry.created", ownerSubject: "student-1", entry: entry("b") }));
    await waitFor(() => expect(result.current.lessonEntries.map((item) => item.id)).toEqual(["b", "a"]));
    expect(result.current.changedEntryId).toBe("b");
  });

  it("reconnects after the socket closes and subscribes again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { result } = renderHook(() => useLessonVocabulary(props));
    await waitFor(() => expect(sockets).toHaveLength(1));

    act(() => sockets[0].close());
    expect(result.current.reconnecting).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(2_100); });
    await waitFor(() => expect(sockets).toHaveLength(2));
    act(() => sockets[1].onopen?.());
    expect(result.current.reconnecting).toBe(false);
    expect(sockets[1].sent).toHaveLength(1);
  });

  it("shows a confirmed translation at once", async () => {
    const { result } = renderHook(() => useLessonVocabulary(props));
    await waitFor(() => expect(result.current.loaded).toBe(true));

    act(() => result.current.replaceEntry(entry("a", "новый")));

    expect(result.current.lessonEntries[0].translation).toBe("новый");
  });

  it("keeps a load error apart from an empty list", async () => {
    fetchVocabularyOverview.mockRejectedValue(new Error("offline"));
    const { result } = renderHook(() => useLessonVocabulary(props));

    await waitFor(() => expect(result.current.loadError).toBe(true));
    expect(result.current.loaded).toBe(false);
  });

  it("neither loads nor subscribes while disabled", async () => {
    renderHook(() => useLessonVocabulary({ ...props, enabled: false }));
    await Promise.resolve();

    expect(fetchVocabularyOverview).not.toHaveBeenCalled();
    expect(sockets).toHaveLength(0);
  });
});
