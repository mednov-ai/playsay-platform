// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HomeworkAssignmentDetail, HomeworkReviewQueueItem, HomeworkStudentProgress } from "../../../shared/api/types";
import { HomeworkProgressSection } from "./HomeworkProgressSection";
import { HomeworkReviewQueue } from "./HomeworkReviewQueue";
import { StudentHomeworkDetailView } from "./StudentHomeworkDetailView";
import { TeacherHomeworkDetail } from "./TeacherHomeworkDetail";

const api = vi.hoisted(() => ({
  fetchHomeworkReviewQueue: vi.fn(),
  fetchHomeworkStudentProgress: vi.fn(),
  fetchHomeworkStudentProgressDetail: vi.fn(),
  fetchHomeworkSubmissionResult: vi.fn(),
  fetchVocabularyPracticeSession: vi.fn(),
  reviewHomeworkAssignment: vi.fn(),
  reviewVocabularyHomeworkAssignment: vi.fn(),
}));
vi.mock("../../../shared/api/playsay", () => api);
vi.hoisted(() => {
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      clear: () => values.clear(),
      getItem: (key: string) => values.get(key) ?? null,
      key: (index: number) => Array.from(values.keys())[index] ?? null,
      get length() { return values.size; },
      removeItem: (key: string) => values.delete(key),
      setItem: (key: string, value: string) => values.set(key, value),
    },
  });
});
vi.mock("../../../shared/i18n", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useAppTranslation: () => ({ t: (key: string, values?: Record<string, unknown>) => values ? `${key}:${JSON.stringify(values)}` : key }),
}));
vi.mock("../../vocabulary/ui/VocabularyPracticePlayer", () => ({ VocabularyPracticePlayer: () => null }));
vi.mock("../../vocabulary/ui/VocabularyQuickAdd", () => ({ VocabularyQuickAdd: () => null }));
vi.mock("../../classroom", () => ({ ControlledAnnotationCanvas: () => <div>student work</div> }));

const evidence = {
  actionCount: 14,
  activeSeconds: 185,
  firstOpenedAt: "2026-12-20T10:00:00Z",
  gameActiveSeconds: null,
  games: [],
  lastActiveAt: "2026-12-20T10:05:00Z",
  opened: true,
  sessionCount: 2,
};

function queueItem(overrides: Partial<HomeworkReviewQueueItem> = {}): HomeworkReviewQueueItem {
  return {
    assignmentId: "a1",
    assignmentTitle: "Animals worksheet",
    contentKind: "MATERIAL",
    effortState: "HAS_WORK",
    evidence,
    screening: null,
    studentName: "Anna",
    studentSubject: "student-1",
    studentUserId: "u1",
    submissionId: "s1",
    submittedAt: "2026-12-20T10:06:00Z",
    ...overrides,
  } as HomeworkReviewQueueItem;
}

beforeEach(() => Object.values(api).forEach((mock) => mock.mockReset()));
afterEach(cleanup);

describe("HomeworkReviewQueue", () => {
  it("lists waiting work with evidence, the empty mark and the AI note", async () => {
    api.fetchHomeworkReviewQueue.mockResolvedValue([
      queueItem({
        effortState: "EMPTY",
        evidence: { ...evidence, actionCount: 0, activeSeconds: 12 },
        screening: { findings: [{ blockId: "b1", note: "Nothing is circled" }], status: "DONE", summary: "The sheet is blank.", verdict: "NO_MEANINGFUL_WORK" },
      }),
      queueItem({ assignmentId: "a2", studentName: "Boris", studentSubject: "student-2", studentUserId: "u2" }),
    ]);
    render(<HomeworkReviewQueue onOpenAssignment={vi.fn()} />);

    const cards = await screen.findAllByRole("listitem").then((items) => items.filter((item) => item.classList.contains("playsay-homework-review-card")));
    expect(cards.map((card) => within(card).getByRole("heading").textContent)).toEqual(["Anna", "Boris"]);
    expect(within(cards[0]).getByText("homework.evidence.emptySubmission")).toBeInTheDocument();
    expect(within(cards[0]).getByText("homework.screening.verdict.NO_MEANINGFUL_WORK")).toBeInTheDocument();
    expect(within(cards[0]).getByText("The sheet is blank.")).toBeInTheDocument();
    expect(within(cards[0]).getByText("Nothing is circled")).toBeInTheDocument();
    expect(within(cards[0]).getByText("homework.screening.advisory")).toBeInTheDocument();
    expect(within(cards[1]).queryByText("homework.evidence.emptySubmission")).not.toBeInTheDocument();
    expect(within(cards[1]).getByText('homework.evidence.active:{"duration":"homework.evidence.minutes:{\\"count\\":3}"}')).toBeInTheDocument();
  });

  it("opens the work and removes it from the queue once returned with a note", async () => {
    api.fetchHomeworkReviewQueue.mockResolvedValueOnce([queueItem()]).mockResolvedValue([]);
    api.fetchHomeworkSubmissionResult.mockResolvedValue({ material: {}, submission: { content: {}, score: null } });
    api.reviewHomeworkAssignment.mockResolvedValue({});
    render(<HomeworkReviewQueue onOpenAssignment={vi.fn()} />);

    fireEvent.click(await screen.findByRole("button", { name: "homework.queue.open" }));
    expect(await screen.findByText("student work")).toBeInTheDocument();
    expect(api.fetchHomeworkSubmissionResult).toHaveBeenCalledWith("a1", "s1");

    fireEvent.change(screen.getByLabelText("homework.reviewExtra.noteLabel"), { target: { value: "Circle the animals" } });
    fireEvent.click(screen.getByRole("button", { name: "homework.review.return" }));

    await waitFor(() => expect(api.reviewHomeworkAssignment).toHaveBeenCalledWith("a1", "student-1", "RETURN", "Circle the animals"));
    expect(await screen.findByText("homework.queue.empty")).toBeInTheDocument();
  });

  it("shows the empty state and a retry after a failed load", async () => {
    api.fetchHomeworkReviewQueue.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce([]);
    render(<HomeworkReviewQueue onOpenAssignment={vi.fn()} />);

    expect(await screen.findByRole("alert")).toHaveTextContent("homework.queue.loadFailed");
    fireEvent.click(screen.getByRole("button", { name: "homework.queue.retry" }));
    expect(await screen.findByText("homework.queue.empty")).toBeInTheDocument();
  });

  it("sends vocabulary work to its own assignment screen", async () => {
    const onOpenAssignment = vi.fn();
    api.fetchHomeworkReviewQueue.mockResolvedValue([queueItem({ contentKind: "VOCABULARY_PRACTICE", submissionId: null })]);
    render(<HomeworkReviewQueue onOpenAssignment={onOpenAssignment} />);

    fireEvent.click(await screen.findByRole("button", { name: "homework.queue.openAssignment" }));
    expect(onOpenAssignment).toHaveBeenCalledWith("a1");
    expect(screen.queryByRole("button", { name: "homework.review.accept" })).not.toBeInTheDocument();
  });
});

describe("TeacherHomeworkDetail material evidence", () => {
  function detail(recipient: Record<string, unknown>): HomeworkAssignmentDetail {
    return {
      assignment: {
        awaitingReviewCount: 1, createdAt: "2026-12-19T10:00:00Z", id: "a1", materialId: "m1", recipientCount: 1,
        scoredCount: 0, status: "ACTIVE", submittedCount: 1, title: "Animals", type: "HOMEWORK", updatedAt: "2026-12-19T10:00:00Z",
      },
      recipients: [{ studentName: "Anna", studentSubject: "student-1", studentUserId: "u1", submitted: false, ...recipient }],
    } as unknown as HomeworkAssignmentDetail;
  }
  const renderDetail = (value: HomeworkAssignmentDetail, onDetailChange = vi.fn()) => render(
    <TeacherHomeworkDetail assignment={value.assignment} detail={value} lastLoadedAt={null} onDetailChange={onDetailChange} />,
  );

  it("says that the learner never opened the homework instead of a missing grade", () => {
    renderDetail(detail({ evidence: { ...evidence, actionCount: 0, activeSeconds: 0, lastActiveAt: null, opened: false, sessionCount: 0 } }));

    expect(screen.getByText("homework.evidence.notOpened")).toBeInTheDocument();
    expect(screen.queryByText("homework.progress.notScored")).not.toBeInTheDocument();
    expect(screen.queryByText("homework.progress.groupOnly")).not.toBeInTheDocument();
  });

  it("shows evidence for submitted work and accepts it", async () => {
    const value = detail({ effortState: "HAS_WORK", evidence, reviewState: "AWAITING_REVIEW", submissionId: "s1", submitted: true });
    const reviewed = detail({ effortState: "HAS_WORK", evidence, reviewState: "ACCEPT", submissionId: "s1", submitted: true });
    api.reviewHomeworkAssignment.mockResolvedValue(reviewed);
    const onDetailChange = vi.fn();
    renderDetail(value, onDetailChange);

    expect(screen.getByText('homework.evidence.sessions:{"count":2}')).toBeInTheDocument();
    expect(screen.getByText('homework.evidence.actions:{"count":14}')).toBeInTheDocument();
    expect(screen.getByText('homework.summaryExtra.awaitingReview:{"count":1}')).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "homework.review.accept" }));

    await waitFor(() => expect(api.reviewHomeworkAssignment).toHaveBeenCalledWith("a1", "student-1", "ACCEPT", ""));
    expect(onDetailChange).toHaveBeenCalledWith(reviewed);
  });

  it("marks work that was submitted empty", () => {
    renderDetail(detail({ effortState: "EMPTY", evidence, reviewState: "AWAITING_REVIEW", submissionId: "s1", submitted: true }));
    expect(screen.getByText("homework.evidence.emptySubmission")).toBeInTheDocument();
  });
});

describe("HomeworkProgressSection", () => {
  const student = (overrides: Partial<HomeworkStudentProgress>): HomeworkStudentProgress => ({
    assignedCount: 4, awaitingReviewCount: 1, emptyCount: 1, indicator: "RED", notOpenedCount: 2, score: 0.25,
    studentName: "Anna", studentSubject: "student-1", studentUserId: "u1", submittedCount: 2, ...overrides,
  } as HomeworkStudentProgress);

  it("shows each learner's zone in words with the score and counts, in the order received", async () => {
    api.fetchHomeworkStudentProgress.mockResolvedValue([
      student({}),
      student({ indicator: "GREEN", score: 0.9, studentName: "Boris", studentSubject: "student-2", studentUserId: "u2" }),
      student({ indicator: "INSUFFICIENT_DATA", score: null, studentName: "Clara", studentSubject: "student-3", studentUserId: "u3" }),
    ]);
    render(<HomeworkProgressSection />);

    const rows = (await screen.findAllByRole("listitem"));
    expect(rows.map((row) => within(row).getByRole("button").textContent)).toEqual(["Anna", "Boris", "Clara"]);
    expect(within(rows[0]).getByText("homework.progressSection.indicator.RED")).toBeInTheDocument();
    expect(within(rows[0]).getByRole("img", { name: 'homework.progressSection.scaleAria:{"percent":25}' })).toBeInTheDocument();
    expect(within(rows[0]).getByText("homework.progressSection.counts.notOpened").nextElementSibling).toHaveTextContent("2");
    expect(within(rows[1]).getByText("homework.progressSection.indicator.GREEN")).toBeInTheDocument();
    expect(within(rows[2]).getByText("homework.progressSection.indicator.INSUFFICIENT_DATA")).toBeInTheDocument();
    expect(within(rows[2]).queryByRole("img")).not.toBeInTheDocument();
  });

  it("opens a learner's history with outcomes and weights", async () => {
    api.fetchHomeworkStudentProgress.mockResolvedValue([student({})]);
    api.fetchHomeworkStudentProgressDetail.mockResolvedValue({
      items: [
        { assignedAt: "2026-12-10T10:00:00Z", assignmentId: "a1", dueAt: null, evidence, outcome: "SUBMITTED_EMPTY", title: "Animals", weight: 0.8 },
        { assignedAt: "2026-09-01T10:00:00Z", assignmentId: "a2", dueAt: null, evidence: null, outcome: "NOT_OPENED", title: "Colours", weight: 0 },
      ],
      student: student({}),
    });
    render(<HomeworkProgressSection />);

    fireEvent.click(await screen.findByRole("button", { name: 'homework.progressSection.openHistory:{"name":"Anna"}' }));
    expect(await screen.findByText("homework.progressSection.outcome.SUBMITTED_EMPTY")).toBeInTheDocument();
    expect(api.fetchHomeworkStudentProgressDetail).toHaveBeenCalledWith("student-1");
    expect(screen.getByText('homework.progressSection.weight:{"percent":80}')).toBeInTheDocument();
    expect(screen.getByText("homework.progressSection.noWeight")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "homework.progressSection.back" }));
    expect(screen.getByRole("button", { name: 'homework.progressSection.openHistory:{"name":"Anna"}' })).toBeInTheDocument();
  });

  it("explains an empty list and a failed load", async () => {
    api.fetchHomeworkStudentProgress.mockResolvedValueOnce([]);
    const view = render(<HomeworkProgressSection />);
    expect(await screen.findByText("homework.progressSection.empty")).toBeInTheDocument();
    view.unmount();

    api.fetchHomeworkStudentProgress.mockRejectedValueOnce(new Error("offline"));
    render(<HomeworkProgressSection />);
    expect(await screen.findByRole("alert")).toHaveTextContent("homework.progressSection.loadFailed");
  });
});

describe("StudentHomeworkDetailView returned work", () => {
  it("shows the teacher's comment and lets the learner submit again", () => {
    const onSubmit = vi.fn();
    render(
      <StudentHomeworkDetailView
        answers={{}}
        annotations={{ activePageId: "p1", coordinateSpace: "material-page", elements: [], schemaVersion: 7 }}
        detail={{
          assignment: { id: "a1", myReviewNote: "Circle the animals", myReviewState: "RETURN", title: "Animals" },
          material: { document: { pages: [] }, id: "m1", title: "Animals" },
          submission: { content: {}, submittedAt: "2026-12-20T10:06:00Z" },
        } as never}
        disabled={false}
        draftSaveState="idle"
        draftSaving={false}
        hasUnsavedChanges={false}
        onAnnotationsChange={vi.fn()}
        onAnswerChange={vi.fn()}
        onBack={vi.fn()}
        onRetryDraftSave={vi.fn()}
        onSubmit={onSubmit}
        saving={false}
        score={null}
      />,
    );

    expect(screen.getByText("homework.studentReview.returned")).toBeInTheDocument();
    expect(screen.getByText("Circle the animals")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /homework.actions.resubmit/ }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
});
