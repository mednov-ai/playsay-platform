// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LessonExtensionOffer } from "./LessonExtensionOffer";
import { observeServerTime, resetServerClock } from "../../../shared/lib/serverClock";
import type { LessonRoomSession } from "../model/session";
vi.mock("../../../shared/i18n", () => ({ useAppTranslation: () => ({ t: (key: string) => key }) }));
const at = (time: string) => Date.parse(`2026-10-04T07:${time}:00Z`);
const session = { lessonId: "lesson-1", canExtend: true, accessRevision: 0, accessEndsAt: "2026-10-04T07:25:00Z" } as LessonRoomSession;
describe("lesson extension offer", () => {
  afterEach(() => cleanup());
  beforeEach(() => { resetServerClock(); observeServerTime({ serverNow: "2026-10-04T07:23:00Z" }); });
  it("offers when the lesson ends on schedule (cutoff minus ten minutes) and again ten minutes before the extended cutoff", async () => {
    const onExtend = vi.fn().mockResolvedValue(undefined);
    const view = render(<LessonExtensionOffer session={session} nowMs={at("14")} onExtend={onExtend} />);
    expect(screen.queryByText("lessonExtension.extend")).toBeNull();
    view.rerender(<LessonExtensionOffer session={session} nowMs={at("15")} onExtend={onExtend} />);
    expect(screen.getByText("10:00")).toBeTruthy();
    expect(screen.getByText("lessonExtension.timeUp")).toBeTruthy();
    fireEvent.click(screen.getByText("lessonExtension.extend"));
    await waitFor(() => expect(onExtend).toHaveBeenCalledWith("lesson-1", 0));
    const extended = { ...session, accessRevision: 1, accessEndsAt: "2026-10-04T07:35:00Z" };
    view.rerender(<LessonExtensionOffer session={extended} nowMs={Date.parse("2026-10-04T07:24:59Z")} onExtend={onExtend} />);
    expect(screen.queryByText("lessonExtension.extend")).toBeNull();
    view.rerender(<LessonExtensionOffer session={extended} nowMs={at("25")} onExtend={onExtend} />);
    expect(screen.getByText("lessonExtension.extend")).toBeTruthy();
  });
  it("does not show an extension control to a student or after expiry", () => {
    const onExtend = vi.fn();
    const view = render(<LessonExtensionOffer session={{ ...session, canExtend: false }} nowMs={at("23")} onExtend={onExtend} />);
    expect(screen.queryByText("lessonExtension.extend")).toBeNull();
    view.rerender(<LessonExtensionOffer session={session} nowMs={at("25")} onExtend={onExtend} />);
    expect(screen.queryByText("lessonExtension.extend")).toBeNull();
  });
  it("declining keeps this deadline dismissed and failure permits a retry", async () => {
    const onExtend = vi.fn().mockRejectedValue(new Error("network"));
    const view = render(<LessonExtensionOffer session={session} nowMs={at("23")} onExtend={onExtend} />);
    fireEvent.click(screen.getByText("lessonExtension.extend"));
    await screen.findByRole("alert");
    expect(screen.getByText("lessonExtension.extend")).not.toBeDisabled();
    fireEvent.click(screen.getByText("lessonExtension.decline"));
    expect(screen.queryByText("lessonExtension.extend")).toBeNull();
    view.rerender(<LessonExtensionOffer session={{ ...session, accessRevision: 1, accessEndsAt: "2026-10-04T07:35:00Z" }} nowMs={at("33")} onExtend={onExtend} />);
    expect(screen.getByText("lessonExtension.extend")).toBeTruthy();
  });
  it("recovers an undismissed offer after the classroom is reloaded", () => {
    const onExtend = vi.fn();
    const view = render(<LessonExtensionOffer session={session} nowMs={at("23")} onExtend={onExtend} />);
    fireEvent.click(screen.getByText("lessonExtension.decline"));
    expect(screen.queryByText("lessonExtension.extend")).toBeNull();
    view.unmount();
    render(<LessonExtensionOffer session={session} nowMs={at("23")} onExtend={onExtend} />);
    expect(screen.getByText("lessonExtension.extend")).toBeTruthy();
  });
  it("explains missing policy to a manager and recovers the offer when it arrives", () => {
    const onExtend = vi.fn();
    const view = render(<LessonExtensionOffer session={{ ...session, canExtend: null }} canManageSchedule nowMs={at("23")} onExtend={onExtend} />);
    expect(screen.getByRole("status")).toHaveTextContent("lessonExtension.policyUnavailable");
    expect(screen.queryByText("lessonExtension.extend")).toBeNull();
    view.rerender(<LessonExtensionOffer session={{ ...session, accessEndsAt: null }} canManageSchedule nowMs={at("23")} onExtend={onExtend} />);
    expect(screen.getByRole("status")).toHaveTextContent("lessonExtension.policyUnavailable");
    view.rerender(<LessonExtensionOffer session={{ ...session, accessRevision: undefined }} canManageSchedule nowMs={at("23")} onExtend={onExtend} />);
    expect(screen.getByRole("status")).toHaveTextContent("lessonExtension.policyUnavailable");
    view.rerender(<LessonExtensionOffer session={session} canManageSchedule nowMs={at("23")} onExtend={onExtend} />);
    expect(screen.getByText("lessonExtension.extend")).toBeTruthy();
  });
  it("does not display a policy warning or extension action to a student with unknown permission", () => {
    render(<LessonExtensionOffer session={{ ...session, canExtend: null }} nowMs={at("23")} onExtend={vi.fn()} />);
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByText("lessonExtension.extend")).toBeNull();
  });
});
