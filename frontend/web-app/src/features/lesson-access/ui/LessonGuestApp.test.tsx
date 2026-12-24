// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://online.honeyschool.ru/lesson-guest/lesson-1/classroom" }

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../../shared/api/errors";
import { LessonGuestApp } from "./LessonGuestApp";

const mocks = vi.hoisted(() => ({
  fetchScheduledLesson: vi.fn(),
  enterScheduledLessonRoom: vi.fn(),
}));

vi.mock("../../../shared/api/schedule", () => ({
  fetchScheduledLesson: mocks.fetchScheduledLesson,
  enterScheduledLessonRoom: mocks.enterScheduledLessonRoom,
}));
vi.mock("../../../shared/auth/oidc", () => ({
  completeLogin: vi.fn(),
  consumeCompletedLoginReturnPath: vi.fn(),
  readTokens: () => ({ accessToken: "guest", idToken: "guest" }),
  startLessonAssertionLogin: vi.fn(),
}));
vi.mock("../../classroom/ui/ClassroomPreJoin", () => ({
  ClassroomPreJoin: ({ onJoin }: { onJoin: (choices: unknown) => void }) => (
    <button onClick={() => onJoin({ audioEnabled: true })} type="button">prejoin-join</button>
  ),
}));
vi.mock("../../classroom/ui/LiveLessonExperience", () => ({ LiveLessonExperience: () => <p>in-room</p> }));
vi.mock("../../../app/AppProviders", () => ({
  useAppTheme: () => ({ mode: "system", resolvedTheme: "light", setMode: vi.fn() }),
}));
vi.mock("../../../shared/i18n", () => ({
  useAppTranslation: () => ({ i18n: { language: "ru" }, t: (key: string) => key }),
}));
vi.mock("../../../shared/i18n/ui/LanguageSwitcher", () => ({ LanguageSwitcher: () => null }));
vi.mock("../../../shared/theme/ThemeToggle", () => ({ ThemeToggle: () => null }));

const lesson = (status: string) => ({ id: "lesson-1", status, accessAllowed: true, type: "INDIVIDUAL", workMode: "LESSON" });

describe("LessonGuestApp", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mocks.fetchScheduledLesson.mockReset();
    mocks.enterScheduledLessonRoom.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("waits for the teacher to start the lesson before offering the classroom", async () => {
    mocks.fetchScheduledLesson.mockResolvedValueOnce(lesson("SCHEDULED")).mockResolvedValue(lesson("IN_PROGRESS"));

    render(<LessonGuestApp route={{ kind: "classroom", lessonId: "lesson-1" }} />);

    expect(await screen.findByText("registration.lessonAccess.guestWaitingForStart")).toBeInTheDocument();
    expect(screen.queryByText("prejoin-join")).not.toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(await screen.findByText("prejoin-join")).toBeInTheDocument();
  });

  it("returns to waiting instead of ending access when the lesson is not live at join time", async () => {
    mocks.fetchScheduledLesson.mockResolvedValueOnce(lesson("IN_PROGRESS")).mockResolvedValue(lesson("SCHEDULED"));
    mocks.enterScheduledLessonRoom.mockRejectedValue(new ApiError(404, "SCHEDULED_LESSON_NOT_FOUND", "not found"));

    render(<LessonGuestApp route={{ kind: "classroom", lessonId: "lesson-1" }} />);
    fireEvent.click(await screen.findByText("prejoin-join"));

    expect(await screen.findByText("registration.lessonAccess.guestWaitingForStart")).toBeInTheDocument();
    expect(screen.queryByText("registration.lessonAccess.guestEnded")).not.toBeInTheDocument();
  });

  it("ends guest access once the lesson is over", async () => {
    mocks.fetchScheduledLesson.mockResolvedValue(lesson("COMPLETED"));

    render(<LessonGuestApp route={{ kind: "classroom", lessonId: "lesson-1" }} />);

    expect(await screen.findByText("registration.lessonAccess.guestEnded")).toBeInTheDocument();
  });

  async function enterRoom() {
    mocks.fetchScheduledLesson.mockResolvedValue(lesson("IN_PROGRESS"));
    mocks.enterScheduledLessonRoom.mockResolvedValue({ roomName: "room", token: "token" });
    render(<LessonGuestApp route={{ kind: "classroom", lessonId: "lesson-1" }} />);
    fireEvent.click(await screen.findByText("prejoin-join"));
    expect(await screen.findByText("in-room")).toBeInTheDocument();
  }

  const poll = () => act(async () => { await vi.advanceTimersByTimeAsync(5000); });

  it("gives the room the full screen height, otherwise the material and board collapse on a phone", async () => {
    await enterRoom();

    const frame = screen.getByText("in-room").parentElement!;
    expect(frame).toHaveClass("flex", "flex-col", "h-full");
    expect(frame.parentElement).toHaveClass("h-dvh", "overflow-hidden");
    expect(frame.parentElement).not.toHaveClass("min-h-screen");
  });

  it("tells a guest removed during the lesson and marks the next request", async () => {
    window.sessionStorage.setItem("honey.lesson-guest.attempt:lesson-1", "attempt-1");
    await enterRoom();
    mocks.fetchScheduledLesson.mockRejectedValue(new ApiError(404, "SCHEDULED_LESSON_NOT_FOUND", "not found"));

    await poll();

    expect(screen.getByText("registration.lessonAccess.guestEnded")).toBeInTheDocument();
    expect(screen.queryByText("in-room")).not.toBeInTheDocument();
    expect(window.localStorage.getItem("honey.lesson-guest.kicked:lesson-1")).toBe("attempt-1");
  });

  it("ends the room for a guest without marking a removal when the lesson is completed", async () => {
    window.localStorage.clear();
    await enterRoom();
    mocks.fetchScheduledLesson.mockResolvedValue(lesson("COMPLETED"));

    await poll();

    expect(screen.getByText("registration.lessonAccess.guestEnded")).toBeInTheDocument();
    expect(window.localStorage.getItem("honey.lesson-guest.kicked:lesson-1")).toBeNull();
  });

  it("keeps the guest in the room through a failed check and refreshes the shared board", async () => {
    const boardChanged = vi.fn();
    window.addEventListener("honey-whiteboard-changed", boardChanged);
    await enterRoom();
    mocks.fetchScheduledLesson.mockRejectedValueOnce(new ApiError(503, "UNAVAILABLE", "unavailable"));

    await poll();
    expect(screen.getByText("in-room")).toBeInTheDocument();
    await poll();

    expect(screen.getByText("in-room")).toBeInTheDocument();
    expect((boardChanged.mock.calls[0][0] as CustomEvent<string>).detail).toBe("lesson-1");
    window.removeEventListener("honey-whiteboard-changed", boardChanged);
  });
});
