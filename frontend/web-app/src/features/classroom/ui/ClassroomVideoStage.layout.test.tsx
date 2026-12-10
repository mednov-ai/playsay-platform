// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClassroomVideoStage } from "./ClassroomVideoStage";

const state = vi.hoisted(() => ({ cameras: [] as unknown[], panel: { width: 320, height: 900 } }));
vi.mock("@livekit/components-react", () => ({
  useTracks: (sources: { source: string }[]) => sources[0].source === "screen_share" ? [] : state.cameras,
  ParticipantTile: ({ trackRef }: { trackRef: { participant: { identity: string } } }) => <video data-participant={trackRef.participant.identity} />,
  RoomAudioRenderer: () => null,
  ConnectionStateToast: () => null,
}));
vi.mock("../../../shared/i18n", () => ({ useAppTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../hooks/useLessonTranslation", () => ({
  useLessonTranslation: () => ({ captions: [], localEnabled: false, canEnable: false }),
}));
vi.mock("./ClassroomControlBar", () => ({ ClassroomControlBar: () => null }));
vi.mock("./ClassroomConnectionStatus", () => ({ ClassroomParticipantConnectionDot: () => null }));

const observers: Array<() => void> = [];
class ResizeObserverStub {
  constructor(private readonly callback: () => void) {}
  observe() { observers.push(this.callback); }
  disconnect() {}
  unobserve() {}
}

const learners = (count: number) => Array.from({ length: count }, (_, index) => ({
  subject: `learner-${index + 1}`, username: `learner${index + 1}`, displayName: `Learner ${index + 1}`,
}));
const camera = (identity: string, isLocal: boolean) => ({ source: "camera", participant: { identity, isLocal, sid: identity }, publication: {} });
const props = {
  cameraColumn: true, lessonId: "lesson", mode: "lesson" as const, canCompleteLesson: true, fullscreenActive: false,
  fullscreenLabel: "Fullscreen", fullscreenPending: false, onComplete: vi.fn(), onLeave: vi.fn(),
  onScreenShareActiveChange: vi.fn(), onToggleFullscreen: vi.fn(), participantPresence: {},
  showExpectedParticipants: true, showLearnerConnectionDots: false, teacherSubject: "teacher",
  translationAllowed: false, translationRole: "teacher" as const,
};

function resizePanel(width: number, height: number) {
  state.panel = { width, height };
  act(() => observers.forEach(callback => callback()));
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
    return this.classList.contains("playsay-group-camera-panel") ? state.panel.width : 0;
  });
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.classList.contains("playsay-group-camera-panel") ? state.panel.height : 0;
  });
});
afterEach(() => {
  cleanup();
  observers.length = 0;
  state.cameras = [];
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("camera column layout", () => {
  it("keeps individual-lesson cameras stacked whatever the panel height", () => {
    state.cameras = [camera("teacher", true), camera("learner-1", false)];
    const { container } = render(<ClassroomVideoStage {...props} expectedParticipants={learners(1)} lessonType="INDIVIDUAL" />);
    const grid = container.querySelector(".playsay-group-learner-grid");
    for (const height of [900, 300, 120, 40]) {
      resizePanel(240, height);
      expect(grid).toHaveAttribute("data-arrangement", "stack");
      expect(grid).toHaveAttribute("data-column-fit", "true");
      expect(container.querySelectorAll('[data-full-row="true"]')).toHaveLength(2);
    }
    expect(observers).toHaveLength(0);
  });

  it("stacks the first group cards and places the rest side by side", () => {
    const { container } = render(<ClassroomVideoStage {...props} expectedParticipants={learners(3)} lessonType="GROUP" />);
    const grid = container.querySelector(".playsay-group-learner-grid");
    const cards = () => [...container.querySelectorAll(".playsay-video-grid-card")];
    resizePanel(320, 900);
    expect(grid).toHaveAttribute("data-arrangement", "mixed");
    expect(grid).toHaveAttribute("data-column-fit", "true");
    resizePanel(320, 520);
    expect(grid).toHaveAttribute("data-column-fit", "false");
    expect(grid).toHaveStyle({ "--arrangement-columns": "2" });
    expect(cards().map(card => card.getAttribute("data-full-row"))).toEqual(["true", "true", null, null]);
    expect(cards()[3]).toHaveTextContent("teacher");
  });

  it("replaces a waiting learner in place when the learner joins", () => {
    state.cameras = [camera("teacher", true)];
    const participants = learners(3);
    const { container, rerender } = render(<ClassroomVideoStage {...props} expectedParticipants={participants} lessonType="GROUP" />);
    resizePanel(320, 520);
    const before = [...container.querySelectorAll(".playsay-video-grid-card")];
    state.cameras = [camera("teacher", true), camera("learner-2", false)];
    rerender(<ClassroomVideoStage {...props} expectedParticipants={participants} lessonType="GROUP" />);
    const after = [...container.querySelectorAll(".playsay-video-grid-card")];
    expect(after).toEqual(before);
    expect(after[1].querySelector("video")).toHaveAttribute("data-participant", "learner-2");
    expect(container.querySelector(".playsay-group-learner-grid")).toHaveStyle({ "--arrangement-columns": "2" });
  });
});
