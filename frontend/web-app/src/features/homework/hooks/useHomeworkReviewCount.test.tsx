// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { publishHomeworkAssignmentChange } from "../model/homeworkRealtime";
import { useHomeworkReviewCount } from "./useHomeworkReviewCount";

const api = vi.hoisted(() => ({ fetchHomeworkReviewCount: vi.fn() }));
vi.mock("../../../shared/api/playsay", () => api);

describe("useHomeworkReviewCount", () => {
  beforeEach(() => api.fetchHomeworkReviewCount.mockReset());

  it("loads on entry and refreshes on a homework event and on return to the window", async () => {
    api.fetchHomeworkReviewCount.mockResolvedValueOnce(1).mockResolvedValueOnce(2).mockResolvedValueOnce(0);
    const { result } = renderHook(() => useHomeworkReviewCount(true, "teacher-1"));
    await waitFor(() => expect(result.current).toBe(1));

    act(() => publishHomeworkAssignmentChange({ assignmentId: "a1", change: "SUBMITTED" }));
    await waitFor(() => expect(result.current).toBe(2));

    act(() => { window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect(result.current).toBe(0));
  });

  it("asks for nothing when the user does not review homework", () => {
    const { result } = renderHook(() => useHomeworkReviewCount(false, "student-1"));
    expect(result.current).toBe(0);
    expect(api.fetchHomeworkReviewCount).not.toHaveBeenCalled();
  });
});
