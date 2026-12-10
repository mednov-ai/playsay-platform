import { describe, expect, it } from "vitest";
import {
  inputResult,
  isTrustedPlaySayOrigin,
  parseInputResult,
  parsePageCommand,
  sessionsToReplace,
} from "./protocol";

describe("extension protocol", () => {
  it("accepts current HoneySchool and local Honey School origins only", () => {
    expect(isTrustedPlaySayOrigin("https://dev.online.honey.school")).toBe(true);
    expect(isTrustedPlaySayOrigin("https://online.honey.school")).toBe(true);
    expect(isTrustedPlaySayOrigin("https://online.honeyschool.ru")).toBe(true);
    expect(isTrustedPlaySayOrigin("http://localhost:5173")).toBe(true);
    expect(isTrustedPlaySayOrigin("http://127.0.0.1:4173")).toBe(true);
    expect(isTrustedPlaySayOrigin("https://online.play-and-say.ru")).toBe(false);
    expect(isTrustedPlaySayOrigin("https://play-and-say.ru")).toBe(false);
    expect(isTrustedPlaySayOrigin("https://evil.example")).toBe(false);
    expect(isTrustedPlaySayOrigin("https://online.honey.school.evil.example")).toBe(false);
    expect(isTrustedPlaySayOrigin("https://dev-online.honey.school")).toBe(false);
    expect(isTrustedPlaySayOrigin("http://online.honey.school")).toBe(false);
  });

  it("requires a versioned command with matching session and nonce", () => {
    expect(parsePageCommand({ version: 1, type: "PREPARE", sessionId: "s-1", nonce: "n-1", url: "https://wordwall.net/resource/1" })).toEqual({
      version: 1,
      type: "PREPARE",
      sessionId: "s-1",
      nonce: "n-1",
      url: "https://wordwall.net/resource/1",
    });
    expect(parsePageCommand({ version: 2, type: "PREPARE" })).toBeNull();
    expect(parsePageCommand({ version: 1, type: "PREPARE", sessionId: "", nonce: "n", url: "javascript:alert(1)" })).toBeNull();
  });

  it("accepts additive normalized pointer coordinates", () => {
    expect(parsePageCommand({
      version: 1,
      type: "INPUT",
      sessionId: "s-1",
      nonce: "n-1",
      eventId: "e-1",
      input: {
        type: "pointer",
        action: "down",
        x: 640,
        y: 360,
        normalizedX: 0.5,
        normalizedY: 0.5,
      },
    })).toMatchObject({
      type: "INPUT",
      input: { normalizedX: 0.5, normalizedY: 0.5 },
    });
  });

  it("rejects invalid normalized coordinates and unsupported input", () => {
    expect(parsePageCommand({
      version: 1,
      type: "INPUT",
      sessionId: "s-1",
      nonce: "n-1",
      eventId: "e-1",
      input: { type: "pointer", action: "move", x: 10, y: 20, normalizedX: 1.1, normalizedY: 0.5 },
    })).toBeNull();
    expect(parsePageCommand({
      version: 1,
      type: "INPUT",
      sessionId: "s-1",
      nonce: "n-1",
      eventId: "e-1",
      input: { type: "clipboard", value: "secret" },
    })).toBeNull();
  });

  it("requires opaque event ids and rejects oversized or content-bearing command fields", () => {
    const valid = {
      version: 1,
      type: "INPUT",
      sessionId: "s-1",
      nonce: "n-1",
      eventId: "e-1",
      input: { type: "key", action: "down", key: "a" },
    };
    expect(parsePageCommand({ ...valid, eventId: undefined })).toBeNull();
    expect(parsePageCommand({ ...valid, providerContent: "private" })).toBeNull();
    expect(parsePageCommand({ ...valid, input: { ...valid.input, providerContent: "private" } })).toBeNull();
    expect(parsePageCommand({ ...valid, padding: "x".repeat(20_000) })).toBeNull();
  });

  it("accepts only stable content-free input results for the expected event", () => {
    const command = { sessionId: "s-1", eventId: "e-1" };
    expect(parseInputResult(inputResult(command, "DISPATCHED", 2), command)).toEqual({
      version: 1,
      type: "INPUT_RESULT",
      sessionId: "s-1",
      eventId: "e-1",
      result: "DISPATCHED",
      viewportRevision: 2,
    });
    expect(parseInputResult({ ...inputResult(command, "DEBUGGER_FAILED"), error: "raw browser error" }, command)).toBeNull();
    expect(parseInputResult(inputResult({ sessionId: "s-1", eventId: "old" }, "DISPATCHED"), command)).toBeNull();
  });

  it("replaces the previous tab whenever the same classroom launches a new capture session", () => {
    const sessions = [
      { consumerTabId: 10, sessionId: "old-session" },
      { consumerTabId: 11, sessionId: "other-classroom" },
      { consumerTabId: 12, sessionId: "new-session" },
    ];

    expect(sessionsToReplace(sessions, 10, "new-session")).toEqual([
      sessions[0],
      sessions[2],
    ]);
  });

  it("accepts a bounded frame aspect on input commands only", () => {
    const command = { version: 1, sessionId: "s", nonce: "n" };
    const input = { ...command, type: "INPUT", eventId: "e", input: { type: "pointer", action: "down", x: 1, y: 1 } };
    expect(parsePageCommand({ ...input, frameAspect: 16 / 9 })).not.toBeNull();
    for (const frameAspect of [0, -1, 11, "1.7", null]) expect(parsePageCommand({ ...input, frameAspect })).toBeNull();
    expect(parsePageCommand({ ...command, type: "STOP", frameAspect: 16 / 9 })).toBeNull();
  });
});
