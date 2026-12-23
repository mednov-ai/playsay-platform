// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../../shared/api/errors";
import type { ScheduledLesson } from "../../../shared/api/playsay";
import { LessonAdmissionPanel } from "./LessonAdmissionPanel";

const api = vi.hoisted(() => ({ fetchLessonAdmissions: vi.fn(), updateLessonGuestSettings: vi.fn() }));
vi.mock("../../../shared/api/lessonAccess", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../shared/api/lessonAccess")>()),
  ...api,
}));
vi.mock("../../../shared/api/schedule", () => ({ fetchLessonAccessLink: vi.fn(async () => ({ code: "KDV9P-RH2FF", urls: {} })) }));
vi.mock("../../../shared/i18n", () => ({
  useAppTranslation: () => ({ t: (key: string, options?: Record<string, unknown>) => `${key}${options ? JSON.stringify(options) : ""}` }),
}));

const student = { subject: "student-1", displayName: "Student" };
function lesson(type: string, participants: unknown[] = [student]) {
  return { id: "lesson-1", type, participants } as unknown as ScheduledLesson;
}
function settings(enabled: boolean, autoAdmit: boolean, maxGuests: number) {
  api.fetchLessonAdmissions.mockResolvedValue({ lessonId: "lesson-1", pendingLobby: [], admissions: [], guests: [], guestSettings: { enabled, autoAdmit, maxGuests } });
}
const autoAdmit = () => screen.findByRole("checkbox", { name: "schedule.guestAccess.autoAdmit" });

describe("LessonAdmissionPanel guest entry", () => {
  beforeEach(() => settings(true, false, 1));
  afterEach(() => { cleanup(); vi.resetAllMocks(); });

  it.each([
    [true, false, 1, 'schedule.guestAccess.summaryApproval{"count":1}'],
    [true, true, 5, 'schedule.guestAccess.summaryAuto{"count":5}'],
    [false, false, 0, "schedule.guestAccess.summaryOff"],
  ])("shows the saved mode beside the link (enabled %s, automatic %s)", async (enabled, automatic, maxGuests, text) => {
    settings(enabled, automatic, maxGuests);
    render(<LessonAdmissionPanel lesson={lesson("GROUP")} />);
    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it("explains why automatic entry is unavailable beside a student in an individual lesson", async () => {
    render(<LessonAdmissionPanel lesson={lesson("INDIVIDUAL")} />);
    expect(await autoAdmit()).toBeDisabled();
    expect(await autoAdmit()).toHaveAccessibleDescription("schedule.guestAccess.autoAdmitIndividualHint");
  });

  it.each([["an individual lesson without students", "INDIVIDUAL", []], ["a group lesson", "GROUP", [student]]])(
    "allows automatic entry in %s", async (_case, type, participants) => {
      render(<LessonAdmissionPanel lesson={lesson(type, participants)} />);
      expect(await autoAdmit()).toBeEnabled();
    },
  );

  it.each([
    ["LESSON_GUEST_SETTINGS_INVALID", "schedule.lessonAccessPanel.guestSettingsRejected"],
    ["LESSON_GUEST_UNAVAILABLE", "Guest entry is unavailable for this lesson"],
  ])("names the reason when settings are rejected with %s", async (code, text) => {
    api.updateLessonGuestSettings.mockRejectedValue(new ApiError(400, code, "Guest entry is unavailable for this lesson"));
    render(<LessonAdmissionPanel lesson={lesson("INDIVIDUAL")} />);
    fireEvent.click(await screen.findByRole("checkbox", { name: "schedule.guestAccess.enableIndividual" }));
    fireEvent.click(screen.getByRole("button", { name: "common.actions.save" }));
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "common.actions.save" })).toBeInTheDocument();
  });
});
