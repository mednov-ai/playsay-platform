// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HTML_GAME_ACTIVITY_EVENT } from "../../materials/ui/blocks/HtmlGameFrame";
import { useHomeworkAttemptSignals } from "./useHomeworkAttemptSignals";

const api = vi.hoisted(() => ({
  openMyHomeworkAttempt: vi.fn(),
  signalMyHomeworkAttempt: vi.fn(),
}));
vi.mock("../../../shared/api/playsay", () => api);
vi.mock("../../materials/ui/blocks/HtmlGameFrame", () => ({ HTML_GAME_ACTIVITY_EVENT: "playsay:html-game-activity" }));

function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, value: state });
}

async function mount(assignmentId: string | null = "a1") {
  const view = renderHook(({ id }) => useHomeworkAttemptSignals(id), { initialProps: { id: assignmentId } });
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  return view;
}

describe("useHomeworkAttemptSignals", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setVisibility("visible");
    api.openMyHomeworkAttempt.mockReset().mockResolvedValue({
      sessionId: "s1", signalIntervalSeconds: 15, idleTimeoutSeconds: 60, gameThresholdSeconds: 30, activeSeconds: 4, gameActiveSeconds: 0,
    });
    api.signalMyHomeworkAttempt.mockReset().mockResolvedValue({ activeSeconds: 19, gameActiveSeconds: 0 });
  });
  afterEach(() => vi.useRealTimers());

  it("opens a session and signals while the learner is active on a visible page", async () => {
    const view = await mount();
    expect(api.openMyHomeworkAttempt).toHaveBeenCalledWith("a1");
    expect(view.result.current.activeSeconds).toBe(4);

    document.dispatchEvent(new Event("pointerdown"));
    document.dispatchEvent(new Event("keydown"));
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });

    expect(api.signalMyHomeworkAttempt).toHaveBeenCalledWith("a1", "s1", { actions: 2, gameBlockId: null }, undefined, false);
    expect(view.result.current.activeSeconds).toBe(19);
  });

  it("stays silent while the page is in the background", async () => {
    await mount();
    setVisibility("hidden");
    await act(async () => { await vi.advanceTimersByTimeAsync(45_000); });
    expect(api.signalMyHomeworkAttempt).not.toHaveBeenCalled();
  });

  it("stops signalling after the learner goes idle and resumes on activity", async () => {
    await mount();
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    const whileRecentlyActive = api.signalMyHomeworkAttempt.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(api.signalMyHomeworkAttempt.mock.calls.length).toBe(whileRecentlyActive);

    document.dispatchEvent(new Event("pointermove"));
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(api.signalMyHomeworkAttempt.mock.calls.length).toBe(whileRecentlyActive + 1);
  });

  it("names the game block the learner played during the interval", async () => {
    await mount();
    document.dispatchEvent(new CustomEvent(HTML_GAME_ACTIVITY_EVENT, { detail: { blockId: "game" } }));
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(api.signalMyHomeworkAttempt).toHaveBeenLastCalledWith("a1", "s1", { actions: 1, gameBlockId: "game" }, undefined, false);

    document.dispatchEvent(new Event("pointerdown"));
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(api.signalMyHomeworkAttempt).toHaveBeenLastCalledWith("a1", "s1", { actions: 1, gameBlockId: null }, undefined, false);
  });

  it("sends a last signal when the learner leaves and nothing afterwards", async () => {
    const view = await mount();
    await act(async () => { await vi.advanceTimersByTimeAsync(8_000); });
    document.dispatchEvent(new Event("pointerdown"));
    view.unmount();
    expect(api.signalMyHomeworkAttempt).toHaveBeenCalledWith("a1", "s1", { actions: 1, gameBlockId: null }, undefined, true);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(api.signalMyHomeworkAttempt).toHaveBeenCalledTimes(1);
  });

  it("does nothing without an open assignment", async () => {
    await mount(null);
    expect(api.openMyHomeworkAttempt).not.toHaveBeenCalled();
  });
});
