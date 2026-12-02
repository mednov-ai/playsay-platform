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
});
