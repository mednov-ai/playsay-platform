// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LessonRoomSession } from "../model/session";
import { LiveLessonExperience } from "./LiveLessonExperience";

const liveState = vi.hoisted(() => ({ practice: null as unknown, teacher: true, remoteBoard: false, launch: null as unknown, stop: vi.fn() }));
vi.mock("../hooks/useLessonWhiteboard", () => ({ useWhiteboardPresentation: () => liveState.remoteBoard }));
vi.mock("../../games/hooks/useLessonLibraryGame", () => ({
  useLessonLibraryGame: () => ({ canControl: liveState.teacher, error: "temporarily-unavailable", launch: liveState.launch, protocolReady: true, refresh: vi.fn(), stop: liveState.stop }),
}));
vi.mock("../../games/ui/LessonLibraryGameStage", () => ({
  LessonLibraryGameStage: ({ suspended }: { suspended: boolean }) => <div data-testid="library-game-stage" data-suspended={suspended} />,
}));
vi.mock("../../vocabulary/hooks/useLiveVocabularyPractice", () => ({
  useLiveVocabularyPractice: () => ({ practice: liveState.practice }),
}));

vi.mock("@livekit/components-react", () => ({
  LiveKitRoom: ({ children }: { children: ReactNode }) => (
    <div data-testid="livekit-room">{children}</div>
  ),
  useRoomContext: () => ({ engine: { pcManager: undefined } }),
}));

vi.mock("../../../entities/workspace/model", () => ({
  canAssignLessons: () => liveState.teacher,
}));

vi.mock("../../../entities/schedule/model", () => ({
  formatLessonRange: () => "10:00–11:00",
  formatLessonType: () => "Group",
}));

vi.mock("../../../shared/i18n", () => ({
  useAppTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("../../../app/AppProviders", () => ({
  useAppTheme: () => ({ mode: "light", resolvedTheme: "light", setMode: vi.fn() }),
}));

vi.mock("../../../shared/theme/ThemeToggle", () => ({
  ThemeToggle: () => <button type="button">theme</button>,
}));

vi.mock("../../../components/ui/button", () => ({
  Button: ({ children, ...props }: { children: ReactNode } & Record<string, unknown>) => (
    <button {...props}>{children}</button>
  ),
}));

vi.mock("./ClassroomVideoStage", () => ({
  ClassroomVideoStage: ({ mode, onScreenShareActiveChange }: { mode: string; onScreenShareActiveChange: (active: boolean) => void }) => (
    <div data-mode={mode} data-testid="video-stage">
      <button type="button" onClick={() => onScreenShareActiveChange(true)}>start share</button>
      <button type="button" onClick={() => onScreenShareActiveChange(false)}>stop share</button>
    </div>
  ),
}));

vi.mock("../../lesson-access/ui/LessonLobbyNotice", () => ({
  LessonLobbyNotice: ({ lessonId }: { lessonId: string }) => <div data-testid="lobby-notice">{lessonId}</div>,
}));

vi.mock("./ClassroomConnectionStatus", () => ({
  ClassroomConnectionStatus: () => <div data-testid="connection-status" />,
}));

vi.mock("./ClassroomMediaConnectionObserver", () => ({
  ClassroomMediaConnectionObserver: () => null,
}));

vi.mock("./LessonWorkspace", () => ({
  LessonWorkspace: ({ mobileMenuHost, onPresentationModeChange, onWhiteboardActiveChange }: { mobileMenuHost?: HTMLElement | null; onPresentationModeChange: (mode: string) => void; onWhiteboardActiveChange: (active:boolean)=>void }) => (
    <div data-mobile-menu={mobileMenuHost ? "host" : "none"} data-testid="lesson-workspace">
      <button type="button" onClick={()=>onWhiteboardActiveChange(true)}>present board</button>
      <button type="button" onClick={()=>onWhiteboardActiveChange(false)}>return material</button>
      <button onClick={() => onPresentationModeChange("external-activity-focus")} type="button">focus external activity</button>
    </div>
  ),
}));

afterEach(() => { cleanup(); liveState.practice = null; liveState.teacher = true; liveState.remoteBoard = false; liveState.launch = null; liveState.stop.mockClear(); vi.unstubAllGlobals(); });

describe("LiveLessonExperience room context", () => {
  it.each([[true, false, 1], [false, false, 0], [false, true, 0]])(
    "shows entry requests inside the classroom only to its manager (manager %s, guest %s)",
    (teacher, guest, count) => {
      liveState.teacher = teacher;
      vi.stubGlobal("matchMedia", () => ({ addEventListener: vi.fn(), matches: false, removeEventListener: vi.fn() }));
      const { container } = render(
        <LiveLessonExperience
          guest={guest} materials={[]} onAssignMaterial={vi.fn()} onComplete={vi.fn()} onLeave={vi.fn()}
          onMediaLifecycleChange={vi.fn()} onRetryMedia={vi.fn()} profile={null} recoveryPhase="idle"
          session={classroomSession()}
        />,
      );
      // Inside the shell, so that it stays visible in fullscreen mode.
      expect(container.querySelectorAll(".playsay-classroom-shell [data-testid='lobby-notice']")).toHaveLength(count);
    },
  );

  it("moves the controls above the material into the compact bar only on phones", () => {
    liveState.teacher = false;
    const props = {
      materials: [], onAssignMaterial: vi.fn(), onComplete: vi.fn(), onLeave: vi.fn(),
      onMediaLifecycleChange: vi.fn(), onRetryMedia: vi.fn(),
      profile: { subject: "student-1" } as never,
      session: { ...classroomSession(), identity: "student-1", lessonType: "INDIVIDUAL" as const },
    };
    vi.stubGlobal("matchMedia", (query: string) => ({ addEventListener: vi.fn(), matches: query.includes("portrait") || query.includes("pointer: coarse"), removeEventListener: vi.fn() }));
    vi.stubGlobal("innerWidth", 390);
    vi.stubGlobal("innerHeight", 844);
    const view = render(<LiveLessonExperience {...props} recoveryPhase="idle" />);
    expect(view.container.querySelector(".playsay-classroom-shell")).toHaveAttribute("data-viewport-mode", "mobilePortrait");
    expect(screen.getByTestId("mobile-lesson-bar")).toBeInTheDocument();
    expect(screen.getByTestId("lesson-workspace")).toHaveAttribute("data-mobile-menu", "host");
    expect(view.container.querySelector(".playsay-camera-vocabulary")).toBeNull();
    liveState.remoteBoard = true;
    view.rerender(<LiveLessonExperience {...props} recoveryPhase="idle" />);
    expect(view.container.querySelector(".playsay-classroom-shell")).toHaveAttribute("data-camera-column", "true");
    expect(screen.getByTestId("mobile-lesson-bar-whiteboard")).toBeInTheDocument();
    liveState.remoteBoard = false;
    cleanup();

    vi.stubGlobal("matchMedia", () => ({ addEventListener: vi.fn(), matches: false, removeEventListener: vi.fn() }));
    vi.stubGlobal("innerWidth", 1920);
    vi.stubGlobal("innerHeight", 1080);
    const desktop = render(<LiveLessonExperience {...props} recoveryPhase="idle" />);
    expect(desktop.container.querySelector(".playsay-classroom-shell")).toHaveAttribute("data-viewport-mode", "desktop");
    expect(screen.queryByTestId("mobile-lesson-bar")).toBeNull();
    expect(screen.getByTestId("lesson-workspace")).toHaveAttribute("data-mobile-menu", "none");
  });
  it("suspends and restores a library game around board presentation without a shared stop or media remount", () => {
    vi.stubGlobal("matchMedia", () => ({ addEventListener: vi.fn(), matches: false, removeEventListener: vi.fn() }));
    liveState.launch = { id: "launch-one" };
    render(<LiveLessonExperience materials={[]} onAssignMaterial={vi.fn()} onComplete={vi.fn()} onLeave={vi.fn()} onMediaLifecycleChange={vi.fn()} onRetryMedia={vi.fn()} profile={{ subject: "teacher-1" } as never} recoveryPhase="idle" session={classroomSession()} />);
    const media = screen.getByTestId("livekit-room"), game = screen.getByTestId("library-game-stage");
    expect(game).toHaveAttribute("data-suspended", "false");
    fireEvent.click(screen.getByText("present board"));
    expect(game).toHaveAttribute("data-suspended", "true");
    fireEvent.click(screen.getByText("return material"));
    expect(screen.getByTestId("library-game-stage")).toBe(game);
    expect(game).toHaveAttribute("data-suspended", "false");
    expect(screen.getByTestId("livekit-room")).toBe(media);
    expect(liveState.stop).not.toHaveBeenCalled();
  });
  it("keeps the media owner while board presentation overrides and restores the prior activity", () => {
    vi.stubGlobal("matchMedia", () => ({ addEventListener:vi.fn(),matches:false,removeEventListener:vi.fn() }));
    const view=render(<LiveLessonExperience materials={[]} onAssignMaterial={vi.fn()} onComplete={vi.fn()} onLeave={vi.fn()} onMediaLifecycleChange={vi.fn()} onRetryMedia={vi.fn()} profile={{subject:"teacher-1"} as never} recoveryPhase="idle" session={classroomSession()}/>);
    const owner=screen.getByTestId("livekit-room");
    fireEvent.click(screen.getByText("focus external activity"));expect(view.container.querySelector('.playsay-classroom-shell')).toHaveAttribute('data-presentation-mode','external-activity-focus');
    fireEvent.click(screen.getByText("present board"));expect(view.container.querySelector('.playsay-classroom-shell')).toHaveAttribute('data-presentation-mode','default');
    fireEvent.click(screen.getByText("focus external activity"));expect(view.container.querySelector('.playsay-classroom-shell')).toHaveAttribute('data-presentation-mode','default');
    fireEvent.click(screen.getByText("return material"));expect(view.container.querySelector('.playsay-classroom-shell')).toHaveAttribute('data-presentation-mode','external-activity-focus');expect(screen.getByTestId("livekit-room")).toBe(owner);
  });
  it("opens a material-free student's board without replacing the media owner",()=>{
    vi.stubGlobal("matchMedia",()=>({addEventListener:vi.fn(),matches:false,removeEventListener:vi.fn()}));liveState.teacher=false;
    const props={materials:[],onAssignMaterial:vi.fn(),onComplete:vi.fn(),onLeave:vi.fn(),onMediaLifecycleChange:vi.fn(),onRetryMedia:vi.fn(),profile:{subject:'student-1'} as never,session:{...classroomSession(),materialId:null,identity:'student-1'}};
    const view=render(<LiveLessonExperience {...props} recoveryPhase="idle"/>),owner=screen.getByTestId('livekit-room');expect(screen.queryByTestId('lesson-workspace')).toBeNull();
    liveState.remoteBoard=true;view.rerender(<LiveLessonExperience {...props} recoveryPhase="idle"/>);expect(screen.getByTestId('lesson-workspace')).toBeInTheDocument();expect(screen.getByTestId('livekit-room')).toBe(owner);
  });
  it("discovers a live practice for a student without an assigned material", () => {
    vi.stubGlobal("matchMedia", () => ({ addEventListener: vi.fn(), matches: false, removeEventListener: vi.fn() }));
    liveState.teacher = false;
    const props = {
      materials: [], onAssignMaterial: vi.fn(), onComplete: vi.fn(), onLeave: vi.fn(),
      onMediaLifecycleChange: vi.fn(), onRetryMedia: vi.fn(),
      profile: { subject: "student-1", name: "Student" } as never,
      session: { ...classroomSession(), materialId: null, identity: "student-1" },
    };
    const view = render(<LiveLessonExperience {...props} recoveryPhase="idle" />);
    expect(screen.queryByTestId("lesson-workspace")).not.toBeInTheDocument();
    liveState.practice = { id: "practice-1", status: "ACTIVE" };
    view.rerender(<LiveLessonExperience {...props} recoveryPhase="idle" />);
    expect(screen.getByTestId("lesson-workspace")).toBeInTheDocument();
    expect(screen.getByTestId("video-stage")).toHaveAttribute("data-mode", "lesson");
    liveState.practice = { id: "practice-1", status: "PAUSED" };
    view.rerender(<LiveLessonExperience {...props} recoveryPhase="idle" />);
    expect(screen.getByTestId("lesson-workspace")).toBeInTheDocument();
  });

  it("activates tablet layout for both group roles with material and preserves the room across screen-share transitions", () => {
    vi.stubGlobal("matchMedia", () => ({ addEventListener: vi.fn(), matches: false, removeEventListener: vi.fn() }));
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 Macintosh", platform: "MacIntel", maxTouchPoints: 5 });
    vi.stubGlobal("innerWidth", 768);
    vi.stubGlobal("innerHeight", 1024);
    liveState.teacher = false;
    const session = { ...classroomSession(), identity: "student-1" };
    const common = { materials: [], onAssignMaterial: vi.fn(), onComplete: vi.fn(), onLeave: vi.fn(), onMediaLifecycleChange: vi.fn(), onRetryMedia: vi.fn(), profile: null, recoveryPhase: "idle" as const };
    const view = render(<LiveLessonExperience {...common} session={session} />);
    const provider = screen.getByTestId("livekit-room");
    expect(screen.getByTestId("video-stage")).toHaveAttribute("data-mode", "tabletFloating");
    expect(screen.getByTestId("lesson-workspace")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "start share" }));
    expect(screen.getByTestId("video-stage")).toHaveAttribute("data-mode", "focusOnly");
    expect(screen.getByTestId("livekit-room")).toBe(provider);
    fireEvent.click(screen.getByRole("button", { name: "stop share" }));
    expect(screen.getByTestId("video-stage")).toHaveAttribute("data-mode", "tabletFloating");
    expect(screen.getByTestId("livekit-room")).toBe(provider);
    view.rerender(<LiveLessonExperience {...common} session={{ ...session, materialId: null }} />);
    expect(screen.getByTestId("video-stage")).toHaveAttribute("data-mode", "videoOnly");
    liveState.teacher = true;
    const teacherSession = { ...session, identity: "teacher-1" };
    view.rerender(<LiveLessonExperience {...common} session={teacherSession} />);
    expect(screen.getByTestId("video-stage")).toHaveAttribute("data-mode", "tabletFloating");
    view.rerender(<LiveLessonExperience {...common} session={{ ...teacherSession, lessonType: "INDIVIDUAL" }} />);
    expect(screen.getByTestId("video-stage")).toHaveAttribute("data-mode", "tabletFloating");
    expect(screen.getByTestId("livekit-room")).toBe(provider);
  });
  it("opens the individual task on a landscape phone and returns to video in the same room", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ addEventListener: vi.fn(), matches: query.includes("landscape") || query.includes("pointer: coarse"), removeEventListener: vi.fn() }));
    vi.stubGlobal("innerWidth", 844);
    vi.stubGlobal("innerHeight", 390);
    const session = { ...classroomSession(), lessonType: "INDIVIDUAL" as const, identity: "student-1" };
    render(<LiveLessonExperience materials={[]} onAssignMaterial={vi.fn()} onComplete={vi.fn()} onLeave={vi.fn()} onMediaLifecycleChange={vi.fn()} onRetryMedia={vi.fn()} profile={null} recoveryPhase="idle" session={session} />);
    const provider = screen.getByTestId("livekit-room");
    expect(screen.getByTestId("video-stage")).toHaveAttribute("data-mode", "focusOnly");
    fireEvent.click(screen.getByRole("button", { name: "classroom.actions.showLessonMaterial" }));
    expect(screen.getByTestId("lesson-workspace")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "classroom.actions.showLessonVideo" }));
    expect(screen.queryByTestId("lesson-workspace")).not.toBeInTheDocument();
    expect(screen.getByTestId("livekit-room")).toBe(provider);
  });
  it("keeps a material-free learner's board visible across screen-share transitions", () => {
    vi.stubGlobal("matchMedia", () => ({ addEventListener: vi.fn(), matches: false, removeEventListener: vi.fn() }));
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 Macintosh", platform: "MacIntel", maxTouchPoints: 5 });
    vi.stubGlobal("innerWidth", 768);
    vi.stubGlobal("innerHeight", 1024);
    liveState.teacher = false;
    liveState.remoteBoard = true;
    const props = { materials: [], onAssignMaterial: vi.fn(), onComplete: vi.fn(), onLeave: vi.fn(), onMediaLifecycleChange: vi.fn(), onRetryMedia: vi.fn(), profile: null, recoveryPhase: "idle" as const, session: { ...classroomSession(), identity: "student-1", materialId: null } };
    const view = render(<LiveLessonExperience {...props} />);
    const provider = screen.getByTestId("livekit-room");
    expect(screen.getByTestId("video-stage")).toHaveAttribute("data-mode", "tabletFloating");
    expect(screen.getByTestId("lesson-workspace")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "start share" }));
    expect(screen.getByTestId("video-stage")).toHaveAttribute("data-mode", "lesson");
    expect(screen.getByTestId("lesson-workspace")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "stop share" }));
    expect(screen.getByTestId("video-stage")).toHaveAttribute("data-mode", "tabletFloating");
    expect(screen.getByTestId("livekit-room")).toBe(provider);
    liveState.remoteBoard = false;
    view.rerender(<LiveLessonExperience {...props} />);
    expect(screen.getByTestId("video-stage")).toHaveAttribute("data-mode", "videoOnly");
  });
  it("retains the established layout for an active library game and returns to video-only when it stops", () => {
    vi.stubGlobal("matchMedia", () => ({ addEventListener: vi.fn(), matches: false, removeEventListener: vi.fn() }));
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 Macintosh", platform: "MacIntel", maxTouchPoints: 5 });
    vi.stubGlobal("innerWidth", 768);
    vi.stubGlobal("innerHeight", 1024);
    liveState.teacher = false;
    liveState.launch = { id: "game-one" };
    const props = { materials: [], onAssignMaterial: vi.fn(), onComplete: vi.fn(), onLeave: vi.fn(), onMediaLifecycleChange: vi.fn(), onRetryMedia: vi.fn(), profile: null, recoveryPhase: "idle" as const, session: { ...classroomSession(), identity: "student-1", materialId: null } };
    const view = render(<LiveLessonExperience {...props} />);
    expect(screen.getByTestId("video-stage")).toHaveAttribute("data-mode", "lesson");
    expect(screen.getByTestId("library-game-stage")).toBeInTheDocument();
    liveState.launch = null;
    view.rerender(<LiveLessonExperience {...props} />);
    expect(screen.getByTestId("video-stage")).toHaveAttribute("data-mode", "videoOnly");
  });
  it("keeps the video stage and lesson workspace inside the same LiveKit room", () => {
    vi.stubGlobal("matchMedia", () => ({
      addEventListener: vi.fn(),
      matches: false,
      removeEventListener: vi.fn(),
    }));

    render(
      <LiveLessonExperience
        materials={[]}
        onAssignMaterial={vi.fn()}
        onComplete={vi.fn()}
        onLeave={vi.fn()}
        onMediaLifecycleChange={vi.fn()}
        onRetryMedia={vi.fn()}
        profile={{ name: "Teacher", username: "teacher" } as never}
        recoveryPhase="idle"
        session={{
          courseTitle: "Course",
          expiresAt: "2026-07-20T11:15:00Z",
          identity: "teacher-1",
          lessonId: "lesson-1",
          lessonStartsAt: "2026-07-20T10:00:00Z",
          lessonEndsAt: "2026-07-20T11:00:00Z",
          lessonStatus: "IN_PROGRESS",
          lessonTemplateId: null,
          lessonTitle: "Shared activity",
          lessonTranslationAllowed: false,
          lessonType: "GROUP",
          lessonUpdatedAt: "2026-07-20T10:00:00Z",
          materialId: "material-1",
          mediaChoices: {
            audioDeviceId: "default",
            audioEnabled: false,
            audioOutputDeviceId: "default",
            videoDeviceId: "default",
            videoEnabled: false,
          },
          participants: [],
          participantPresence: {},
          roomName: "lesson-1",
          serverUrl: "wss://livekit.example.test",
          teacherName: "Teacher",
          teacherSubject: "teacher-1",
          token: "token",
          workMode: "SHARED",
        } satisfies LessonRoomSession}
      />,
    );

    const room = screen.getByTestId("livekit-room");
    expect(within(room).getByTestId("video-stage")).toBeInTheDocument();
    expect(within(room).getByTestId("lesson-workspace")).toBeInTheDocument();
    const primary = room.querySelector(".playsay-classroom-primary");
    expect(primary).toContainElement(within(room).getByTestId("lesson-workspace"));
    expect(primary).toContainElement(within(room).getByRole("alert"));
    expect(room.querySelector(".playsay-video-header")).toContainElement(within(room).getByRole("button", { name: "games.title" }));
    expect(primary?.parentElement).toBe(room);
  });

  it("switches the lesson shell to the external activity overlay mode", () => {
    vi.stubGlobal("matchMedia", () => ({
      addEventListener: vi.fn(),
      matches: false,
      removeEventListener: vi.fn(),
    }));

    render(
      <LiveLessonExperience
        materials={[]}
        onAssignMaterial={vi.fn()}
        onComplete={vi.fn()}
        onLeave={vi.fn()}
        onMediaLifecycleChange={vi.fn()}
        onRetryMedia={vi.fn()}
        profile={{ name: "Teacher", username: "teacher" } as never}
        recoveryPhase="idle"
        session={{
          courseTitle: "Course",
          expiresAt: "2026-07-20T11:15:00Z",
          identity: "teacher-1",
          lessonId: "lesson-1",
          lessonStartsAt: "2026-07-20T10:00:00Z",
          lessonEndsAt: "2026-07-20T11:00:00Z",
          lessonStatus: "IN_PROGRESS",
          lessonTemplateId: null,
          lessonTitle: "Shared activity",
          lessonTranslationAllowed: false,
          lessonType: "GROUP",
          lessonUpdatedAt: "2026-07-20T10:00:00Z",
          materialId: "material-1",
          mediaChoices: {
            audioDeviceId: "default",
            audioEnabled: false,
            audioOutputDeviceId: "default",
            videoDeviceId: "default",
            videoEnabled: false,
          },
          participants: [],
          participantPresence: {},
          roomName: "lesson-1",
          serverUrl: "wss://livekit.example.test",
          teacherName: "Teacher",
          teacherSubject: "teacher-1",
          token: "token",
          workMode: "SHARED",
        } satisfies LessonRoomSession}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "focus external activity" }));

    expect(screen.getByTestId("video-stage")).toHaveAttribute("data-mode", "externalActivity");
    expect(screen.getByTestId("video-stage").closest(".playsay-classroom-shell")).toHaveAttribute(
      "data-presentation-mode",
      "external-activity-focus",
    );
    expect(document.body).toHaveClass("playsay-classroom-external-activity-focus");
  });

  it("disposes only the media provider during recovery and exposes bounded retry and leave actions", () => {
    vi.stubGlobal("matchMedia", () => ({
      addEventListener: vi.fn(),
      matches: false,
      removeEventListener: vi.fn(),
    }));
    const onLeave = vi.fn();
    const onRetryMedia = vi.fn();
    const session = classroomSession();
    const common = {
      materials: [],
      onAssignMaterial: vi.fn(),
      onComplete: vi.fn(),
      onLeave,
      onMediaLifecycleChange: vi.fn(),
      onRetryMedia,
      profile: { name: "Teacher", username: "teacher" } as never,
    };
    const view = render(<LiveLessonExperience {...common} recoveryPhase="idle" session={session} />);

    fireEvent.click(screen.getByRole("button", { name: "focus external activity" }));
    const originalProvider = screen.getByTestId("livekit-room");

    view.rerender(<LiveLessonExperience {...common} recoveryPhase="refreshing" session={session} />);
    expect(screen.queryByTestId("livekit-room")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("classroom.recovery.refreshing");
    expect(view.container.querySelector(".playsay-classroom-shell")).toHaveAttribute(
      "data-presentation-mode",
      "external-activity-focus",
    );

    const refreshed = { ...session, expiresAt: "2026-07-20T11:30:00Z", token: "fresh-token" };
    view.rerender(<LiveLessonExperience {...common} recoveryPhase="connecting" session={refreshed} />);
    expect(screen.getByTestId("livekit-room")).not.toBe(originalProvider);
    expect(view.container.querySelector(".playsay-classroom-shell")).toHaveAttribute(
      "data-presentation-mode",
      "external-activity-focus",
    );

    view.rerender(<LiveLessonExperience {...common} recoveryPhase="failed" session={refreshed} />);
    expect(document.body).not.toHaveTextContent("fresh-token");
    expect(document.body).not.toHaveTextContent("teacher-1");
    expect(document.body).not.toHaveTextContent("livekit.example.test");
    const retry = screen.getByRole("button", { name: "classroom.recovery.retry" });
    expect(retry).toHaveFocus();
    fireEvent.click(retry);
    fireEvent.click(screen.getByRole("button", { name: "classroom.recovery.leave" }));
    expect(onRetryMedia).toHaveBeenCalledTimes(1);
    expect(onLeave).toHaveBeenCalledTimes(1);
  });
});

function classroomSession(): LessonRoomSession {
  return {
    courseTitle: "Course",
    expiresAt: "2026-07-20T11:15:00Z",
    identity: "teacher-1",
    lessonId: "lesson-1",
    lessonStartsAt: "2026-07-20T10:00:00Z",
    lessonEndsAt: "2026-07-20T11:00:00Z",
    lessonStatus: "IN_PROGRESS",
    lessonTemplateId: null,
    lessonTitle: "Shared activity",
    lessonTranslationAllowed: false,
    lessonType: "GROUP",
    lessonUpdatedAt: "2026-07-20T10:00:00Z",
    materialId: "material-1",
    mediaChoices: {
      audioDeviceId: "default",
      audioEnabled: false,
      audioOutputDeviceId: "default",
      videoDeviceId: "default",
      videoEnabled: false,
    },
    participants: [],
    participantPresence: {},
    roomName: "lesson-1",
    serverUrl: "wss://livekit.example.test",
    teacherName: "Teacher",
    teacherSubject: "teacher-1",
    token: "token",
    workMode: "SHARED",
  };
}
