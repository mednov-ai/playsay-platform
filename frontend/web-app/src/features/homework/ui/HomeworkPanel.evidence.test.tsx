// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyAnnotationContent } from "../../classroom/model/annotation";
import { HomeworkPanel } from "./HomeworkPanel";

const state = vi.hoisted(() => ({
  assignments: {} as Record<string, unknown>,
  attempt: { activeSeconds: 0, gameActiveSeconds: 0, gameThresholdSeconds: 30 },
  reviewCount: 0,
}));

vi.mock("../../../shared/api/playsay", () => ({}));
vi.mock("../../../shared/i18n", () => ({
  useAppTranslation: () => ({ t: (key: string, values?: Record<string, unknown>) => values ? `${key}:${JSON.stringify(values)}` : key }),
}));
vi.mock("../hooks/useHomeworkAssignments", () => ({ useHomeworkAssignments: () => state.assignments }));
vi.mock("../hooks/useHomeworkAttemptSignals", () => ({ useHomeworkAttemptSignals: () => state.attempt }));
vi.mock("../hooks/useHomeworkReviewCount", () => ({ useHomeworkReviewCount: () => state.reviewCount }));
vi.mock("./StudentHomeworkDetailView", () => ({
  StudentHomeworkDetailView: ({ onSubmit }: { onSubmit: () => void }) => <button onClick={onSubmit} type="button">submit</button>,
}));
vi.mock("./HomeworkAssignmentList", () => ({ HomeworkAssignmentList: () => <div>assignment list</div> }));
vi.mock("./HomeworkCreateForm", () => ({ HomeworkCreateForm: () => null }));
vi.mock("./HomeworkProgressSection", () => ({ HomeworkProgressSection: () => <div>progress section</div> }));
vi.mock("./HomeworkReviewQueue", () => ({
  HomeworkReviewQueue: ({ onOpenAssignment }: { onOpenAssignment: (id: string) => void }) => (
    <button onClick={() => onOpenAssignment("a1")} type="button">review queue</button>
  ),
}));
vi.mock("./StudentVocabularyHomeworkView", () => ({ StudentVocabularyHomeworkView: () => null }));
vi.mock("./TeacherHomeworkDetail", () => ({ TeacherHomeworkDetail: () => null }));
vi.mock("../../vocabulary/ui/PersonalPracticeComposer", () => ({ PersonalPracticeComposer: () => null }));

const submitStudentHomework = vi.fn();
const setSelectedAssignmentId = vi.fn();
const doc = (...types: string[]) => ({ pages: [{ blocks: types.map((type, index) => ({ id: `b${index}`, type })) }] });

function hookState(overrides: Record<string, unknown> = {}) {
  return {
    answers: {},
    annotations: emptyAnnotationContent(),
    assignments: [],
    detail: null,
    draftSaveState: "idle",
    draftSaving: false,
    lastLoadedAt: null,
    loading: false,
    message: null,
    refreshAssignments: vi.fn(),
    retryStudentDraftSave: vi.fn(),
    saving: false,
    selectedAssignment: null,
    selectedAssignmentId: null,
    setAnnotations: vi.fn(),
    setDetail: vi.fn(),
    setMessage: vi.fn(),
    setSaving: vi.fn(),
    setSelectedAssignmentId,
    studentDetail: null,
    studentHasUnsavedChanges: false,
    studentScore: null,
    studentVocabularyDetail: null,
    submitStudentHomework,
    updateAnswer: vi.fn(),
    ...overrides,
  };
}

function studentWith(document: unknown, overrides: Record<string, unknown> = {}) {
  state.assignments = hookState({
    selectedAssignmentId: "a1",
    studentDetail: { assignment: { id: "a1", title: "Homework" }, material: { document }, submission: {} },
    ...overrides,
  });
}

const profile = (roles: string[]) => ({ email: "u@example.test", name: "User", roles, subject: "user-1", username: "user" });
const renderPanel = (roles: string[]) => render(
  <HomeworkPanel disabled={false} materials={[]} profile={profile(roles) as never} scheduledLessons={[]} studentUsers={[]} />,
);

beforeEach(() => {
  state.attempt = { activeSeconds: 0, gameActiveSeconds: 0, gameThresholdSeconds: 30 };
  state.reviewCount = 0;
  state.assignments = hookState();
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("HomeworkPanel empty-submission warning", () => {
  it("warns about an untouched picture worksheet and lets the learner go back", () => {
    studentWith(doc("image"));
    renderPanel(["STUDENT"]);
    fireEvent.click(screen.getByText("submit"));

    expect(screen.getByRole("alertdialog")).toHaveTextContent("homework.emptySubmit.picture");
    expect(submitStudentHomework).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "homework.emptySubmit.back" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(submitStudentHomework).not.toHaveBeenCalled();
  });

  it("submits an empty worksheet only after the learner confirms", () => {
    studentWith(doc("image"));
    renderPanel(["STUDENT"]);
    fireEvent.click(screen.getByText("submit"));
    fireEvent.click(screen.getByRole("button", { name: "homework.emptySubmit.submitAnyway" }));

    expect(submitStudentHomework).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("warns about a game that was barely played and not about one played long enough", () => {
    studentWith(doc("htmlGame"));
    state.attempt = { activeSeconds: 40, gameActiveSeconds: 5, gameThresholdSeconds: 30 };
    const view = renderPanel(["STUDENT"]);
    fireEvent.click(screen.getByText("submit"));
    expect(screen.getByRole("alertdialog")).toHaveTextContent("homework.emptySubmit.game");
    view.unmount();

    state.attempt = { activeSeconds: 40, gameActiveSeconds: 31, gameThresholdSeconds: 30 };
    renderPanel(["STUDENT"]);
    fireEvent.click(screen.getByText("submit"));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(submitStudentHomework).toHaveBeenCalledTimes(1);
  });

  it("submits work with marks straight away", () => {
    studentWith(doc("image"), { annotations: { ...emptyAnnotationContent(), elements: [{ id: "mark" }] } });
    renderPanel(["STUDENT"]);
    fireEvent.click(screen.getByText("submit"));

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(submitStudentHomework).toHaveBeenCalledTimes(1);
  });

  it("closes on Escape and keeps keyboard focus inside the dialog", () => {
    studentWith(doc("image"));
    renderPanel(["STUDENT"]);
    fireEvent.click(screen.getByText("submit"));
    const back = screen.getByRole("button", { name: "homework.emptySubmit.back" });
    const anyway = screen.getByRole("button", { name: "homework.emptySubmit.submitAnyway" });
    expect(back).toHaveFocus();

    fireEvent.keyDown(back, { key: "Tab", shiftKey: true });
    expect(anyway).toHaveFocus();
    fireEvent.keyDown(anyway, { key: "Tab" });
    expect(back).toHaveFocus();
    fireEvent.keyDown(back, { key: "Escape" });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(submitStudentHomework).not.toHaveBeenCalled();
  });
});

describe("HomeworkPanel teacher sections", () => {
  it("offers the three sections with the count of work to review", () => {
    state.reviewCount = 3;
    renderPanel(["TEACHER"]);

    expect(screen.getAllByRole("tab").map((tab) => tab.getAttribute("data-section"))).toEqual(["assignments", "review", "progress"]);
    expect(screen.getByLabelText('homework.reviewBadge:{"count":3}')).toHaveTextContent("3");
    expect(screen.getByText("assignment list")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: /homework.sections.progress/ }));
    expect(screen.getByText("progress section")).toBeInTheDocument();
    expect(screen.queryByText("assignment list")).not.toBeInTheDocument();
  });

  it("moves between sections with the arrow keys", () => {
    renderPanel(["TEACHER"]);
    const assignments = screen.getByRole("tab", { name: /homework.sections.assignments/ });
    fireEvent.keyDown(assignments, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: /homework.sections.review/ })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(assignments).toHaveFocus();
    expect(assignments).toHaveAttribute("aria-selected", "true");
  });

  it("opens an assignment from the review queue in the assignments section", () => {
    renderPanel(["TEACHER"]);
    fireEvent.click(screen.getByRole("tab", { name: /homework.sections.review/ }));
    fireEvent.click(screen.getByText("review queue"));

    expect(setSelectedAssignmentId).toHaveBeenCalledWith("a1");
    expect(screen.getByRole("tab", { name: /homework.sections.assignments/ })).toHaveAttribute("aria-selected", "true");
  });

  it("shows no sections or badge to a student", () => {
    state.reviewCount = 0;
    renderPanel(["STUDENT"]);
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
  });
});
