// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LessonActivityRail } from "./LessonActivityRail";
import { lessonPanelDocks } from "./LessonWorkspace";

vi.mock("../../../shared/api/playsay", () => ({
  createVocabularyHomeworkAssignment: vi.fn(),
  createVocabularyPractice: vi.fn(),
  giveVocabularyPracticeHint: vi.fn(),
  updateVocabularyPracticeStatus: vi.fn(),
}));
vi.mock("../../../shared/i18n", () => ({
  useAppTranslation: () => ({ t: (key: string, values?: Record<string, unknown>) => values ? `${key}:${JSON.stringify(values)}` : key }),
}));
vi.mock("../../vocabulary/ui/PersonalPracticeComposer", () => ({ PersonalPracticeComposer: () => null }));
vi.mock("./TeacherLessonToolbar", () => ({ TeacherAddMaterialMenu: () => null }));

afterEach(cleanup);

function panel(props: Partial<ComponentProps<typeof LessonActivityRail>> = {}) {
  return (
    <LessonActivityRail
      answers={<p>answers-list</p>}
      assigningMaterial={false}
      currentMaterialId="material-1"
      lessonId="lesson-1"
      materials={[]}
      onAssignMaterial={vi.fn()}
      onClose={vi.fn()}
      onPracticeChange={vi.fn()}
      onSelectMaterial={vi.fn()}
      onSelectStudent={vi.fn()}
      open
      owners={[]}
      pages={<p>blocks-list</p>}
      practice={null}
      selectedMaterialId=""
      selectedStudentSubject={null}
      uploadingDocumentPage={false}
      uploadingHtmlGamePage={false}
      uploadingImagePage={false}
      {...props}
    />
  );
}

describe("lesson panel", () => {
  it("shows answers, blocks, materials and individual work as sections with a new-answer count", () => {
    const onTabChange = vi.fn();
    render(panel({ newAnswers: 2, onTabChange, tab: "ANSWERS" }));
    const tabs = screen.getAllByRole("tab").map((tab) => tab.textContent);
    expect(tabs).toEqual([
      "classroom.lessonPanel.answers2",
      "classroom.lessonPanel.pages",
      "classroom.activityRail.materials",
      "classroom.activityRail.personal",
    ]);
    expect(screen.getByText("answers-list")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "classroom.lessonPanel.pages" }));
    expect(onTabChange).toHaveBeenCalledWith("PAGES");
  });

  it("leaves out individual work when that feature is off", () => {
    render(panel({ personalEnabled: false }));
    expect(screen.queryByRole("tab", { name: "classroom.activityRail.personal" })).toBeNull();
  });

  it("keeps a strip of section buttons on desktop while closed", () => {
    const onOpenTab = vi.fn();
    render(panel({ newAnswers: 3, onOpenTab, open: false, showStrip: true }));
    const answers = screen.getByRole("button", { name: 'classroom.lessonPanel.newAnswers:{"count":3}' });
    expect(answers).toHaveTextContent("3");
    fireEvent.click(answers);
    expect(onOpenTab).toHaveBeenCalledWith("ANSWERS");
  });

  it("docks beside the material without a dialog or backdrop", () => {
    const { container } = render(panel({ layout: "docked" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(container.querySelector(".playsay-activity-rail-backdrop")).toBeNull();
  });

  it("opens over the material on a tablet with a clear backdrop that only closes it", () => {
    const onClose = vi.fn();
    const { container } = render(panel({ layout: "tablet", onClose }));
    expect(screen.getByRole("dialog")).toHaveAttribute("data-layout", "tablet");
    const backdrop = container.querySelector<HTMLButtonElement>(".playsay-activity-rail-backdrop")!;
    expect(backdrop).toHaveAttribute("data-layout", "tablet");
    fireEvent.click(backdrop);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(container.querySelector(".playsay-lesson-panel-strip")).toBeNull();
  });
});

describe("lesson panel docking", () => {
  it("docks only when the material keeps at least 900 px", () => {
    expect(lessonPanelDocks(1520)).toBe(true);
    expect(lessonPanelDocks(1252)).toBe(true);
    expect(lessonPanelDocks(1251)).toBe(false);
    expect(lessonPanelDocks(1100)).toBe(false);
  });
});
