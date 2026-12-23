// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../../shared/api/errors";
import { LessonLobbyNotice } from "./LessonLobbyNotice";

const api = vi.hoisted(() => ({
  fetchLessonAdmissions: vi.fn(),
  admitLessonGuest: vi.fn(),
  denyLessonLobby: vi.fn(),
  approveLessonLobby: vi.fn(),
}));
vi.mock("../../../shared/api/lessonAccess", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../shared/api/lessonAccess")>()),
  ...api,
}));
vi.mock("../../../shared/i18n", () => ({
  useAppTranslation: () => ({ t: (key: string, options?: Record<string, unknown>) => `${key}${options ? JSON.stringify(options) : ""}` }),
}));

const prefix = "schedule.lessonAccessPanel";
const participants = [{ subject: "student-1", displayName: "Ученик Один" }];

function guest(id: string, displayLabel: string, extra: Record<string, unknown> = {}) {
  return { attemptId: id, displayLabel, guest: true, createdAt: "2026-12-23T10:00:00Z", expiresAt: "2026-12-23T10:10:00Z", ...extra };
}

function pending(...entries: unknown[]) {
  return { lessonId: "lesson-1", pendingLobby: entries, admissions: [], guests: [] };
}

async function settle(ms = 0) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

describe("LessonLobbyNotice", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    api.fetchLessonAdmissions.mockResolvedValue(pending());
    api.admitLessonGuest.mockResolvedValue({ status: "APPROVED" });
    api.denyLessonLobby.mockResolvedValue({ status: "DENIED" });
    api.approveLessonLobby.mockResolvedValue({ status: "APPROVED" });
  });
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.resetAllMocks(); });

  it("shows a new guest within the polling interval and admits them without leaving the lesson", async () => {
    render(<LessonLobbyNotice lessonId="lesson-1" participants={participants} />);
    await settle();
    expect(screen.queryByRole("region")).not.toBeInTheDocument();

    api.fetchLessonAdmissions.mockResolvedValue(pending(guest("attempt-1", "Маша")));
    await settle(5000);
    expect(screen.getByRole("status")).toHaveTextContent("Маша");
    expect(screen.getByRole("region")).toHaveTextContent(`${prefix}.guestBadge`);

    api.fetchLessonAdmissions.mockResolvedValue(pending());
    fireEvent.click(screen.getByRole("button", { name: new RegExp(`${prefix}.admitGuestNamed.*Маша`) }));
    await settle();
    expect(api.admitLessonGuest).toHaveBeenCalledWith("lesson-1", "attempt-1");
    expect(screen.queryByRole("region")).not.toBeInTheDocument();
  });

  it("refreshes at once when the server announces this lesson's lobby", async () => {
    render(<LessonLobbyNotice lessonId="lesson-1" participants={participants} />);
    await settle();
    api.fetchLessonAdmissions.mockResolvedValue(pending(guest("attempt-1", "Маша")));

    act(() => { window.dispatchEvent(new CustomEvent("honey-school:lesson-lobby-changed", { detail: "other-lesson" })); });
    await settle();
    expect(screen.queryByRole("region")).not.toBeInTheDocument();
    act(() => { window.dispatchEvent(new CustomEvent("honey-school:lesson-lobby-changed", { detail: "lesson-1" })); });
    await settle();
    expect(screen.getByRole("region")).toHaveTextContent("Маша");
  });

  it("recovers after the connection was lost and keeps the known requests meanwhile", async () => {
    api.fetchLessonAdmissions.mockResolvedValueOnce(pending(guest("attempt-1", "Маша")));
    render(<LessonLobbyNotice lessonId="lesson-1" participants={participants} />);
    await settle();
    api.fetchLessonAdmissions.mockRejectedValueOnce(new ApiError(0, "NETWORK_ERROR", "offline"));
    await settle(5000);
    expect(screen.getByRole("region")).toHaveTextContent("Маша");
    api.fetchLessonAdmissions.mockResolvedValue(pending(guest("attempt-1", "Маша"), guest("attempt-2", "Петя")));
    await settle(5000);
    expect(screen.getByRole("region")).toHaveTextContent("Петя");
  });

  it("lets the teacher decide on each of several requests", async () => {
    api.fetchLessonAdmissions.mockResolvedValue(pending(guest("a", "Маша"), guest("b", "Петя"), guest("c", "Оля", { kickedGuestRetry: true })));
    render(<LessonLobbyNotice lessonId="lesson-1" participants={participants} />);
    await settle();
    expect(screen.getByRole("region")).toHaveTextContent('"count":3');
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(screen.getByRole("region")).toHaveTextContent(`${prefix}.guestRetryBadge`);

    fireEvent.click(screen.getByRole("button", { name: new RegExp(`${prefix}.denyNamed.*Петя`) }));
    await settle();
    expect(api.denyLessonLobby).toHaveBeenCalledWith("lesson-1", "b");
  });

  it("drops a request that was already decided in another tab without an error", async () => {
    api.fetchLessonAdmissions.mockResolvedValueOnce(pending(guest("attempt-1", "Маша")));
    render(<LessonLobbyNotice lessonId="lesson-1" participants={participants} />);
    await settle();
    api.admitLessonGuest.mockRejectedValue(new ApiError(404, "LESSON_LOBBY_UNAVAILABLE", "gone"));
    fireEvent.click(screen.getByRole("button", { name: /admitGuestNamed/ }));
    await settle();
    expect(screen.queryByRole("region")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("explains why a second guest cannot be admitted and keeps the request", async () => {
    api.fetchLessonAdmissions.mockResolvedValue(pending(guest("attempt-1", "Маша")));
    api.admitLessonGuest.mockRejectedValue(new ApiError(409, "LESSON_GUEST_LIMIT_REACHED", "Все места заняты"));
    render(<LessonLobbyNotice lessonId="lesson-1" participants={participants} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /admitGuestNamed/ }));
    await settle();
    expect(screen.getByRole("alert")).toHaveTextContent("Все места заняты");
    expect(screen.getByRole("region")).toHaveTextContent("Маша");
  });

  it("asks which assigned student a student request belongs to", async () => {
    api.fetchLessonAdmissions.mockResolvedValue(pending(guest("attempt-1", "Я из группы", { guest: false })));
    render(<LessonLobbyNotice lessonId="lesson-1" participants={participants} />);
    await settle();
    const approve = screen.getByRole("button", { name: /approveNamed/ });
    expect(approve).toBeDisabled();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "student-1" } });
    fireEvent.click(approve);
    await settle();
    expect(api.approveLessonLobby).toHaveBeenCalledWith("lesson-1", "attempt-1", "student-1");
  });

  it("can be collapsed to a counter and opens again for a new request", async () => {
    api.fetchLessonAdmissions.mockResolvedValue(pending(guest("a", "Маша")));
    render(<LessonLobbyNotice lessonId="lesson-1" participants={participants} />);
    await settle();
    const toggle = screen.getByRole("button", { expanded: true });
    fireEvent.click(toggle);
    expect(screen.queryByRole("listitem")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { expanded: false })).toHaveTextContent('"count":1');

    api.fetchLessonAdmissions.mockResolvedValue(pending(guest("a", "Маша"), guest("b", "Петя")));
    await settle(5000);
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
  });

  it("stops asking when this person does not manage the lesson", async () => {
    api.fetchLessonAdmissions.mockRejectedValue(new ApiError(404, "LESSON_NOT_FOUND", "not found"));
    render(<LessonLobbyNotice lessonId="lesson-1" participants={participants} />);
    await settle();
    await settle(20_000);
    expect(api.fetchLessonAdmissions).toHaveBeenCalledTimes(1);
  });
});
