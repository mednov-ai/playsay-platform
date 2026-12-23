// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ScheduledLesson } from "../../../shared/api/playsay";
import { LessonPreparationPanel } from "./LessonPreparationPanel";

vi.mock("../../lesson-access/ui/LessonAdmissionPanel", () => ({ LessonAdmissionPanel: () => null }));
vi.mock("../../../shared/i18n", () => ({ useAppTranslation: () => ({ t: (key: string) => key }) }));

afterEach(cleanup);

it("copies the link of a lesson that only guests will join", async () => {
  const onCopyLinks = vi.fn(async () => true);
  const lesson = {
    id: "lesson-1", type: "INDIVIDUAL", status: "SCHEDULED", participants: [], materialId: null,
    scheduledStart: "2026-12-23T10:00:00Z", scheduledEnd: "2026-12-23T11:00:00Z",
  } as unknown as ScheduledLesson;
  render(
    <LessonPreparationPanel
      disabled={false} lesson={lesson} materials={[]} message={null} onAssignMaterial={async () => null}
      onBack={vi.fn()} onCopyLinks={onCopyLinks} onOpenMaterials={vi.fn()} onStart={async () => undefined}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "schedule.lessonAccessPanel.copyRu" }));
  await waitFor(() => expect(onCopyLinks).toHaveBeenCalledWith(lesson, "RU"));
});
