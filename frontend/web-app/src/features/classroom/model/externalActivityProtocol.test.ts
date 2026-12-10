import { describe, expect, it } from "vitest";
import {
  externalActivityCaptureConstraints,
  externalActivityCaptureErrorCode,
  externalActivityCursorColor,
  externalActivityInputReliable,
  externalActivitySessionIdFromTrackName,
  externalActivityExtensionErrorCode,
  extensionSupportsDragPath,
  extensionSupportsTrustedInput,
  externalActivityParticipantPhase,
  externalActivityTrackName,
  externalActivityWireInput,
  isCurrentExternalActivityCapture,
  parseExternalActivityMessage,
  parseExtensionEvent,
  parseExtensionReady,
  participantCanHostExternalActivity,
} from "./externalActivityProtocol";

describe("external activity classroom protocol", () => {
  it("reserves one cursor colour for the teacher", () => {
    const palette = ["#ff5c00", "#00a878", "#2574ff", "#b547ff", "#e04f7a", "#0e9384"];
    expect(new Set(palette.map((color) => externalActivityCursorColor(color, true)))).toEqual(new Set(["#2574ff"]));
    expect(palette.map((color) => externalActivityCursorColor(color, false))).not.toContain("#2574ff");
    expect(externalActivityCursorColor("#ff5c00", false)).toBe("#ff5c00");
  });

  it("reports a safe browser capture error name without exposing its message", () => {
    expect(externalActivityCaptureErrorCode(new DOMException("private device detail", "NotReadableError")))
      .toBe("CAPTURE_START_FAILED");
    expect(externalActivityCaptureErrorCode(new DOMException("private permission detail", "NotAllowedError")))
      .toBe("CAPTURE_PERMISSION_DENIED");
    expect(externalActivityCaptureErrorCode(new DOMException("private browser detail", "NotSupportedError")))
      .toBe("CAPTURE_NOT_SUPPORTED");
    expect(externalActivityCaptureErrorCode("unexpected"))
      .toBe("CAPTURE_START_FAILED");
  });

  it("normalizes extension failures without returning raw browser text", () => {
    expect(externalActivityExtensionErrorCode("TAB_CLOSED")).toBe("TARGET_TAB_CLOSED");
    expect(externalActivityExtensionErrorCode("ERROR", "NotAllowedError: private permission detail"))
      .toBe("CAPTURE_PERMISSION_DENIED");
    expect(externalActivityExtensionErrorCode("ERROR", "NotSupportedError: private browser detail"))
      .toBe("CAPTURE_NOT_SUPPORTED");
    expect(externalActivityExtensionErrorCode("ERROR", "private unknown detail"))
      .toBe("EXTENSION_ERROR_UNKNOWN");
  });

  it("maps host-only readiness detail to the backward-compatible participant phase", () => {
    expect(externalActivityParticipantPhase("OPENING_PROVIDER")).toBe("AWAITING_EXTENSION");
    expect(externalActivityParticipantPhase("AWAITING_ACTION")).toBe("AWAITING_EXTENSION");
    expect(externalActivityParticipantPhase("ACTIVE")).toBe("ACTIVE");
  });

  it("uses bounded Chrome tab-capture constraints without incompatible camera constraints", () => {
    expect(externalActivityCaptureConstraints("stream-1")).toEqual({
      audio: { mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: "stream-1" } },
      video: {
        mandatory: {
          chromeMediaSource: "tab",
          chromeMediaSourceId: "stream-1",
          maxFrameRate: 30,
          maxHeight: 1080,
          maxWidth: 1920,
        },
      },
    });
  });

  it("keeps click and keyboard delivery reliable while pointer moves stay realtime", () => {
    expect(externalActivityInputReliable({ type: "pointer", action: "move", x: 1, y: 2 })).toBe(false);
    expect(externalActivityInputReliable({ type: "pointer", action: "down", x: 1, y: 2 })).toBe(true);
    expect(externalActivityInputReliable({ type: "key", action: "down", key: "a" })).toBe(true);
  });

  it("accepts versioned requests and rejects untrusted shapes", () => {
    expect(parseExternalActivityMessage({ version: 1, type: "REQUEST_OPEN", sessionId: "session-1", blockId: "block-1" })).toMatchObject({
      type: "REQUEST_OPEN",
      sessionId: "session-1",
      blockId: "block-1",
    });
    expect(parseExternalActivityMessage({ version: 2, type: "REQUEST_OPEN", sessionId: "session-1", blockId: "block-1" })).toBeNull();
    expect(parseExternalActivityMessage({ version: 1, type: "INPUT", sessionId: "session-1", blockId: "block-1", input: { type: "clipboard" } })).toBeNull();
    expect(parseExternalActivityMessage({
      version: 1,
      type: "INPUT",
      sessionId: "session-1",
      blockId: "block-1",
      input: { type: "key", action: "down", key: "a" },
    })).toBeNull();
    expect(parseExternalActivityMessage({
      version: 1,
      type: "INPUT",
      eventId: "event-1",
      sessionId: "session-1",
      blockId: "block-1",
      input: { type: "key", action: "down", key: "a" },
    })).toMatchObject({ eventId: "event-1", type: "INPUT" });
    expect(parseExternalActivityMessage({
      version: 1,
      type: "REQUEST_STATE",
      sessionId: "current",
      blockId: "current",
    })).toMatchObject({ type: "REQUEST_STATE" });
  });

  it("accepts extension capture only for the expected session", () => {
    expect(parseExtensionEvent({ version: 1, type: "AWAITING_ACTION", sessionId: "session-1" }, "session-1"))
      .toMatchObject({ type: "AWAITING_ACTION" });
    expect(parseExtensionEvent({ version: 1, type: "CAPTURE_READY", sessionId: "session-1", streamId: "stream-1" }, "session-1")).toMatchObject({ streamId: "stream-1" });
    expect(parseExtensionEvent({ version: 1, type: "CAPTURE_READY", sessionId: "other", streamId: "stream-1" }, "session-1")).toBeNull();
    expect(parseExtensionEvent({ version: 1, type: "PRIVATE_EVENT", sessionId: "session-1" }, "session-1")).toBeNull();
  });

  it("requires the trusted-input extension patch while accepting later versions", () => {
    expect(extensionSupportsTrustedInput(undefined)).toBe(false);
    expect(extensionSupportsTrustedInput("0.1.6")).toBe(false);
    expect(extensionSupportsTrustedInput("0.1.7")).toBe(false);
    expect(extensionSupportsTrustedInput("0.1.8")).toBe(true);
    expect(extensionSupportsTrustedInput("0.2.0")).toBe(true);
    expect(extensionSupportsTrustedInput("invalid")).toBe(false);
  });

  it("sends only version-1 protocol fields to the extension and relay", () => {
    const source = { sourceHeight: 720, sourceWidth: 1280 };
    const position = { x: 1, y: 2, normalizedX: 0.1, normalizedY: 0.2 };
    expect(externalActivityWireInput({ type: "pointer", action: "move", ...position, ...source, button: "left", clickCount: 1 }))
      .toEqual({ type: "pointer", action: "move", ...position, button: "left", clickCount: 1 });
    expect(externalActivityWireInput({ type: "scroll", ...position, ...source, deltaX: 0, deltaY: 5 }))
      .toEqual({ type: "scroll", ...position, deltaX: 0, deltaY: 5 });
    expect(Object.keys(externalActivityWireInput({ type: "key", action: "up", key: "a", code: "", text: "", modifiers: 0 })))
      .toEqual(["type", "action", "key", "modifiers"]);
    expect(externalActivityWireInput({ type: "key", action: "down", key: "a", code: "KeyA", text: "a" }))
      .toEqual({ type: "key", action: "down", key: "a", code: "KeyA", text: "a" });
  });

  it("enables the drag path only for 0.1.9 and later", () => {
    expect(extensionSupportsDragPath("0.1.7")).toBe(false);
    expect(extensionSupportsDragPath("0.1.8")).toBe(false);
    expect(extensionSupportsDragPath("0.1.9")).toBe(true);
    expect(extensionSupportsDragPath("0.2.0")).toBe(true);
    expect(extensionSupportsDragPath("1.0")).toBe(false);
    expect(extensionSupportsDragPath(undefined)).toBe(false);
  });

  it("reads the extension bridge announcement", () => {
    expect(parseExtensionReady({ version: 1, type: "EXTENSION_READY", extensionVersion: "0.1.9" })).toBe("0.1.9");
    expect(parseExtensionReady({ version: 1, type: "EXTENSION_READY" })).toBe("");
    expect(parseExtensionReady({ version: 1, type: "AWAITING_ACTION", extensionVersion: "0.1.9" })).toBeNull();
    expect(parseExtensionReady({ version: 2, type: "EXTENSION_READY" })).toBeNull();
  });

  it("accepts only a boolean drag capability in host state", () => {
    const state = { version: 1, type: "HOST_STATE", sessionId: "s1", blockId: "b1", phase: "ACTIVE" };
    expect(parseExternalActivityMessage({ ...state, dragInput: true })?.dragInput).toBe(true);
    expect(parseExternalActivityMessage(state)?.dragInput).toBeUndefined();
    expect(parseExternalActivityMessage({ ...state, dragInput: "yes" })).toBeNull();
  });

  it("rejects a late capture after either session or generation changes", () => {
    expect(isCurrentExternalActivityCapture(3, "session-3", 3, { sessionId: "session-3" })).toBe(true);
    expect(isCurrentExternalActivityCapture(2, "session-2", 3, { sessionId: "session-3" })).toBe(false);
    expect(isCurrentExternalActivityCapture(3, "session-2", 3, { sessionId: "session-3" })).toBe(false);
  });

  it("uses a reserved track prefix", () => {
    expect(externalActivityTrackName("session-1", "video")).toBe("playsay-external-activity-session-1-video");
    expect(externalActivitySessionIdFromTrackName("playsay-external-activity-session-1-video")).toBe("session-1");
    expect(externalActivitySessionIdFromTrackName("camera-video")).toBeNull();
  });

  it("trusts host state only from teacher or admin LiveKit metadata", () => {
    expect(participantCanHostExternalActivity('{"playsayRole":"TEACHER"}')).toBe(true);
    expect(participantCanHostExternalActivity('{"playsayRole":"ADMIN"}')).toBe(true);
    expect(participantCanHostExternalActivity('{"playsayRole":"STUDENT"}')).toBe(false);
    expect(participantCanHostExternalActivity("invalid")).toBe(false);
  });

  it("trusts the lesson teacher identity when remote metadata is unavailable", () => {
    expect(participantCanHostExternalActivity(undefined, "teacher-subject", "teacher-subject")).toBe(true);
    expect(participantCanHostExternalActivity(undefined, "student-subject", "teacher-subject")).toBe(false);
  });
});
