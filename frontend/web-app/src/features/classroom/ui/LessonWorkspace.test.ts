import { describe, expect, it } from "vitest";
import {
  lessonRowShowsVocabulary,
  vocabularyUnderCamerasMode,
  shouldEnableSharedMaterialPresence,
  teacherTaskVisibilityAfterLiveUpload,
  teacherTaskVisibilityAfterSharedGame,
} from "./LessonWorkspace";

describe("lesson workspace live upload visibility", () => {
  it("opens the teacher task after the first live page and keeps it open", () => {
    expect(teacherTaskVisibilityAfterLiveUpload(false, true, "page-image")).toBe(true);
    expect(teacherTaskVisibilityAfterLiveUpload(true, true, null)).toBe(true);
  });

  it("does not expose teacher-only task controls to students", () => {
    expect(teacherTaskVisibilityAfterLiveUpload(false, false, "page-image")).toBe(false);
  });

  it("opens the hidden teacher task when a student presents a shared game", () => {
    expect(teacherTaskVisibilityAfterSharedGame(false, true, "game-1")).toBe(true);
    expect(teacherTaskVisibilityAfterSharedGame(false, false, "game-1")).toBe(false);
    expect(teacherTaskVisibilityAfterSharedGame(true, true, null)).toBe(true);
  });
});

describe("lesson workspace cursor presence", () => {
  it("enables mutual teacher/student cursors for individual and group shared lessons", () => {
    expect(shouldEnableSharedMaterialPresence({
      canMonitorSubmissions: false,
      isParallelWork: false,
      workMode: "SHARED",
    })).toBe(true);
  });

  it("keeps student cursors isolated in parallel work and teacher-only views", () => {
    expect(shouldEnableSharedMaterialPresence({
      canMonitorSubmissions: false,
      isParallelWork: true,
      workMode: "PARALLEL",
    })).toBe(false);
    expect(shouldEnableSharedMaterialPresence({
      canMonitorSubmissions: true,
      isParallelWork: false,
      workMode: "SHARED",
    })).toBe(false);
  });
});

describe("lesson workspace vocabulary entry", () => {
  it("keeps the vocabulary in the lesson row for group lessons, which have no camera column", () => {
    expect(lessonRowShowsVocabulary(null)).toBe(true);
  });

  it("shows the vocabulary in the lesson row whenever no camera-column host exists", () => {
    expect(lessonRowShowsVocabulary(undefined)).toBe(true);
  });

  it("leaves the lesson row empty when the vocabulary sits beside the cameras", () => {
    const host = {} as HTMLElement;
    expect(lessonRowShowsVocabulary(host)).toBe(false);
  });
});

describe("vocabulary under the cameras", () => {
  const host = {} as HTMLElement;

  it("fills the space with the inline vocabulary in an individual desktop lesson", () => {
    expect(vocabularyUnderCamerasMode(host, true)).toBe("inline");
  });

  it("keeps the vocabulary button beside the cameras on a phone in landscape", () => {
    expect(vocabularyUnderCamerasMode(host, false)).toBe("button");
  });

  it("puts nothing under the cameras without a camera column, as in a group lesson", () => {
    expect(vocabularyUnderCamerasMode(null, true)).toBe("none");
  });
});
