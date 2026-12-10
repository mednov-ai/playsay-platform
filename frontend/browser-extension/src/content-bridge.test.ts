import { describe, expect, it, vi } from "vitest";
import { forwardPageCommand, routePageMessage } from "./content-bridge";
import { inputResult, type PageCommand } from "./protocol";

const command = {
  version: 1,
  type: "INPUT",
  sessionId: "session-1",
  nonce: "nonce-1",
  eventId: "event-1",
  input: { type: "key", action: "down", key: "a" },
} satisfies PageCommand;

describe("content bridge", () => {
  it("forwards a matching worker result", async () => {
    const post = vi.fn();
    await forwardPageCommand(command, async () => inputResult(command, "DISPATCHED", 3), post);
    expect(post).toHaveBeenCalledWith(inputResult(command, "DISPATCHED", 3));
  });

  it("surfaces a closed worker channel without raw errors", async () => {
    const post = vi.fn();
    await forwardPageCommand(command, async () => { throw new Error("private runtime detail"); }, post);
    expect(post).toHaveBeenCalledWith(inputResult(command, "BRIDGE_UNAVAILABLE"));
    expect(JSON.stringify(post.mock.calls)).not.toContain("private runtime detail");
  });

  it("rejects stale or malformed worker responses", async () => {
    const post = vi.fn();
    await forwardPageCommand(command, async () => inputResult({ ...command, eventId: "old" }, "DISPATCHED"), post);
    expect(post).toHaveBeenCalledWith(inputResult(command, "BRIDGE_UNAVAILABLE"));
  });
});

describe("page message routing", () => {
  const pageWindow = {};
  const page = { channel: "page", origin: "https://online.honey.school", window: pageWindow };

  function deps() {
    return { extensionVersion: "0.1.9", post: vi.fn(), send: vi.fn(async () => ({ ok: true })) };
  }

  it("answers a probe with the extension version without contacting the worker", () => {
    const current = deps();
    const routed = routePageMessage(
      { data: { channel: "page", command: { version: 1, type: "PING" } }, origin: page.origin, source: pageWindow },
      page,
      current,
    );
    expect(routed).toBe("ping");
    expect(current.post).toHaveBeenCalledWith({ version: 1, type: "EXTENSION_READY", extensionVersion: "0.1.9" });
    expect(current.send).not.toHaveBeenCalled();
  });

  it.each([
    ["foreign origin", { data: { channel: "page", command: { version: 1, type: "PING" } }, origin: "https://evil.example", source: pageWindow }],
    ["foreign source", { data: { channel: "page", command: { version: 1, type: "PING" } }, origin: "https://online.honey.school", source: {} }],
    ["wrong channel", { data: { channel: "other", command: { version: 1, type: "PING" } }, origin: "https://online.honey.school", source: pageWindow }],
    ["extra keys", { data: { channel: "page", command: { version: 1, type: "PING", nonce: "x" } }, origin: "https://online.honey.school", source: pageWindow }],
    ["wrong version", { data: { channel: "page", command: { version: 2, type: "PING" } }, origin: "https://online.honey.school", source: pageWindow }],
  ])("ignores a %s probe", (_name, message) => {
    const current = deps();
    expect(routePageMessage(message, page, current)).toBe("ignored");
    expect(current.post).not.toHaveBeenCalled();
    expect(current.send).not.toHaveBeenCalled();
  });

  it("forwards a valid command to the worker", () => {
    const current = deps();
    expect(routePageMessage({ data: { channel: "page", command }, origin: page.origin, source: pageWindow }, page, current)).toBe("command");
    expect(current.send).toHaveBeenCalledWith(command);
  });
});
